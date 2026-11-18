import { expect, test } from "bun:test";
import { LOAD_TOOLS, requestedTools, selectToolCatalog } from "./tool-catalog";

const tools = [
  { name: LOAD_TOOLS, description: "Load schemas" },
  ...Array.from({ length: 20 }, (_, index) => ({
    name: `tool_${index}`,
    description: "Full instructions. ".repeat(100),
    inputSchema: { type: "object" },
  })),
];

test("large catalogs load schemas on demand without granting unknown tools", () => {
  const initial = selectToolCatalog(tools, []);
  expect(initial.tools.map((tool) => tool.name)).toEqual([LOAD_TOOLS]);
  expect(initial.directory).toContain("tool_19");
  const loaded = selectToolCatalog(tools, ["tool_3", "not_granted"]);
  expect(loaded.tools.map((tool) => tool.name)).toEqual([LOAD_TOOLS, "tool_3"]);
  expect(loaded.tools[1]).toBe(tools[4]);
  expect(loaded.directory.length).toBeLessThan(initial.directory.length);
  expect(tools).toHaveLength(21);
});

test("small catalogs and harnesses without the loader retain their definitions", () => {
  expect(selectToolCatalog(tools.slice(0, 2), []).tools).toHaveLength(2);
  expect(selectToolCatalog(tools.slice(1), []).tools).toHaveLength(20);
});

test("the granted orchestrator can delegate without spending a catalogue turn", () => {
  const workflow = {
    name: "run_multi_agent_workflow",
    description: "Delegate a bounded task graph",
  };
  expect(selectToolCatalog([...tools, workflow], []).tools).toEqual([
    tools[0],
    workflow,
  ]);
  const resume = { name: "resume_multi_agent_workflow", description: "Resume" };
  const action = { name: "perform_workflow_action", description: "Perform" };
  const catalog = selectToolCatalog([...tools, workflow, resume, action], []);
  expect(catalog.tools).toContain(resume);
  expect(catalog.tools).toContain(action);
  expect(catalog.directory).not.toContain("run_multi_agent_workflow");
});

test("malformed schema requests cannot expand the selection", () => {
  expect(requestedTools("not JSON")).toEqual([]);
  expect(requestedTools({ names: ["one", 3, null, "two"] })).toEqual([
    "one",
    "two",
  ]);
  expect(requestedTools({ names: Array(20).fill("tool") })).toHaveLength(6);
});
