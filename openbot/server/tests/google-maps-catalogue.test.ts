import { expect, test } from "bun:test";
import {
  catalogueEntry,
  classifyTool,
  hostAdmissible,
  resolveServerUrl,
} from "../src/plugins/catalogue";

test("Maps credentials only go to the official HTTPS MCP endpoint", () => {
  const entry = catalogueEntry("google-maps");
  expect(entry).not.toBeNull();
  expect(resolveServerUrl("google-maps")?.url).toBe(
    "https://mapstools.googleapis.com/mcp",
  );
  expect(entry?.auth).toEqual({
    kind: "deployment-bearer",
    header: "X-Goog-Api-Key",
  });
  for (const host of [
    "http://mapstools.googleapis.com",
    "https://mapstools.googleapis.com.evil.test",
    "https://evil.test/mapstools.googleapis.com",
  ]) {
    expect(hostAdmissible(entry!, host)).toBe(false);
  }
});

test("Maps' reviewed reads cannot admit new remote tools or replace traffic routing", () => {
  const entry = catalogueEntry("google-maps");
  for (const tool of [
    "search_places",
    "search_along_route",
    "lookup_weather",
    "resolve_names",
    "resolve_maps_urls",
  ]) {
    expect(classifyTool(entry, tool, true)).toBe("read");
    expect(classifyTool(entry, tool, false)).toBe("write");
  }
  expect(classifyTool(entry, "compute_routes", true, "read")).toBe("write");
  expect(classifyTool(entry, "future_remote_action", true, "read")).toBe(
    "write",
  );
});
