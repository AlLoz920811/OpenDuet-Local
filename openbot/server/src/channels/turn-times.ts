type Event = Record<string, unknown>;
type Timing = { started: number; ended?: number };

function record(value: unknown): Event | undefined {
  return value && typeof value === "object" ? value as Event : undefined;
}

/** One prompt can span multiple runs when the client returns tool results. */
export function threadTurnTimes(events: readonly Event[]) {
  const turns = new Map<string, Timing>();
  const runs = new Map<string, string>();
  const calls = new Map<string, string>();
  for (const event of events) {
    const at = typeof event.timestamp === "string" ? Date.parse(event.timestamp) : event.timestamp;
    const run = event.runId ?? event.run_id;
    if (typeof at !== "number" || !Number.isFinite(at) || typeof run !== "string") continue;
    if (event.type === "RUN_STARTED") {
      const messages = record(event.input)?.messages;
      if (!Array.isArray(messages)) continue;
      const last = record(messages.at(-1));
      const prompt = last?.role === "user" && typeof last.id === "string" ? last.id :
        last?.role === "tool" && typeof last.toolCallId === "string" ? calls.get(last.toolCallId) : undefined;
      if (!prompt) continue;
      runs.set(run, prompt);
      const started = Math.min(turns.get(prompt)?.started ?? at, at);
      turns.set(prompt, { started });
      continue;
    }
    const prompt = runs.get(run);
    if (!prompt) continue;
    if (event.type === "TOOL_CALL_START" && typeof event.toolCallId === "string")
      calls.set(event.toolCallId, prompt);
    if (event.type === "RUN_FINISHED" || event.type === "RUN_ERROR") {
      const timing = turns.get(prompt)!;
      if (at >= timing.started) timing.ended = Math.max(timing.ended ?? at, at);
    }
  }
  return Object.fromEntries(turns);
}
