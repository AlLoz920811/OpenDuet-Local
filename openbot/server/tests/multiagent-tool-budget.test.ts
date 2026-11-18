import { expect, test } from "bun:test";
import { estimateTokens } from "@openbot/shared/model-budget";
import { LOAD_TOOLS, LOAD_TOOLS_SCHEMA } from "@openbot/shared/tool-catalog";
import { projectResponseToolSchemas } from "../src/openduet/multiagent/models";

const tool = (name: string, size = 0) => ({
  type: "function",
  name,
  description: "Synthetic schema description ".repeat(size),
  parameters: { type: "object", properties: {}, additionalProperties: false },
});
const loader = { ...tool(LOAD_TOOLS), parameters: LOAD_TOOLS_SCHEMA };
test("complete request sizing defers expensive schemas without changing input, output contract or grants", () => {
  const body = {
    model: "synthetic",
    store: false,
    reasoning: { effort: "high" },
    max_output_tokens: 4096,
    instructions: "Preserve approval and a 40-credit cap.",
    input: [
      { role: "user", content: "Authoritative scope." },
      {
        type: "function_call_output",
        call_id: "receipt",
        output: "Submitted job stays intact.",
      },
    ],
    text: {
      format: {
        type: "json_schema",
        name: "result",
        schema: { type: "object" },
      },
    },
    tools: [
      loader,
      tool("generate_video", 1000),
      tool("job_status"),
      tool("computer_read_file"),
    ],
  };
  const original = structuredClone(body);
  const result = projectResponseToolSchemas(body, 3000);
  expect(result.beforeTokens).toBe(estimateTokens(body) + 128);
  expect(result.retired).toEqual(["generate_video"]);
  expect(result.afterTokens).toBe(estimateTokens(result.body) + 128);
  expect(result.afterTokens).toBeLessThan(3000);
  expect(result.body.input).toEqual(original.input);
  expect(result.body.text).toEqual(original.text);
  expect(result.body.reasoning).toEqual(original.reasoning);
  expect(result.body.max_output_tokens).toBe(4096);
  expect(result.body.instructions).toContain(original.instructions);
  expect(result.body.instructions).toContain(
    "Grants and approvals have not changed",
  );
  expect(result.body.instructions).toContain(
    "load only the next necessary tool",
  );
  expect((result.body.tools as { name: string }[]).map((t) => t.name)).toEqual([
    LOAD_TOOLS,
    "job_status",
    "computer_read_file",
  ]);
  expect(body).toEqual(original);
  const reloaded = projectResponseToolSchemas(
    { ...body, tools: [loader, tool("generate_video", 1000)] },
    20000,
  );
  expect(reloaded.retired).toEqual([]);
  expect(
    (reloaded.body.tools as { name: string }[]).map((t) => t.name),
  ).toContain("generate_video");
});

test("without a loader or when already fitting, no schema changes; overlarge history is never shortened", () => {
  const withoutLoader = { input: "scope", tools: [tool("expensive", 1000)] };
  expect(projectResponseToolSchemas(withoutLoader, 1000).body).toEqual(
    withoutLoader,
  );
  const fitting = { input: "scope", tools: [loader, tool("small")] };
  expect(projectResponseToolSchemas(fitting, 2000).body).toEqual(fitting);
  const oversized = {
    instructions: "Do not discard scope.",
    input: "Required evidence ".repeat(2000),
    tools: [loader, tool("big", 1000)],
  };
  const result = projectResponseToolSchemas(oversized, 1000);
  expect(result.afterTokens).toBeGreaterThan(1000);
  expect(result.body.input).toBe(oversized.input);
  expect(result.body.instructions).toContain(oversized.instructions);
  expect(
    (result.body.tools as { name: string }[]).map((t) => t.name),
  ).toContain(LOAD_TOOLS);
});

test("a confirmed single reload survives budget pressure or fails clearly when even that schema cannot fit", () => {
  const body = {
    instructions: "Only the existing grants apply.",
    input: [
      {
        type: "function_call",
        name: LOAD_TOOLS,
        call_id: "reload",
        arguments: JSON.stringify({ names: ["necessary"] }),
      },
      {
        type: "function_call_output",
        call_id: "reload",
        output: JSON.stringify({ loaded: ["necessary"] }),
      },
    ],
    tools: [
      loader,
      tool("necessary", 700),
      tool("unused-a", 300),
      tool("unused-b", 300),
      tool("unused-c", 300),
    ],
  };
  const result = projectResponseToolSchemas(body, 8500);
  expect(result.beforeTokens).toBeGreaterThan(8500);
  expect(result.afterTokens).toBeLessThan(8500);
  expect(
    (result.body.tools as { name: string }[]).map((t) => t.name),
  ).toContain("necessary");
  expect(result.retired).not.toContain("necessary");
  const tooSmall = projectResponseToolSchemas(body, 1000);
  expect(tooSmall.afterTokens).toBeGreaterThan(1000);
  expect(
    (tooSmall.body.tools as { name: string }[]).map((t) => t.name),
  ).toEqual([LOAD_TOOLS, "necessary"]);
  expect(tooSmall.body.input).toEqual(body.input);
});
