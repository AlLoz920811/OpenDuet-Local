import { expect, test } from "bun:test";
import { catalogueEntry, classifyTool } from "../src/plugins/catalogue";
import { isHiggsfieldCreativeQuote } from "../src/plugins/higgsfield-creative";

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

test("the verified narration quote can be read without granting audio generation or a quote-ref submission", () => {
  const ref = "higgsfield/generate_audio";
  const prompt = "Guion público de prueba.";
  const params = {
    model: "elevenlabs_v4",
    prompt,
    dialogue: [{ text: prompt, voice_type: "preset", voice_id: "00000000-0000-4000-9000-000000000002" }],
    stability: .5,
    similarity_boost: .75,
    batch_size: 1,
    get_cost: true,
  };
  expect(isHiggsfieldCreativeQuote(ref, { params: JSON.stringify(params) })).toBe(true);
  expect(isHiggsfieldCreativeQuote(ref, { params: { ...params, get_cost: false } })).toBe(false);
  expect(isHiggsfieldCreativeQuote(ref, { params: { ...params, ref: "quote:test" } })).toBe(false);
  expect(isHiggsfieldCreativeQuote(ref, { params: { ...params, batch_size: 2 } })).toBe(false);
  expect(isHiggsfieldCreativeQuote(ref, { params: { ...params, prompt: { ref: "sandbox:local" } } })).toBe(false);
});
