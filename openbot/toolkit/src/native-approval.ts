import { AsyncLocalStorage } from "node:async_hooks";
import {
  AbstractAgent,
  type BaseEvent,
  EventType,
  type Message,
  Middleware,
  type RunAgentInput,
} from "@ag-ui/client";
import { Observable, type Subscription } from "rxjs";
import { withApprovalContext } from "./continuation";
import {
  HeadlessToolSuspension,
  OPENBOT_WAITING_METADATA,
} from "./headless-tools";
import type { AuditInitiator } from "./initiator";

export { OPENBOT_WAITING_METADATA };

type NativeRun = {
  input: RunAgentInput;
  messages: Message[];
  state: unknown;
  waiting?: HeadlessToolSuspension;
  waitForCall(id: string): Promise<void>;
  suspend(error: HeadlessToolSuspension): void;
};
const nativeRuns = new AsyncLocalStorage<NativeRun>();
// Provider stream callbacks may execute outside the subscription's async resource (Bun/Windows).
// Index only calls actually emitted by a live AG-UI run. A duplicate id is ambiguous and must
// fail closed; never infer a conversation from an actor, a recent run or model arguments.
const emittedCalls = new Map<string, Set<NativeRun>>();
const awaitingRun = new Map<string, Set<() => void>>();

function emittedRun(id: string | undefined): NativeRun | undefined {
  if (!id) return;
  const matches = emittedCalls.get(id);
  if (matches && matches.size > 1)
    throw new Error(
      "The native tool call identity is ambiguous across active runs.",
    );
  return matches?.values().next().value;
}

async function waitForEmittedRun(id: string): Promise<NativeRun> {
  const existing = emittedRun(id);
  if (existing) return existing;
  await new Promise<void>((resolve, reject) => {
    const listeners = awaitingRun.get(id) ?? new Set<() => void>();
    const cleanup = () => {
      clearTimeout(timer);
      listeners.delete(ready);
      if (listeners.size === 0) awaitingRun.delete(id);
    };
    const ready = () => {
      cleanup();
      resolve();
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("The native tool call was not emitted through AG-UI."));
    }, 2_000);
    listeners.add(ready);
    awaitingRun.set(id, listeners);
  });
  const run = emittedRun(id);
  if (!run) throw new Error("The native tool conversation has already ended.");
  return run;
}

/**
 * Whether the run the caller is part of is waiting on a person: one of its tool calls was held for
 * an approval or a question, and the run has stopped to wait for the answer.
 *
 * Read by a tool that must not act on a turn the person has not finished, such as the reply chips,
 * which would otherwise offer the next choice under an approval card nobody has answered yet.
 */
export function nativeRunWaiting(): boolean {
  return nativeRuns.getStore()?.waiting !== undefined;
}

export async function executeNativeApprovalTool<T>(
  name: string,
  args: unknown,
  toolCallId: string | undefined,
  initiator: AuditInitiator | undefined,
  execute: () => Promise<T>,
): Promise<T> {
  if (!toolCallId) return execute();
  const run = nativeRuns.getStore() ?? (await waitForEmittedRun(toolCallId));
  if (run.waiting) throw run.waiting;
  await run.waitForCall(toolCallId);
  if (run.waiting) throw run.waiting;
  const callMessage = run.messages.find(
    (message) =>
      message.role === "assistant" &&
      message.toolCalls?.some(
        (call) => call.id === toolCallId && call.function.name === name,
      ),
  );
  if (!callMessage)
    throw new Error(
      "The native tool call was not captured in its AG-UI conversation.",
    );
  const continuation = {
    runId: run.input.runId,
    threadId: run.input.threadId,
    toolCallId,
    toolName: name,
    args,
    messages: run.messages,
    state: run.state,
    context: run.input.context,
    forwardedProps: run.input.forwardedProps,
    initiator,
  };
  try {
    return await nativeRuns.run(run, () =>
      withApprovalContext(continuation, execute),
    );
  } catch (error) {
    /*
     * The run stops on the first decision. Another call the same step made can still stop on a
     * decision of its own while this one is ending the run: that decision stands, is drawn as its
     * own card, and is carried on with the first in one continuation once both are answered
     * (`server/src/approvals/service.ts`, `carryOn`). It must not replace the decision the run
     * already ended on.
     */
    if (error instanceof HeadlessToolSuspension && !run.waiting) {
      run.waiting = error;
      run.suspend(error);
    }
    throw error;
  }
}

class NativeStream extends AbstractAgent {
  constructor(
    private readonly source: () => Observable<BaseEvent>,
    input: RunAgentInput,
  ) {
    super({ initialMessages: input.messages, initialState: input.state });
  }
  run() {
    return this.source();
  }
}
class NativeApprovalMiddleware extends Middleware {
  run(input: RunAgentInput, next: AbstractAgent) {
    return new Observable<BaseEvent>((subscriber) => {
      let subscription: Subscription | undefined;
      const captured = new Set<string>();
      const registered = new Set<string>();
      const awaiting = new Map<
        string,
        {
          resolve(): void;
          reject(error: Error): void;
          timer: ReturnType<typeof setTimeout>;
        }
      >();
      const run: NativeRun = {
        input,
        messages: input.messages,
        state: input.state,
        waitForCall(id) {
          if (captured.has(id)) return Promise.resolve();
          return new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => {
              awaiting.delete(id);
              reject(
                new Error(
                  "The native tool call was not emitted through AG-UI.",
                ),
              );
            }, 2_000);
            awaiting.set(id, { resolve, reject, timer });
          });
        },
        suspend(error) {
          subscriber.next({
            type: EventType.CUSTOM,
            name: "openbot.headless.waiting",
            value: { ...error.waiting, message: error.message },
          });
          subscriber.next({
            type: EventType.RUN_FINISHED,
            runId: input.runId,
            threadId: input.threadId,
            outcome: {
              type: "interrupt",
              interrupts: [
                {
                  id: String(
                    error.waiting.continuation &&
                      typeof error.waiting.continuation === "object" &&
                      "toolCallId" in error.waiting.continuation
                      ? error.waiting.continuation.toolCallId
                      : (error.waiting.requestId ?? "approval"),
                  ),
                  reason: "human_input",
                  message: error.message,
                  // Also on the interrupt: a run relayed through Intelligence arrives without the
                  // CUSTOM event above, and the interrupt is what a headless turn still sees.
                  metadata: {
                    [OPENBOT_WAITING_METADATA]: {
                      ...error.waiting,
                      message: error.message,
                    },
                  },
                },
              ],
            },
          });
          subscriber.complete();
          subscription?.unsubscribe();
        },
      };
      subscription = nativeRuns.run(run, () =>
        this.runNextWithState(input, next).subscribe({
          next({ event, messages, state }) {
            run.messages = messages;
            run.state = state;
            if (
              event.type === EventType.TOOL_CALL_START &&
              typeof event.toolCallId === "string"
            ) {
              registered.add(event.toolCallId);
              const matches =
                emittedCalls.get(event.toolCallId) ?? new Set<NativeRun>();
              matches.add(run);
              emittedCalls.set(event.toolCallId, matches);
              for (const ready of [
                ...(awaitingRun.get(event.toolCallId) ?? []),
              ])
                ready();
            }
            if (!run.waiting) subscriber.next(event);
            if (
              event.type === EventType.TOOL_CALL_END &&
              typeof event.toolCallId === "string"
            ) {
              captured.add(event.toolCallId);
              const pending = awaiting.get(event.toolCallId);
              if (pending) {
                clearTimeout(pending.timer);
                awaiting.delete(event.toolCallId);
                pending.resolve();
              }
            }
          },
          error: (error) => subscriber.error(error),
          complete: () => subscriber.complete(),
        }),
      );
      return () => {
        subscription?.unsubscribe();
        for (const id of registered) {
          const matches = emittedCalls.get(id);
          matches?.delete(run);
          if (matches?.size === 0) emittedCalls.delete(id);
        }
        for (const pending of awaiting.values()) {
          clearTimeout(pending.timer);
          pending.reject(new Error("The native tool run was stopped."));
        }
        awaiting.clear();
      };
    });
  }
}
export function nativeApprovalRun(
  input: RunAgentInput,
  source: () => Observable<BaseEvent>,
) {
  return new NativeApprovalMiddleware().run(
    input,
    new NativeStream(source, input),
  );
}
