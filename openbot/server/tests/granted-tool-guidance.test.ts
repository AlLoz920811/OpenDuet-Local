import { describe, expect, test } from "bun:test";
import { estimateTokens } from "@openbot/shared/model-budget";
import type { GrantedTool } from "@openbot/toolkit/granted-tool";
import { z } from "zod";
import { grantedToolGuidance } from "../src/plugins/tools";

const tool = (name: string): GrantedTool => ({
  name,
  ref: name.replace(/^mcp__/, "").replace("__", "/"),
  description: "A granted test capability.",
  parameters: z.object({}),
  execute: async () => "ok",
});

describe("lazy catalogue holdings guidance", () => {
  test("avoids repeating a large directory while keeping system access discoverable", () => {
    const tools = Array.from({ length: 100 }, (_, index) =>
      tool(`mcp__google-maps__geospatial_capability_${index}`),
    );
    const eager = grantedToolGuidance(tools);
    const lazy = grantedToolGuidance(tools, [], { lazyCatalog: true });

    expect(lazy).toContain("google-maps: 100 granted tools");
    expect(lazy).not.toContain("geospatial_capability_0");
    expect(lazy).toContain("load_tools");
    expect(lazy).toContain("before declaring a capability unavailable");
    expect(lazy).toContain("is not a missing grant");
    expect(lazy).toContain("neither grants nor approval requirements");
    expect(estimateTokens(lazy)).toBeLessThan(estimateTokens(eager) * 0.6);
  });

  test("keeps connector and missing-grant boundaries with unloaded schemas", () => {
    const guidance = grantedToolGuidance(
      [tool("mcp__google-drive__search_files"), tool("show_app_access")],
      ["google-drive", "composio-gmail"],
      { lazyCatalog: true },
    ).replace(/\s+/g, " ");

    expect(guidance).toContain("Do NOT browse to one of their websites");
    expect(guidance).toContain("do not ask the person to sign in");
    expect(guidance).toContain("If no granted tool in the directory covers");
    expect(guidance).toContain("administrator can grant it on that connector");
    expect(guidance).toContain(
      "This deployment also connects to: composio-gmail. You hold none of their tools.",
    );
    expect(guidance).toContain("call show_app_access with its name");
    expect(guidance).not.toContain("this deployment: 1 granted tools");
  });

  test("does not invent holdings or change the eager default", () => {
    expect(grantedToolGuidance([], [], { lazyCatalog: true })).toBe("");
    const tools = [tool("mcp__google-drive__search_files")];
    expect(grantedToolGuidance(tools)).toBe(
      grantedToolGuidance(tools, [], { lazyCatalog: false }),
    );
    expect(grantedToolGuidance(tools)).toContain("google-drive: search_files");
    expect(grantedToolGuidance(tools)).not.toContain("load_tools");
  });
});
