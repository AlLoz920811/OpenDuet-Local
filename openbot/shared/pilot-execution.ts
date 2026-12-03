import { AsyncLocalStorage } from "node:async_hooks";

export const ORCHESTRATOR_FAILURE_METADATA = "openduetTurnFailed";

/** Only turns belonging to a personal chat job install these hooks. */
export type PilotExecution = {
  checkpoint(signal?: AbortSignal): Promise<void>;
  recordWorkflowResult?(phase: "completed" | "failed", text: string): void;
  useModel<T>(
    model: string,
    signal: AbortSignal | undefined,
    operation: () => Promise<T>,
  ): Promise<T>;
};
export const pilotExecution = new AsyncLocalStorage<PilotExecution>();
