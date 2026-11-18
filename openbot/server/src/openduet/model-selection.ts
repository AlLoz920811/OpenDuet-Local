/** These deployment names must match the model IDs exposed by the Foundry account. */
export function openDuetModelsFor(environment: NodeJS.ProcessEnv) {
  const generation = environment.OPENDUET_MODEL_GENERATION?.trim();
  if (!generation || generation === "previous")
    return { sol: "gpt-6.1-sol", astra: "gpt-6-astra" } as const;
  if (generation === "6.2")
    return { sol: "gpt-6.2-sol", astra: "gpt-6.2-astra" } as const;
  throw new Error("OPENDUET_MODEL_GENERATION must be previous or 6.2.");
}

export const openDuetModels = openDuetModelsFor(process.env);
