import { expect, test } from "bun:test";
import { type BaseEvent, EventType, type RunAgentInput } from "@ag-ui/client";
import { frameTaskBrief } from "@openbot/shared/task-brief";
import { HeadlessToolsMiddleware } from "@openbot/toolkit/headless-tools";
import { lastValueFrom, toArray } from "rxjs";
import { asksForInfluencerReelPlan, influencerReelPlanAgent } from "../src/agents/influencer-reel-plan";

const ask = "Enlista los pasos para crear otro reel de Liza con datos específicos del proyecto Influencer. Usa como referencia el último reel terminado.";
const identity = { agentId: "openduet", description: "OpenDuet" };
const tools = ["computer_list_files", "computer_read_file"].map(name => ({
  name, description: name, parameters: { type: "object" },
}));
const input: RunAgentInput = {
  threadId: "test", runId: "test", state: {}, context: [], tools, forwardedProps: {},
  messages: [{ id: "m", role: "user", content: frameTaskBrief(ask) }],
};
const root = "Influencer/Reels/fuentes";
const date = "2026-11-27";
const advanced = "2026-11-28";
const entry = (date: string) => ({ path: root + "/" + date, kind: "folder" });
const m = {
  date, selected_mod: "MOD3", status: "complete_verified", master_duration: 60,
  voice: { name: "Liza", model: "elevenlabs_v4", voice_type: "preset", voice_selection: "Higgsfield" },
  reel: "Reels/" + date + "-noticias-ia-reel.mp4",
  shots: [0, 240, 540, 780, 1140, 1380, 1650].map((start_frame, i, starts) => ({
    take: i + 1, start_frame, end_frame: starts[i + 1] ?? 1800, reference: "MOD3/HD/frame3.png",
  })),
  lipsync: { model: "Kling Avatars 2.0", quality: "Pro", actual_video_credits: 123 },
  verification: { fps: 30, frames: 1800, seconds: 60, size: [1080, 1920], opening_zoom: { scale: 1.05, duration_seconds: 4 } },
};
const extract = (events: BaseEvent[]) => events.flatMap(event =>
  event.type === EventType.TEXT_MESSAGE_CONTENT ? [event.delta] : []).join("");

test("only an independent request for steps uses this read-only workflow", () => {
  expect(asksForInfluencerReelPlan(ask)).toBe(true);
  expect(asksForInfluencerReelPlan("Dame los pasos para hacer un nuevo reel de la influencer con datos específicos.")).toBe(true);
  for (const text of [ask + " Y publícalo.", "Genera un reel de Liza.", ask.replace("último reel", "reel del 26")]) {
    expect(asksForInfluencerReelPlan(text)).toBe(false);
  }
  expect(influencerReelPlanAgent(identity, { ...input, tools: tools.slice(0, 1) })).toBeUndefined();
});

test("uses the newest completed manifest across pages and renders its exact evidence", async () => {
  const called: string[] = [];
  const middleware = new HeadlessToolsMiddleware(tools.map(definition => ({
    definition,
    execute: async (args: unknown) => {
      const { path, cursor } = args as {path: string; cursor?: string};
      called.push(path);
      if (definition.name === "computer_list_files")
        return cursor ? { ok: true, entries: [entry(advanced)] } :
          { ok: true, entries: [entry(date)], truncated: true, nextCursor: "more" };
      return { ok: true, text: JSON.stringify(path.includes(advanced) ? { ...m, date: advanced, status: "pending" } : m) };
    },
  })));
  const events = await lastValueFrom(middleware.run(input, influencerReelPlanAgent(identity, input)!).pipe(toArray()));
  expect(called).toEqual([root, root, root + "/" + advanced + "/produccion.json", root + "/" + date + "/produccion.json"]);
  const answer = extract(events);
  for (const text of [date, "MOD3/HD/frame3.png", "preset Liza de Higgsfield", "Eleven v4", "Kling Avatars 2.0 Pro",
    "123 créditos", "5 % en los primeros 4 s", "1080 × 1920", "30 fps", "1800 fotogramas", "01:00:00"]) {
    expect(answer).toContain(text);
  }
  expect(answer.match(/^\| [1-7] \|/gm)).toHaveLength(7);
});

test("fails closed when source data is unavailable or inconsistent", async () => {
  const middleware = new HeadlessToolsMiddleware(tools.map(definition => ({
    definition,
    execute: async () => definition.name === "computer_list_files" ? { ok: true, entries: [entry(date)] } :
      { ok: true, text: JSON.stringify({ ...m, verification: { ...m.verification, frames: 1801 } }) },
  })));
  const events = await lastValueFrom(middleware.run(input, influencerReelPlanAgent(identity, input)!).pipe(toArray()));
  expect(extract(events)).toContain("No encontré un registro completo y verificable");
  expect(extract(events)).not.toContain("Kling");
});
