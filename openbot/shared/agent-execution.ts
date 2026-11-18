/** Zero disables elapsed-time limits while preserving cancellation and lease checks. */
export function agentExecutionTimeoutMs(
  fallback: number,
  environment: Record<string, string | undefined> = process.env,
): number {
  const raw = environment.OPENDUET_AGENT_TIMEOUT_MS?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0)
    throw new Error(
      "OPENDUET_AGENT_TIMEOUT_MS must be a non-negative integer.",
    );
  return value;
}

export function agentExecutionSignal(
  fallback: number,
  parent?: AbortSignal,
  environment: Record<string, string | undefined> = process.env,
): AbortSignal {
  const duration = agentExecutionTimeoutMs(fallback, environment);
  if (duration === 0) return parent ?? new AbortController().signal;
  const timeout = AbortSignal.timeout(duration);
  return parent ? AbortSignal.any([parent, timeout]) : timeout;
}
