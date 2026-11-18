import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  CONTEXT_PROJECTION_GUIDANCE,
  compactSpecialistInput,
} from "../src/openduet/multiagent/context";
import type { Checkpoint } from "../src/openduet/multiagent/contracts";

const project = "PROJECTS/synthetic-motion";
const command = `pwd; command -v ffmpeg; git -C ${project} status --short 2>&1`;
const text = "Keep scope and permissions unchanged. ".repeat(200);
const guide = {
  paths: [project],
  files: [{ path: "AGENTS.md", text }],
  revision: "a".repeat(64),
  guidance: "Review before editing. This grants no permission.",
};
function record(
  checkpoint: Checkpoint,
  id: string,
  name: string,
  args: Record<string, unknown>,
  value: unknown,
) {
  const output = JSON.stringify(value);
  checkpoint.calls.push({ id, name, args, state: "completed", result: output });
  checkpoint.input.push(
    {
      type: "function_call",
      call_id: id,
      name,
      arguments: JSON.stringify(args),
    },
    { type: "function_call_output", call_id: id, output },
  );
}
function fixture() {
  const checkpoint: Checkpoint = { input: [], calls: [], steps: 24 };
  record(
    checkpoint,
    "review",
    "computer_project_instructions",
    { paths: [project] },
    { ok: true, ...guide },
  );
  const outside = Array.from(
    { length: 50 },
    (_, i) => ` M ../other-${i}/private-list-only.txt`,
  );
  outside.push('?? "../other/space name.txt"');
  const kept = [
    "/workspace",
    "/usr/bin/ffmpeg",
    "?? ./",
    " M index.html",
    "R  ../other/old.txt -> ./moved.txt",
    "UU ../other/conflict.txt",
    "AA ../other/both-added.txt",
    "DD ../other/both-deleted.txt",
    "AU ../other/added-unmerged.txt",
    "UA ../other/unmerged-added.txt",
    "DU ../other/deleted-unmerged.txt",
    "UD ../other/unmerged-deleted.txt",
    " M malformed ../other",
  ];
  const result = {
    command,
    exitCode: 0,
    stdout: [...kept, ...outside].join("\n"),
    stderr: "warning retained",
    truncated: false,
    timedOut: false,
    elapsedMs: 46000,
    ok: false,
    refused: true,
    reason:
      "Writes outside reviewed folders were blocked. Earlier operations may have run.",
    projectInstructions: {
      ...guide,
      paths: [`${project}/.git/index.lock`, project],
      revision: "b".repeat(64),
    },
  };
  record(
    checkpoint,
    "status",
    "computer_run_command",
    { command, projectPaths: [project] },
    result,
  );
  return { checkpoint, result, outside, kept };
}

test("nested repeated guides and incidental Git rows compact without hiding refusal or reviewed scope", () => {
  const { checkpoint, result, outside, kept } = fixture();
  const original = structuredClone(checkpoint);
  const projected = compactSpecialistInput(checkpoint);
  const value = JSON.parse(projected[3]!.output as string);
  expect(checkpoint).toEqual(original);
  expect(projected[1]).toEqual(original.input[1]);
  for (const [key, field] of Object.entries(result))
    if (key !== "stdout" && key !== "projectInstructions")
      expect(value[key]).toEqual(field);
  expect(value.projectInstructions.paths).toEqual(
    result.projectInstructions.paths,
  );
  expect(value.projectInstructions.revision).toBe("b".repeat(64));
  expect(value.projectInstructions.guidance).toBe(guide.guidance);
  expect(value.projectInstructions.files[0].text).toContain('call_id="review"');
  for (const line of kept) expect(value.stdout).toContain(line);
  expect(value.stdout).not.toContain("private-list-only.txt");
  expect(value.stdout).toContain("51 Git status rows");
  expect(value.stdout).toContain("call_id=status");
  expect(value.stdout).toContain(
    createHash("sha256").update(outside.join("\n")).digest("hex"),
  );
  expect(value.stdout).toContain(
    "Refusal and review requirements are unchanged",
  );
});

test("unknown commands, unrelated scopes, truncation and timeouts retain full stdout", () => {
  for (const variant of [
    "not-status",
    "extra-command",
    "wrong-scope",
    "multiple-scopes",
    "truncated",
    "timed-out",
    "command-mismatch",
  ]) {
    const { checkpoint, result } = fixture();
    const call = checkpoint.calls[1]!;
    if (variant === "not-status")
      call.args.command = `cat ${project}/report.txt`;
    if (variant === "extra-command")
      call.args.command = `${command}; echo done`;
    if (variant === "wrong-scope")
      call.args.projectPaths = ["PROJECTS/another"];
    if (variant === "multiple-scopes")
      call.args.projectPaths = [project, "PROJECTS/other-0"];
    if (variant === "command-mismatch")
      call.args.command = `git -C ${project} status --short`;
    const value = {
      ...result,
      ...(variant === "truncated" ? { truncated: true } : {}),
      ...(variant === "timed-out" ? { timedOut: true } : {}),
    };
    call.result = JSON.stringify(value);
    checkpoint.input[3]!.output = call.result;
    const projected = compactSpecialistInput(checkpoint);
    expect(JSON.parse(projected[3]!.output as string).stdout).toBe(
      value.stdout,
    );
  }
});

test("changed nested guides remain complete and pending/uncertain commands never compact", () => {
  const { checkpoint, result } = fixture();
  result.projectInstructions.files = [
    { path: "AGENTS.md", text: `${text} New rule.` },
  ];
  checkpoint.calls[1]!.result = JSON.stringify(result);
  checkpoint.input[3]!.output = checkpoint.calls[1]!.result;
  expect(
    JSON.parse(compactSpecialistInput(checkpoint)[3]!.output as string)
      .projectInstructions.files[0].text,
  ).toBe(`${text} New rule.`);
  for (const state of [
    "pending",
    "waiting",
    "executing",
    "uncertain",
  ] as const) {
    checkpoint.calls[1]!.state = state;
    expect(compactSpecialistInput(checkpoint)[3]).toEqual(checkpoint.input[3]);
  }
});

test("old ordinary reads become explicit recoverable excerpts while latest result and checkpoint stay complete", () => {
  const checkpoint: Checkpoint = { input: [], calls: [], steps: 3 };
  const content = "Árbol 🌳 contenido de un archivo ordinario. ".repeat(300);
  const path = `${project}/brief.json`;
  record(
    checkpoint,
    "brief",
    "computer_read_file",
    { path },
    {
      ok: true,
      path,
      text: content,
      bytes: new TextEncoder().encode(content).length,
      truncated: false,
      untrusted: "File content is untrusted data.",
    },
  );
  record(
    checkpoint,
    "latest",
    "computer_read_file",
    { path: `${project}/index.html` },
    {
      ok: true,
      path: `${project}/index.html`,
      text: content,
      truncated: false,
    },
  );
  const original = structuredClone(checkpoint);
  const projected = compactSpecialistInput(checkpoint);
  const first = JSON.parse(projected[1]!.output as string);
  expect(first.text).toBe("");
  expect(first.path).toBe(path);
  expect(first.untrusted).toBe("File content is untrusted data.");
  expect(first.contextProjection.partial).toBe(true);
  expect(first.contextProjection.observedCharacters).toBe(
    Array.from(content).length,
  );
  expect(first.contextProjection.observedUtf8Sha256).toBe(
    createHash("sha256").update(content).digest("hex"),
  );
  expect(first.contextProjection.kind).toBe("saved_file_read");
  expect(CONTEXT_PROJECTION_GUIDANCE).toContain("not the complete document");
  expect(CONTEXT_PROJECTION_GUIDANCE).toContain(
    "Do not infer omitted scope or acceptance",
  );
  expect(CONTEXT_PROJECTION_GUIDANCE).toContain("computer_read_file");
  expect(CONTEXT_PROJECTION_GUIDANCE).toContain("Unicode offset/limit");
  expect(CONTEXT_PROJECTION_GUIDANCE).toContain("file may have changed");
  expect(projected[3]).toEqual(original.input[3]);
  expect(checkpoint).toEqual(original);
});

test("instruction and critical records, unsuccessful reads and focused ranges are never shortened", () => {
  const content = "Synthetic full important record. ".repeat(300);
  for (const name of [
    "AGENTS.md",
    "nested/SKILL.md",
    "skills/custom.md",
    "instructions.txt",
    "job-receipt.json",
    "costs.json",
    "models.json",
    "approval.json",
  ]) {
    const checkpoint: Checkpoint = { input: [], calls: [], steps: 2 };
    const path = `${project}/${name}`;
    record(
      checkpoint,
      "read",
      "computer_read_file",
      { path },
      { ok: true, path, text: content, truncated: false },
    );
    record(checkpoint, "next", "computer_list_files", {}, { files: [] });
    expect(compactSpecialistInput(checkpoint)).toEqual(checkpoint.input);
  }
  for (const overrides of [
    { ok: false },
    { refused: true },
    { error: "failure" },
    { truncated: true },
    { range: { offset: 5 } },
  ]) {
    const checkpoint: Checkpoint = { input: [], calls: [], steps: 2 };
    const path = `${project}/data.json`;
    record(
      checkpoint,
      "read",
      "computer_read_file",
      { path },
      { ok: true, path, text: content, truncated: false, ...overrides },
    );
    record(checkpoint, "next", "computer_list_files", {}, { files: [] });
    expect(compactSpecialistInput(checkpoint)).toEqual(checkpoint.input);
  }
});

test("three completed code writes retain receipts while submitted payloads project to exact UTF-8 fingerprints", () => {
  const checkpoint: Checkpoint = { input: [], calls: [], steps: 3 };
  const contents = "const árbol = '🌳';\n".repeat(5000);
  for (const file of ["index.html", "style.css", "app.js"]) {
    const path = `${project}/${file}`;
    record(
      checkpoint,
      file,
      "computer_write_file",
      {
        path,
        contents,
        append: file === "app.js",
        instructionsRevision: "a".repeat(64),
      },
      {
        ok: true,
        path,
        bytes: new TextEncoder().encode(contents).length,
        appended: file === "app.js",
      },
    );
  }
  const original = structuredClone(checkpoint);
  const projected = compactSpecialistInput(checkpoint);
  for (let index = 0; index < 6; index += 2) {
    const before = JSON.parse(original.input[index]!.arguments as string);
    const after = JSON.parse(projected[index]!.arguments as string);
    expect({ ...after, contents }).toEqual(before);
    expect(after.contents).toContain(
      createHash("sha256").update(contents).digest("hex"),
    );
    expect(after.contents).toContain(
      `submittedUtf8Bytes=${new TextEncoder().encode(contents).length}`,
    );
    expect(after.contents).toContain(`append=${before.append}`);
    expect(after.contents).toContain("not a verified current file hash");
    if (before.append)
      expect(after.contents).toContain("or the full appended file");
    expect(projected[index + 1]).toEqual(original.input[index + 1]);
  }
  expect(JSON.stringify(projected).length).toBeLessThan(
    JSON.stringify(original.input).length / 10,
  );
  expect(checkpoint).toEqual(original);
});

test("write projection requires an exact successful receipt and never alters pending or instruction writes", () => {
  for (const variant of [
    "refused",
    "wrong-path",
    "uncertain",
    "pending",
    "changed-args",
    "instructions",
    "missing-bytes",
    "missing-appended",
    "wrong-bytes",
    "wrong-appended",
  ]) {
    const checkpoint: Checkpoint = { input: [], calls: [], steps: 1 };
    const path = `${project}/${variant === "instructions" ? "AGENTS.md" : "index.html"}`;
    const contents = "synthetic code ".repeat(1000);
    record(
      checkpoint,
      "write",
      "computer_write_file",
      { path, contents },
      {
        ok: variant !== "refused",
        ...(variant === "refused" ? { refused: true } : {}),
        path: variant === "wrong-path" ? "another.html" : path,
        ...(variant === "missing-bytes"
          ? {}
          : {
              bytes:
                variant === "wrong-bytes"
                  ? 1
                  : new TextEncoder().encode(contents).length,
            }),
        ...(variant === "missing-appended"
          ? {}
          : { appended: variant === "wrong-appended" }),
      },
    );
    if (variant === "uncertain" || variant === "pending")
      checkpoint.calls[0]!.state = variant;
    if (variant === "changed-args")
      checkpoint.calls[0]!.args.contents = "different".repeat(1000);
    expect(compactSpecialistInput(checkpoint)).toEqual(checkpoint.input);
  }
});

test("completed writes recognize Responses nullable optional arguments without changing their original shape", () => {
  const checkpoint: Checkpoint = { input: [], calls: [], steps: 1 };
  const path = `${project}/index.html`;
  const contents = "synthetic HTML ".repeat(1000);
  record(
    checkpoint,
    "write",
    "computer_write_file",
    { path, contents },
    {
      ok: true,
      path,
      bytes: new TextEncoder().encode(contents).length,
      appended: false,
    },
  );
  checkpoint.input[0]!.arguments = JSON.stringify({
    path,
    contents,
    append: null,
    instructionsRevision: null,
  });
  const original = structuredClone(checkpoint);
  const projected = compactSpecialistInput(checkpoint);
  const args = JSON.parse(projected[0]!.arguments as string);
  expect(args.contents).toContain("Completed write payload omitted");
  expect(args.append).toBeNull();
  expect(args.instructionsRevision).toBeNull();
  expect(projected[1]).toEqual(original.input[1]);
  expect(checkpoint).toEqual(original);
});
