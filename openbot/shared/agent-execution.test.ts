import { expect, test } from "bun:test";
import {
  agentExecutionSignal,
  agentExecutionTimeoutMs,
} from "./agent-execution";

test("an unlimited agent remains active until explicitly cancelled", async () => {
  const parent = new AbortController();
  const signal = agentExecutionSignal(1, parent.signal, {
    OPENDUET_AGENT_TIMEOUT_MS: "0",
  });
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(signal.aborted).toBe(false);
  parent.abort(new Error("Stopped by user"));
  expect(signal.aborted).toBe(true);
  expect(signal.reason.message).toBe("Stopped by user");
});

test("finite execution limits and unset defaults still work", async () => {
  expect(agentExecutionTimeoutMs(110000, {})).toBe(110000);
  const signal = agentExecutionSignal(110000, undefined, {
    OPENDUET_AGENT_TIMEOUT_MS: "1",
  });
  await new Promise((resolve) => setTimeout(resolve, 5));
  expect(signal.aborted).toBe(true);
  expect(signal.reason.name).toBe("TimeoutError");
  for (const value of ["-1", "1.5", "NaN"])
    expect(() =>
      agentExecutionTimeoutMs(1, { OPENDUET_AGENT_TIMEOUT_MS: value }),
    ).toThrow();
});
