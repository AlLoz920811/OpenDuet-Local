import {
  EventType,
  type BaseEvent,
  type RunAgentInput,
  type RunFinishedEvent,
} from "@ag-ui/client";
import {
  ORCHESTRATOR_FAILURE_METADATA,
  pilotExecution,
} from "@openbot/shared/pilot-execution";
import { SERVICE_PAYMENT_NOTICE } from "@openbot/shared/service-payment";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { ThreadLockBusyError } from "@openbot/toolkit/lease";
import {
  catchError,
  concatMap,
  concatWith,
  defer,
  EMPTY,
  from,
  of,
  takeWhile,
  throwError,
  type Observable,
} from "rxjs";
import {
  failureFields,
  knownFailureCause,
  observedToolFailure,
  outputLimitCause,
  safeToolName,
  supportNotices,
} from "./failure-summary";
import {
  paymentRequired,
} from "./orchestration-failover";

const closingFailure = Symbol("closingFailure");
type Failure = {
  [closingFailure]: true;
  summary: string;
  finished?: RunFinishedEvent;
};

function terminalNotice(error: unknown) {
  const message = failureFields(error).message;
  return (
    supportNotices.find((notice) => notice === message) ??
    (paymentRequired(error) ? SERVICE_PAYMENT_NOTICE : undefined)
  );
}

/** Close a failed turn using observed causes, without another model or tool call. */
export function replyToTurnFailure(
  events: Observable<BaseEvent>,
  { threadId, runId }: Pick<RunAgentInput, "threadId" | "runId">,
  signal?: AbortSignal,
): Observable<BaseEvent> {
  return defer(() => {
    let started = false;
    let waiting = false;
    let terminal = false;
    let settledTool = false;
    const openMessages = new Set<string>();
    const calls = new Map<string, string>();
    const toolFailures = new Set<string>();
    let workflowSummary: string | undefined;
    const genericCause =
      "Ocurrió un error de ejecución sin una causa específica registrada.";
    const describe = (cause?: string) => {
      if (workflowSummary && supportNotices.some(notice => notice === workflowSummary))
        return workflowSummary;
      const issues = [...toolFailures];
      if (cause && !issues.includes(cause)) issues.push(cause);
      if (workflowSummary && !issues.length) return workflowSummary;
      return [
        workflowSummary ?? "El turno terminó con un fallo.",
        issues.map((issue) => `- ${issue}`).join("\n"),
      ]
        .filter(Boolean)
        .join("\n\n");
    };
    const failure = (error: unknown) =>
      terminalNotice(error) ??
      describe(knownFailureCause(error) ?? genericCause);
    const close = (summary: string, finished?: RunFinishedEvent): Failure => ({
      [closingFailure]: true,
      summary,
      finished,
    });

    return events.pipe(
      // A stream can complete without a lifecycle event, including when upstream startup fails.
      // Explicit Stop is outside this observer and unsubscribes it.
      concatMap((event): Observable<BaseEvent | Failure> => {
        if (event.type === EventType.RUN_STARTED) started = true;
        if (
          event.type === EventType.RUN_FINISHED ||
          event.type === EventType.RUN_ERROR
        )
          terminal = true;
        if (
          event.type === EventType.TEXT_MESSAGE_START &&
          typeof event.messageId === "string"
        )
          openMessages.add(event.messageId);
        if (
          event.type === EventType.TEXT_MESSAGE_END &&
          typeof event.messageId === "string"
        )
          openMessages.delete(event.messageId);
        if (
          event.type === EventType.CUSTOM &&
          event.name === "openbot.headless.waiting"
        )
          waiting = true;
        if (
          event.type === EventType.TOOL_CALL_START &&
          typeof event.toolCallId === "string"
        ) {
          const name = safeToolName(event.toolCallName);
          if (name) calls.set(event.toolCallId, name);
        }
        if (
          event.type === EventType.RUN_ERROR &&
          !waiting &&
          !signal?.aborted &&
          event.code !== "ABORTED"
        )
          return of(close(failure(event)));
        if (
          event.type === EventType.TOOL_CALL_RESULT &&
          typeof event.toolCallId === "string"
        ) {
          const name = calls.get(event.toolCallId);
          calls.delete(event.toolCallId);
          if (name) {
            settledTool = true;
            const failed = observedToolFailure(name, event.content);
            if (failed?.workflow) workflowSummary = failed.workflow;
            if (failed?.cause) toolFailures.add(failed.cause);
          }
          // Already issued tools in this step can settle. Do not start another model step.
          if (!waiting && !calls.size && (toolFailures.size || workflowSummary))
            return of(event, close(describe()));
        }
        if (event.type === EventType.RUN_FINISHED && !waiting) {
          const finished = event as RunFinishedEvent;
          if (finished.outcome?.type === "interrupt") return of(event);
          const finishReason = finished.metadata?.finishReason;
          const cause =
            finishReason === "length"
              ? outputLimitCause
              : finishReason === "content-filter"
                ? "El proveedor filtró la respuesta."
                : finishReason === "error"
                  ? genericCause
                  : finishReason === "tool-calls" && settledTool && !calls.size
                    ? "El turno agotó sus pasos antes de entregar una respuesta final."
                    : undefined;
          if (cause || toolFailures.size || workflowSummary)
            return of(close(describe(cause), finished));
        }
        return of(event);
      }),
      concatWith(
        defer(() =>
          terminal || waiting || signal?.aborted
            ? EMPTY
            : of(
                close(
                  describe(
                    "La ejecución se interrumpió antes de confirmar el final del turno.",
                  ),
                ),
              ),
        ),
      ),
      catchError((error: unknown) =>
        waiting ||
        signal?.aborted ||
        error instanceof HeadlessToolSuspension ||
        error instanceof ThreadLockBusyError ||
        (!signal && failureFields(error).name === "AbortError")
          ? throwError(() => error)
          : of(close(failure(error))),
      ),
      takeWhile((event) => !(closingFailure in event), true),
      concatMap((event) => {
        if (!(closingFailure in event)) return of(event);
        const { summary, finished } = event;
        pilotExecution.getStore()?.recordWorkflowResult?.("failed", summary);
        const messageId = crypto.randomUUID();
        const reply: BaseEvent[] = [];
        if (!started)
          reply.push({ type: EventType.RUN_STARTED, threadId, runId });
        for (const open of openMessages)
          reply.push({ type: EventType.TEXT_MESSAGE_END, messageId: open });
        reply.push(
          { type: EventType.TEXT_MESSAGE_START, messageId, role: "assistant" },
          { type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta: summary },
          { type: EventType.TEXT_MESSAGE_END, messageId },
          {
            ...finished,
            type: EventType.RUN_FINISHED,
            threadId,
            runId,
            metadata: {
              ...finished?.metadata,
              [ORCHESTRATOR_FAILURE_METADATA]: true,
            },
          },
        );
        return from(reply);
      }),
    );
  });
}
