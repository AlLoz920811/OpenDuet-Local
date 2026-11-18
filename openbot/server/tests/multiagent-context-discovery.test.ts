import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { compactSpecialistInput } from "../src/openduet/multiagent/context";
import { projectDiscoveryResult } from "../src/openduet/multiagent/context-discovery";
import type {
  Checkpoint,
  ToolCall,
} from "../src/openduet/multiagent/contracts";
import { markUntrusted } from "../src/untrusted-content";

const modelTool = "mcp__higgsfield__models_explore";
const description =
  "Supported camera movement and image reference configuration. ".repeat(90);
const path = "PROJECTS/synthetic-motion";
function sample(
  name = modelTool,
  args: Record<string, unknown> = { action: "get", model_id: "seedance_2_5" },
  value: unknown = {
    id: "seedance_2_5",
    name: "Seedance",
    description,
    parameters: [{ key: "resolution", values: ["1080p"] }],
    unlim: { available: false },
  },
) {
  const result = JSON.stringify(value);
  const call: ToolCall = {
    id: "discovery",
    name,
    args,
    state: "completed",
    result,
  };
  const invocation = {
    type: "function_call",
    call_id: call.id,
    name,
    arguments: JSON.stringify(args),
  };
  return { call, invocation };
}
function parse(value: string) {
  return JSON.parse(value.split("\n").find((line) => line.startsWith("{"))!);
}
function record(checkpoint: Checkpoint, call: ToolCall) {
  checkpoint.calls.push(call);
  checkpoint.input.push(
    {
      type: "function_call",
      call_id: call.id,
      name: call.name,
      arguments: JSON.stringify(call.args),
    },
    { type: "function_call_output", call_id: call.id, output: call.result },
  );
}

test("only confirmed discovery results receive recoverable hashes and keep execution metadata", () => {
  const samples = [
    sample(),
    sample(
      "computer_list_files",
      { path },
      {
        ok: true,
        path,
        entries: Array.from({ length: 80 }, (_, index) => ({
          path: `${path}/image-${index}.png`,
          kind: "file",
          bytes: 1024,
        })),
        truncated: false,
      },
    ),
    sample(
      "motion_list_skills",
      {},
      {
        role: "animador",
        skills: Array.from({ length: 20 }, (_, index) => ({
          slug: `skill-${index}`,
          title: `Skill ${index}`,
          summary: description,
        })),
        missing: [],
      },
    ),
  ];
  for (const { call, invocation } of samples) {
    const original = structuredClone(call);
    const result = projectDiscoveryResult(call, invocation, call.result!);
    expect(result).toBeDefined();
    expect(result!.length).toBeLessThan(call.result!.length);
    const projection = parse(result!).contextProjection;
    expect(projection.partial).toBe(true);
    expect(projection.tool).toBe(call.name);
    expect(projection.args).toEqual(call.args);
    expect(projection.checkpointCallId).toBe(call.id);
    expect(projection.observedUtf8Sha256).toBe(
      createHash("sha256").update(call.result!).digest("hex"),
    );
    expect(projection.kind).toBe("saved_discovery");
    expect(projection.recovery.tool).toBe("read_observation");
    expect(call).toEqual(original);
  }
});

test("ambiguous or unsuccessful discovery evidence never authorizes projection", () => {
  for (const variant of [
    "pending",
    "waiting",
    "uncertain",
    "wrong-name",
    "wrong-call-id",
    "wrong-args",
    "wrong-result",
    "small",
    "error",
    "refused",
    "truncated",
  ] as const) {
    const { call, invocation } = sample();
    if (["pending", "waiting", "uncertain"].includes(variant))
      call.state = variant as "pending" | "waiting" | "uncertain";
    if (variant === "wrong-name") invocation.name = "generate_video";
    if (variant === "wrong-call-id") invocation.call_id = "someone-else";
    if (variant === "wrong-args")
      invocation.arguments = JSON.stringify({
        action: "get",
        model_id: "different",
      });
    if (variant === "wrong-result")
      call.result = "different durable observation";
    if (variant === "small")
      call.result = JSON.stringify({ id: "seedance_2_5", name: "Seedance" });
    if (["error", "refused", "truncated"].includes(variant))
      call.result = JSON.stringify({
        id: "seedance_2_5",
        description,
        [variant]: variant === "error" ? "Provider failure" : true,
      });
    const observed =
      variant === "wrong-result" ? "original observed result" : call.result!;
    expect(projectDiscoveryResult(call, invocation, observed)).toBeUndefined();
  }
});

test("MCP envelope, provider notes and nested monetary or authorization facts remain exact", () => {
  const facts = {
    cost: { credits: 16, currency: "credits" },
    job_id: "accepted-job",
    approval: { required: true },
    available_balance: 530.4,
  };
  const { call, invocation } = sample(
    modelTool,
    { action: "get", model_id: "seedance_2_5" },
    { id: "seedance_2_5", name: "Seedance", description, ...facts },
  );
  const note =
    "Provider note: pricing must be quoted; no authorization is granted.\nKeep this note exactly. ñ 🌳";
  call.result = markUntrusted(`${call.result}\n${note}`, "Higgsfield MCP");
  const result =
    projectDiscoveryResult(call, invocation, call.result) ?? call.result;
  expect(result).toContain(note);
  expect(result.split("\n")[0]).toBe(call.result.split("\n")[0]);
  expect(result).toContain('<untrusted_data source="Higgsfield MCP">');
  const value = parse(result);
  for (const [key, fact] of Object.entries(facts))
    expect(value[key]).toEqual(fact);
});

test("generation, polling, instruction and unknown tools are never discovery projections", () => {
  for (const name of [
    "mcp__higgsfield__generate_video",
    "mcp__higgsfield__job_status",
    "mcp__higgsfield__jobs_wait",
    "computer_project_instructions",
    "motion_read_skill",
    "unknown_models_explore",
  ]) {
    const { call, invocation } = sample(name);
    expect(
      projectDiscoveryResult(call, invocation, call.result!),
    ).toBeUndefined();
  }
});

test("removable model metadata and file listings retain financial, instruction and job facts", () => {
  const protectedParameters = [
    { cost_per_second: 16 },
    { unlim_remaining: 3 },
    { creditRate: 2.5 },
    { document: "AGENTS.md", instruction: "Keep exact instructions" },
    { jobId: "accepted-only-once" },
  ];
  for (const protectedValue of protectedParameters) {
    const { call, invocation } = sample(
      modelTool,
      { action: "get", model_id: "seedance_2_5" },
      {
        id: "seedance_2_5",
        name: "Seedance",
        description,
        parameters: [protectedValue],
      },
    );
    const result =
      projectDiscoveryResult(call, invocation, call.result!) ?? call.result!;
    expect(parse(result).parameters).toEqual([protectedValue]);
  }
  const capabilities = { creditCost: 16, supported: ["1080p"] };
  const capability = sample(
    modelTool,
    { action: "get", model_id: "seedance_2_5" },
    { id: "seedance_2_5", name: "Seedance", description, capabilities },
  );
  expect(
    parse(
      projectDiscoveryResult(
        capability.call,
        capability.invocation,
        capability.call.result!,
      ) ?? capability.call.result!,
    ).capabilities,
  ).toEqual(capabilities);
  for (const term of ["costo", "créditos", "cuota", "precio"]) {
    const summary = `La condición de ${term} permanece exacta. ${description}`;
    const skill = sample(
      "motion_list_skills",
      {},
      {
        role: "animador",
        skills: [{ slug: "example", title: "Example", summary }],
        missing: [],
      },
    );
    const projected =
      projectDiscoveryResult(
        skill.call,
        skill.invocation,
        skill.call.result!,
      ) ?? skill.call.result!;
    expect(parse(projected).skills[0].summary).toBe(summary);
  }
  const entries = Array.from({ length: 80 }, (_, index) => ({
    path: `${path}/image-${index}.png`,
    kind: "file",
  }));
  entries.push({ path: `${path}/AGENTS.md`, kind: "file" });
  const listed = sample(
    "computer_list_files",
    { path },
    { ok: true, path, entries, truncated: false },
  );
  const listedResult = projectDiscoveryResult(
    listed.call,
    listed.invocation,
    listed.call.result!,
  )!;
  expect(parse(listedResult).entries).toContainEqual({
    path: `${path}/AGENTS.md`,
    kind: "file",
  });
});

test("rolling model context archives old discovery and read ranges while retaining latest observation and raw history", () => {
  const checkpoint: Checkpoint = { input: [], calls: [], steps: 3 };
  const discovery = sample().call;
  record(checkpoint, discovery);
  const text = "Brief ordinary fragment ñ 🌳. ".repeat(250);
  const range = {
    offset: 0,
    limit: 8000,
    totalCharacters: Array.from(text).length + 500,
    nextOffset: Array.from(text).length,
    unit: "unicode_code_points",
  };
  const brief: ToolCall = {
    id: "brief",
    name: "computer_read_file",
    state: "completed",
    args: { path: `${path}/brief.json`, offset: 0, limit: 8000 },
    result: JSON.stringify({
      ok: true,
      path: `${path}/brief.json`,
      text,
      truncated: true,
      range,
    }),
  };
  record(checkpoint, brief);
  const first = compactSpecialistInput(checkpoint);
  expect(String(first[1]!.output)).toContain("contextProjection");
  expect(first[3]).toEqual(checkpoint.input[3]);
  const next: ToolCall = {
    id: "next",
    name: "computer_read_file",
    state: "completed",
    args: { path: `${path}/index.html` },
    result: JSON.stringify({
      ok: true,
      path: `${path}/index.html`,
      text: "small current file",
      truncated: false,
    }),
  };
  record(checkpoint, next);
  const original = structuredClone(checkpoint);
  const second = compactSpecialistInput(checkpoint);
  const projected = parse(String(second[3]!.output));
  expect(projected.contextProjection.partial).toBe(true);
  expect(projected.contextProjection.observedUtf8Sha256).toBe(
    createHash("sha256").update(text).digest("hex"),
  );
  expect(projected.range).toEqual(range);
  expect(projected.path).toBe(brief.args.path);
  expect(projected.text.length).toBeLessThan(text.length);
  expect(second[5]).toEqual(checkpoint.input[5]);
  expect(checkpoint).toEqual(original);
  const inconsistent = structuredClone(checkpoint);
  inconsistent.input[2]!.arguments = JSON.stringify({
    ...brief.args,
    offset: 500,
  });
  const inconsistentOriginal = structuredClone(inconsistent);
  expect(compactSpecialistInput(inconsistent)[3]).toEqual(
    inconsistent.input[3],
  );
  expect(inconsistent).toEqual(inconsistentOriginal);
});
