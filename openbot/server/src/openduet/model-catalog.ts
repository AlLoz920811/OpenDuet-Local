import type { UsageModelDefinition } from "@openbot/shared/model-usage";
import { shippedModelCatalog } from "@openbot/shared/model-usage-catalog";

const configured: UsageModelDefinition[] = [];

/** Call alongside the configuration that chooses a model; never initialize a quota just to list it. */
export function registerUsageModel(definition: UsageModelDefinition) {
  if (
    !configured.some(
      (entry) =>
        entry.provider === definition.provider &&
        entry.model === definition.model &&
        entry.role === definition.role &&
        entry.sourceId === definition.sourceId,
    )
  )
    configured.push({ ...definition });
}

export function usageModelCatalog(): UsageModelDefinition[] {
  return [...shippedModelCatalog(), ...configured];
}
