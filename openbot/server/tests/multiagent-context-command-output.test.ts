import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { projectSpecialistToolInput } from "../src/openduet/multiagent/context";
import type { Checkpoint } from "../src/openduet/multiagent/contracts";
import { createObservationTool } from "../src/openduet/multiagent/observation";

const command =
  "python3 -c \"import pathlib; print(pathlib.Path('PROJECTS/example/source-runtime.json').read_text())\"";
function record(
  cp: Checkpoint,
  id: string,
  name: string,
  args: Record<string, unknown>,
  value: unknown,
) {
  const result = JSON.stringify(value);
  cp.calls.push({ id, name, args, state: "completed", result });
  cp.input.push(
    {
      type: "function_call",
      call_id: id,
      name,
      arguments: JSON.stringify(args),
    },
    { type: "function_call_output", call_id: id, output: result },
  );
}
function fixture(length = 9000, latest = true) {
  const cp: Checkpoint = { input: [], calls: [], steps: 31 };
  const stdout = Array.from(
    "Frame 🌳 local geometry and viewport. ".repeat(length),
  )
    .slice(0, length)
    .join("");
  const args = {
    command,
    projectPaths: ["PROJECTS/example"],
    instructionsRevision: "a".repeat(64),
  };
  const result = {
    ok: true,
    command,
    stdout,
    stderr: "",
    exitCode: 0,
    truncated: false,
    timedOut: false,
    elapsedMs: 500,
    revision: "a".repeat(64),
  };
  record(cp, "inspected", "computer_run_command", args, result);
  if (!latest) record(cp, "next", "load_tools", { names: [] }, { loaded: [] });
  return { cp, args, result };
}
function projectedResult(cp: Checkpoint, id = "inspected") {
  return JSON.parse(
    String(
      projectSpecialistToolInput(cp).find(
        (item) => item.type === "function_call_output" && item.call_id === id,
      )?.output,
    ),
  );
}
function replaceResult(f: ReturnType<typeof fixture>, result: unknown) {
  f.cp.calls[0]!.result = JSON.stringify(result);
  f.cp.input[1]!.output = f.cp.calls[0]!.result;
}
async function recover(cp: Checkpoint, offset = 0) {
  const args = { callId: "inspected", field: "result", offset, limit: 2000 };
  const id = `range-${cp.calls.length}`;
  const result = await createObservationTool(() => cp).execute(args, {
    toolCallId: id,
    signal: new AbortController().signal,
  });
  record(cp, id, "read_observation", args, result);
  return id;
}

test("ordinary successful command stdout has bounded old/latest previews with exact metadata, hash and saved-call recovery", () => {
  for (const latest of [true, false]) {
    const f = fixture(9000, latest);
    const before = structuredClone(f.cp);
    const value = projectedResult(f.cp);
    const expected = latest ? 2000 : 128;
    expect(value.stdout).toBe(
      Array.from(f.result.stdout).slice(0, expected).join(""),
    );
    expect({
      ...value,
      stdout: f.result.stdout,
      contextProjection: undefined,
    }).toEqual({ ...f.result, contextProjection: undefined });
    expect(value.contextProjection.partial).toBe(true);
    expect(value.contextProjection.recovery).toMatchObject({
      tool: "read_observation",
      callId: "inspected",
      field: "result",
    });
    expect(JSON.stringify(value.contextProjection)).toContain(
      createHash("sha256").update(f.result.stdout).digest("hex"),
    );
    expect(f.cp).toEqual(before);
  }
  expect(
    projectedResult(fixture(900, false).cp).contextProjection,
  ).toBeUndefined();
  expect(
    projectedResult(fixture(5000, true).cp).contextProjection,
  ).toBeUndefined();
});

test("a JSON manifest printed by an inspection is recoverable without replaying its command", async () => {
  const f = fixture(9000, false);
  f.result.stdout = JSON.stringify({
    frames: Array.from({ length: 80 }, (_, index) => ({
      id: `frame-${index}`,
      path: `assets/frame-${index}.png`,
      camera: "Stable local scene",
    })),
  });
  replaceResult(f, f.result);
  expect(projectedResult(f.cp).contextProjection).toBeDefined();
  const first = await recover(f.cp);
  const raw = f.cp.calls[0]!.result!;
  record(f.cp, "after-recovery", "load_tools", { names: [] }, { loaded: [] });
  const before = structuredClone(f.cp);
  const projected = projectSpecialistToolInput(f.cp);
  expect(
    projected.find(
      (item) =>
        item.type === "function_call_output" && item.call_id === "inspected",
    )?.output,
  ).toBe(raw);
  expect(projectedResult(f.cp, first).contextProjection?.recovery.callId).toBe(
    "inspected",
  );
  expect(f.cp).toEqual(before);
});

test("refused, erroneous, timed out, partial, nonzero or warning command results keep their complete evidence", () => {
  for (const patch of [
    { ok: false },
    { refused: true, reason: "Denied by review." },
    { error: "Observed issue" },
    { isError: true },
    { timedOut: true },
    { truncated: true },
    { exitCode: 2 },
    { stderr: "Warning: preserve this diagnostic." },
    {
      projectInstructions: {
        paths: ["PROJECTS/example"],
        files: [{ path: "AGENTS.md", text: "Keep permissions." }],
        revision: "a".repeat(64),
        guidance: "Review before writes.",
      },
    },
  ]) {
    const f = fixture(9000, false);
    replaceResult(f, { ...f.result, ...patch });
    const before = structuredClone(f.cp);
    expect(projectSpecialistToolInput(f.cp)[1]).toEqual(before.input[1]);
    expect(f.cp).toEqual(before);
  }
});

test("each financial, job, approval, instruction or error field in stdout independently prevents its archival", () => {
  for (const critical of [
    { cost_per_second: 10.5 },
    { creditRate: 5 },
    { unlim_remaining: 2 },
    { jobId: "paid-job" },
    { receipt: "A saved provider receipt" },
    { approval: "pending" },
    { permissions: ["write"] },
    { error: "failure" },
    { job: "accepted-provider-job", status: "failed" },
    { status: "failed" },
    { status: "pending" },
    { errors: ["failed check"] },
    { authorization: "pending" },
    { text: "Leer AGENTS.md completo." },
    { text: "Read SKILL.md." },
    { text: "Costo de 10 créditos; cuota pendiente." },
    { instructions: "Do not generate new media." },
  ]) {
    const f = fixture(9000, false);
    replaceResult(f, {
      ...f.result,
      stdout: JSON.stringify({ content: f.result.stdout, detail: critical }),
    });
    const before = structuredClone(f.cp);
    expect(projectSpecialistToolInput(f.cp)[1]).toEqual(before.input[1]);
    expect(f.cp).toEqual(before);
  }
});

test("ambiguous ledger or argument/result mismatches cannot create a command preview", () => {
  for (const fault of [
    "name",
    "args",
    "result",
    "duplicate",
    "pending",
    "waiting",
    "uncertain",
    "command-mismatch",
  ] as const) {
    const f = fixture(9000, false);
    if (fault === "name") f.cp.input[0]!.name = "another_tool";
    if (fault === "args")
      f.cp.input[0]!.arguments = JSON.stringify({
        ...f.args,
        command: "another command",
      });
    if (fault === "result")
      f.cp.input[1]!.output = JSON.stringify({
        ...f.result,
        stdout: "Different durable result",
      });
    if (fault === "duplicate") f.cp.calls.push({ ...f.cp.calls[0]! });
    if (fault === "pending" || fault === "waiting" || fault === "uncertain")
      f.cp.calls[0]!.state = fault;
    if (fault === "command-mismatch")
      replaceResult(f, { ...f.result, command: "A different command" });
    const before = structuredClone(f.cp);
    expect(projectSpecialistToolInput(f.cp)[1]).toEqual(before.input[1]);
    expect(f.cp).toEqual(before);
  }
});

test("large command recovery keeps its exact active pages above the ordinary stdout preview policy", async () => {
  const f = fixture(18000, false);
  const ids: string[] = [];
  for (const offset of [0, 2000, 4000, 6000])
    ids.push(await recover(f.cp, offset));
  record(f.cp, "after-recovery", "load_tools", { names: [] }, { loaded: [] });
  const before = structuredClone(f.cp);
  for (const id of ids) {
    const value = projectedResult(f.cp, id);
    expect(value.contextProjection).toBeUndefined();
    expect(JSON.stringify(value)).toBe(
      f.cp.calls.find((call) => call.id === id)!.result!,
    );
  }
  expect(projectedResult(f.cp).contextProjection).toBeDefined();
  expect(f.cp).toEqual(before);
});

test("successful ordinary stdout can be projected across Python and shell syntax without changing the recorded command, scope or result metadata", () => {
  for (const candidate of [
    "python3 PROJECTS/example/render.py",
    "python3 -c \"print('successful action')\"",
    'cd PROJECTS/example && python3 -c \'import json; r=json.load(open("source-runtime.json")); print(list(r)); print(json.dumps({k:v for k,v in r.items() if k not in ["frames","segments"]},indent=2))\'',
    'cd PROJECTS/example && python3 -c \'import json; r=json.load(open("source-runtime.json")); print(json.dumps(r["frames"],indent=2))\'',
    "printf '%s' \"$manifest_text\"",
    "python3 -c 'from pathlib import Path; read=lambda p: Path(p).read_text(); print(read(\"PROJECTS/example/manifest.json\"))'",
  ]) {
    const f = fixture(9000, false);
    f.cp.calls[0]!.args.command = candidate;
    f.cp.input[0]!.arguments = JSON.stringify(f.cp.calls[0]!.args);
    replaceResult(f, { ...f.result, command: candidate });
    const before = structuredClone(f.cp);
    const projected = projectSpecialistToolInput(f.cp);
    expect(projected[0]).toEqual(before.input[0]);
    const value = projectedResult(f.cp);
    expect(value.stdout).toBe(
      Array.from(f.result.stdout).slice(0, 128).join(""),
    );
    expect({
      ...value,
      stdout: f.result.stdout,
      contextProjection: undefined,
    }).toEqual({
      ...f.result,
      command: candidate,
      contextProjection: undefined,
    });
    expect(value.contextProjection.recovery).toMatchObject({
      tool: "read_observation",
      callId: "inspected",
      field: "result",
    });
    expect(f.cp).toEqual(before);
  }
});
