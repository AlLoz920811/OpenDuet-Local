import { describe, expect, test } from "bun:test";
import { estimateTokens } from "@openbot/shared/model-budget";
import { compactSpecialistInput } from "../src/openduet/multiagent/context";
import type {
  Checkpoint,
  ToolCall,
} from "../src/openduet/multiagent/contracts";

const guide =
  "Preserve the reviewed scope, instructions and approval gateway.\n".repeat(
    200,
  );
const skill =
  "Apply this complete procedural guide; never invent results or permissions.\n".repeat(
    100,
  );
function project(
  paths = ["PROJECTS/example/index.html"],
  revision = "a".repeat(64),
  body = guide,
) {
  return {
    ok: true,
    paths,
    files: [{ path: "AGENTS.md", text: body }],
    revision,
    guidance:
      "Read all guides; the revision only authorizes the reviewed paths and does not grant permissions.",
  };
}
function fixture(
  entries: {
    name?: string;
    args?: Record<string, unknown>;
    value: unknown;
    state?: ToolCall["state"];
  }[],
): Checkpoint {
  const calls = entries.map(
    (entry, i): ToolCall => ({
      id: `call-${i}`,
      name: entry.name ?? "computer_project_instructions",
      args: entry.args ?? {},
      state: entry.state ?? "completed",
      result:
        typeof entry.value === "string"
          ? entry.value
          : JSON.stringify(entry.value),
    }),
  );
  return {
    steps: 16,
    final: undefined,
    calls,
    input: [
      { role: "user", content: "Original assignment and dependency outcomes." },
      ...calls.flatMap((call) => [
        {
          type: "function_call",
          call_id: call.id,
          name: call.name,
          arguments: JSON.stringify(call.args),
        },
        { type: "function_call_output", call_id: call.id, output: call.result },
      ]),
    ],
  };
}
function outputs(input: Record<string, unknown>[]) {
  return input
    .filter((item) => item.type === "function_call_output")
    .map((item) => JSON.parse(String(item.output)));
}

describe("ephemeral specialist context", () => {
  test("deduplicates identical guide bodies across scopes but keeps every revision and call pair", () => {
    const a = project(),
      b = project(["PROJECTS/example/styles.css"], "b".repeat(64)),
      c = project(["PROJECTS/example"], "c".repeat(64));
    const checkpoint = fixture([{ value: a }, { value: b }, { value: c }]),
      original = structuredClone(checkpoint);
    const projected = compactSpecialistInput(checkpoint),
      [first, second, third] = outputs(projected);
    expect(first).toEqual(a);
    expect(second.files[0].text).toContain('call_id="call-0"');
    expect(second.files[0].text).toContain('path="AGENTS.md"');
    expect(second.files[0].text).toContain("sha256=");
    expect({ ...second, files: b.files }).toEqual(b);
    expect({ ...third, files: c.files }).toEqual(c);
    expect(projected.length).toBe(checkpoint.input.length);
    expect(projected.map((item) => [item.type, item.call_id])).toEqual(
      checkpoint.input.map((item) => [item.type, item.call_id]),
    );
    expect(checkpoint).toEqual(original);
    expect(estimateTokens(projected)).toBeLessThan(
      estimateTokens(checkpoint.input) / 2,
    );
  });

  test("never merges changed guide versions or different file scopes", () => {
    const otherPath = project();
    otherPath.files[0]!.path = "PROJECTS/other/AGENTS.md";
    const checkpoint = fixture([
      { value: project() },
      {
        value: project(
          undefined,
          "b".repeat(64),
          `${guide}\nA new required rule.`,
        ),
      },
      { value: otherPath },
    ]);
    expect(compactSpecialistInput(checkpoint)).toEqual(checkpoint.input);
  });

  test("preserves unique instructions, embedded resources and non-AGENTS files", () => {
    const nonGuide = project();
    nonGuide.files[0]!.path = "source-runtime.json";
    const fullSkill = {
      slug: "cinematic-storyboard",
      instructions: `${skill}\n## Embedded resources\nComplete unique validator code.`,
    };
    const checkpoint = fixture([
      { value: nonGuide },
      { value: nonGuide },
      {
        name: "motion_read_skill",
        args: { slug: fullSkill.slug },
        value: fullSkill,
      },
    ]);
    expect(compactSpecialistInput(checkpoint)).toEqual(checkpoint.input);
  });

  test("repeated skill instructions retain metadata, tool declarations and original complete body", () => {
    const first = {
      slug: "cinematic-storyboard",
      title: "Storyboard",
      instructions: skill,
      tools: ["tool-a"],
    };
    const second = { ...first, tools: ["tool-a", "tool-b"] };
    const checkpoint = fixture([
      { name: "motion_read_skill", args: { slug: first.slug }, value: first },
      { name: "motion_read_skill", args: { slug: first.slug }, value: second },
    ]);
    const [a, b] = outputs(compactSpecialistInput(checkpoint));
    expect(a).toEqual(first);
    expect(b.instructions).toContain('call_id="call-0"');
    expect({ ...b, instructions: skill }).toEqual(second);
  });

  test("preserves unfinished and error observations; nested refusal retains all metadata and complete referenced rules", () => {
    const variants = [
      { value: project(), state: "pending" as const },
      { value: project(), state: "executing" as const },
      { value: project(), state: "uncertain" as const },
      { value: project(), state: "waiting" as const },
      { value: { ...project(), refused: true, reason: "Approval required." } },
      { value: { ...project(), ok: false } },
      { value: { ...project(), isError: true } },
      { value: { ...project(), error: "Transport failure." } },
      { value: { ...project(), truncated: true } },
      {
        value: { ok: false, refused: true, projectInstructions: project() },
        name: "computer_run_command",
      },
    ];
    const checkpoint = fixture([{ value: project() }, ...variants]);
    const projected = compactSpecialistInput(checkpoint);
    expect(projected.slice(0, -1)).toEqual(checkpoint.input.slice(0, -1));
    const nested = JSON.parse(projected.at(-1)!.output as string);
    expect(nested.projectInstructions.files[0].text).toContain(
      'call_id="call-0"',
    );
    nested.projectInstructions.files[0].text = project().files[0]!.text;
    expect(nested).toEqual(
      JSON.parse(checkpoint.input.at(-1)!.output as string),
    );
  });

  test("does not compact paid jobs, status, stdout, file reads or wrapper strings", () => {
    const value = project();
    const checkpoint = fixture([
      { value },
      ...[
        "mcp__higgsfield__generate_video",
        "mcp__higgsfield__job_status",
        "computer_run_command",
        "computer_read_file",
      ].flatMap((name) => [
        { name, value },
        { name, value },
      ]),
      { value: `<untrusted_data>${JSON.stringify(value)}</untrusted_data>` },
    ]);
    expect(compactSpecialistInput(checkpoint)).toEqual(checkpoint.input);
  });

  test("requires trustworthy correspondence between invocation, durable result and projected output", () => {
    for (const variant of [
      "mismatched-result",
      "wrong-name",
      "missing-invocation",
      "duplicate-id",
      "late-duplicate-invocation",
      "late-duplicate-output",
    ] as const) {
      const checkpoint = fixture([{ value: project() }, { value: project() }]);
      if (variant === "mismatched-result")
        checkpoint.calls[1]!.result = "different persisted result";
      if (variant === "wrong-name")
        checkpoint.input[3]!.name = "computer_read_file";
      if (variant === "missing-invocation") checkpoint.input.splice(3, 1);
      if (variant === "duplicate-id")
        checkpoint.calls.push({ ...checkpoint.calls[1]! });
      if (variant === "late-duplicate-invocation")
        checkpoint.input.push({ ...checkpoint.input[1]! });
      if (variant === "late-duplicate-output")
        checkpoint.input.push({ ...checkpoint.input[2]! });
      expect(compactSpecialistInput(checkpoint)).toEqual(checkpoint.input);
    }
  });

  test("does not create dangling references or rewrite invalid/small instruction records", () => {
    const tiny = project(undefined, "a".repeat(64), "Keep scope.");
    const invalid = { ...project(), revision: "not-a-revision" };
    const checkpoint = fixture([
      { value: tiny },
      { value: tiny },
      { value: invalid },
      { value: invalid },
    ]);
    expect(compactSpecialistInput(checkpoint)).toEqual(checkpoint.input);
  });
});
