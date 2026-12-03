import { expect, test } from "bun:test";
import { roleAllowsTool } from "../src/openduet/multiagent/runners";
import { catalogueEntry, classifyTool } from "../src/plugins/catalogue";

test("fal uses its OAuth relay and only pricing is classified as read", () => {
  const entry = catalogueEntry("fal");
  expect(entry?.auth).toMatchObject({
    kind: "user-oauth",
    clientRegistration: "dynamic",
    resource: "https://mcp.fal.ai/mcp-relay",
  });
  expect(classifyTool(entry, "get_pricing", true)).toBe("read");
  for (const tool of ["run_model", "submit_job", "submit_jobs", "upload_file", "future_tool"])
    expect(classifyTool(entry, tool, true, "read")).toBe("write");
});

test("fal pricing is available only to Animador in a user's run", () => {
  expect(roleAllowsTool("animador", "mcp__fal__get_pricing", false, "fal/get_pricing")).toBe(true);
  expect(roleAllowsTool("animador", "mcp__fal__get_pricing", true, "fal/get_pricing", "person")).toBe(true);
  expect(roleAllowsTool("animador", "mcp__fal__get_pricing", false, "fal/get_pricing", "person")).toBe(false);
  expect(roleAllowsTool("productivity", "mcp__fal__get_pricing", true, "fal/get_pricing", "person")).toBe(false);
  expect(roleAllowsTool("animador", "mcp__fal__get_pricing", true, "fal/get_pricing", "routine")).toBe(false);
  expect(roleAllowsTool("animador", "mcp__fal__submit_job", true, "fal/submit_job", "person")).toBe(false);
});
