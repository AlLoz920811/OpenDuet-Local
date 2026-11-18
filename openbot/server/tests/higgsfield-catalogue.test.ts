import { expect, test } from "bun:test";
import { catalogueEntry, classifyTool } from "../src/plugins/catalogue";

test("Higgsfield permits reviewed discovery and polling without reclassifying paid actions", () => {
  const entry = catalogueEntry("higgsfield");
  expect(entry).not.toBeNull();
  for (const name of [
    "balance",
    "get_preferences",
    "models_explore",
    "jobs_wait",
    "job_status",
    "job_display",
    "show_generation_by_ids",
  ]) {
    expect(classifyTool(entry, name, true)).toBe("read");
    expect(classifyTool(entry, name, false)).toBe("write");
    expect(classifyTool(entry, name, true, "write")).toBe("write");
  }
  for (const name of [
    "generate_image",
    "generate_video",
    "generate_image_batch",
    "media_import_url",
    "sandbox_exec",
    "publish_site",
    "unknown_future_tool",
  ]) {
    expect(classifyTool(entry, name, true, "read")).toBe("write");
  }
});
