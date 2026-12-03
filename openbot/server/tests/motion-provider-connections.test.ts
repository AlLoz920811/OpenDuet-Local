import { describe, expect, test } from "bun:test";
import { catalogueEntry, classifyTool } from "../src/plugins/catalogue";
import { motionProviderTools } from "../src/openduet/multiagent/motion";
import * as wave from "../src/plugins/wavespeed";
import * as eleven from "../src/plugins/elevenlabs-cli";

describe("Motion Creative connectors", () => {
  test("allows the installed roles only their own media operations", () => {
    expect(motionProviderTools.animador).toContain("wavespeed/api_generate_avatar");
    expect(motionProviderTools.animador).not.toContain("wavespeed/api_edit_video");
    expect(motionProviderTools.guionista).toContain("elevenlabs-cli/text_to_dialogue");
    expect(motionProviderTools.publicador).not.toContain("elevenlabs-cli/text_to_dialogue");
  });

  test("keeps quotations and polling as reads and paid actions as writes", () => {
    const entry = catalogueEntry("wavespeed");
    expect(classifyTool(entry, "api_quote", true)).toBe("read");
    expect(classifyTool(entry, "api_result", true)).toBe("read");
    expect(classifyTool(entry, "api_generate_avatar", true, "read")).toBe("write");
    expect(classifyTool(entry, "api_create_upload", true, "read")).toBe("write");
    expect(classifyTool(catalogueEntry("elevenlabs-cli"), "text_to_dialogue", true, "read")).toBe("write");
  });

  test("rejects a different actor before reaching either vendor", async () => {
    const actor = { actorId: "other", token: JSON.stringify({ ownerId: "owner" }) };
    await expect(eleven.callTool(actor, "list_voices", {})).rejects.toThrow();
    const waveToken = JSON.stringify({ ownerId: "owner", apiKey: "dummy" });
    await expect(wave.callTool({ ...actor, token: waveToken, url: "https://api.wavespeed.ai/mcp" }, "get_balance", {})).rejects.toThrow();
  });
});
