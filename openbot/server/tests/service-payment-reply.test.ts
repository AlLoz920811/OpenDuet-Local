import { expect, test } from "bun:test";
import { EventType, type BaseEvent } from "@ag-ui/client";
import { ORCHESTRATOR_FAILURE_METADATA, pilotExecution } from "@openbot/shared/pilot-execution";
import { firstValueFrom, from, throwError, toArray } from "rxjs";
import { replyToTurnFailure } from "../src/openduet/turn-failure-reply";

const turn = { threadId: "chat", runId: "request" };
const start = { type: EventType.RUN_STARTED, ...turn } as const;
const finish = { type: EventType.RUN_FINISHED, ...turn } as const;
const failureFinish = { ...finish, metadata: { [ORCHESTRATOR_FAILURE_METADATA]: true } };
const message = "Servicio no disponible en este momento por falta de pago";

test("posts one assistant reply and keeps the job failed on a Vertex billing error", async () => {
  const failures: Array<[string, string]> = [];
  const events = await pilotExecution.run({
    checkpoint: async () => {},
    useModel: (_model, _signal, operation) => operation(),
    recordWorkflowResult: (phase, text) => failures.push([phase, text]),
  }, () => firstValueFrom(replyToTurnFailure(from<BaseEvent[]>([
    start,
    { type: EventType.RUN_ERROR, message: "There are issues with your billing account, please resolve / pay your outstanding balance for project: projects/example" },
    finish,
  ]), turn).pipe(toArray())));

  const messageId = expect.any(String);
  expect(events).toEqual([
    start,
    { type: EventType.TEXT_MESSAGE_START, messageId, role: "assistant" },
    { type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta: message },
    { type: EventType.TEXT_MESSAGE_END, messageId },
    failureFinish,
  ]);
  expect(failures).toEqual([["failed", message]]);
});

test("handles a payment-required HTTP error before the run starts", async () => {
  const cause = Object.assign(new Error("Payment required by the service"), { statusCode: 402 });
  const events = await firstValueFrom(replyToTurnFailure(
    throwError(() => new Error("Provider request failed", { cause })),
    turn,
  ).pipe(toArray()));
  expect(events[0]).toEqual(start);
  expect(events[2]).toMatchObject({ type: EventType.TEXT_MESSAGE_CONTENT, delta: message });
  expect(events.at(-1)).toEqual(failureFinish);
});

test("reports permission and quota failures distinctly from billing", async () => {
  const denied = { type: EventType.RUN_ERROR, code: "403", message: "Permission denied" } as const;
  const rateLimit = Object.assign(new Error("Quota exceeded"), { statusCode: 429 });
  for (const [source, cause] of [
    [from([start, denied]), "La operación fue rechazada por falta de permisos."],
    [throwError(() => rateLimit), "Se alcanzó un límite de cuota o de solicitudes."],
  ] as const) {
    const events = await firstValueFrom(replyToTurnFailure(source, turn).pipe(toArray()));
    expect(events.find(event => event.type === EventType.TEXT_MESSAGE_CONTENT))
      .toMatchObject({ delta: expect.stringContaining(cause) });
    expect(events.at(-1)).toEqual(failureFinish);
  }
});
