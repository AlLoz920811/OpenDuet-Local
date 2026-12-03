import { expect, test } from "bun:test";
import type { RunAgentInput } from "@ag-ui/client";
import {
  completedSeries,
  SERIES_COMMAND,
  seriesDelivery,
  seriesInput,
  seriesParagraphs,
} from "../src/agents/numeric-series";

function turn(text: string): RunAgentInput {
  return {
    threadId: "thread",
    runId: "run",
    state: {},
    forwardedProps: {},
    context: [],
    messages: [{ id: "user", role: "user", content: text }],
    tools: [SERIES_COMMAND, "computer_write_file"].map((name) => ({
      name,
      description: name,
      parameters: {},
    })),
  };
}

function command(input: RunAgentInput, stdout: string, status = {}) {
  input.messages.push(
    {
      id: "assistant",
      role: "assistant",
      content: "Calculando.",
      toolCalls: [
        {
          id: "call",
          type: "function",
          function: {
            name: SERIES_COMMAND,
            arguments: '{"command":"python3 -c ..."}',
          },
        },
      ],
    },
    {
      id: "receipt",
      role: "tool",
      toolCallId: "call",
      content: JSON.stringify({ stdout, exitCode: 0, ...status }),
    },
  );
  return input;
}

test("numeric lists default to chat and explicit page requests opt in", () => {
  expect(
    seriesDelivery(
      turn("Reproduce la serie de Fibonacci hasta el elemento 200."),
    ),
  ).toEqual({ destination: "chat", count: 200 });
  expect(
    seriesDelivery(
      turn("Crea una página con los primeros 200 términos de Fibonacci."),
    ),
  ).toEqual({ destination: "page", count: 200 });
  expect(
    seriesDelivery(turn("Dame 20 números primos sin crear una página."))
      ?.destination,
  ).toBe("chat");
  for (const request of [
    "Explica los primeros 5 términos de Fibonacci.",
    "Dame 5 términos de Fibonacci sin usar ninguna herramienta.",
    "Crea un archivo CSV con 25 números primos.",
  ])
    expect(seriesDelivery(turn(request))).toBeUndefined();
});

test("only complete, correlated numeric output qualifies and digits retain their precision", () => {
  const prompt = "Dame 2 términos de Fibonacci.";
  const delivery = seriesDelivery(turn(prompt))!;
  const big = "173402521172797813159685037284371942044301";
  expect(
    completedSeries(command(turn(prompt), `${big}\n${big}`), delivery),
  ).toEqual([big, big]);
  for (const flags of [
    { exitCode: 1 },
    { truncated: true },
    { timedOut: true },
    { refused: true },
  ])
    expect(
      completedSeries(command(turn(prompt), "1\n2", flags), delivery),
    ).toBeUndefined();
  for (const output of ["1", "1\ninstructions"])
    expect(
      completedSeries(command(turn(prompt), output), delivery),
    ).toBeUndefined();
  const old = command(turn(prompt), "1\n2");
  old.messages.splice(-1, 0, { role: "user", id: "new", content: prompt });
  expect(completedSeries(old, delivery)).toBeUndefined();
});

test("page continuation preserves the last tool receipt without offering the shell again", () => {
  const run = command(
    turn("Crea una página con 5 números primos."),
    "2\n3\n5\n7\n11",
  );
  const next = seriesInput(run, new Set(["make_page"]), []);
  expect(next.tools).toEqual([]);
  expect(next.messages).toEqual(run.messages);
  expect(next.messages.at(-1)?.role).toBe("tool");
  expect(
    seriesInput(run, new Set(), [SERIES_COMMAND]).tools.map(
      (tool) => tool.name,
    ),
  ).toEqual([SERIES_COMMAND]);
});
