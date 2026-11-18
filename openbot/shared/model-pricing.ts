import { summarizeUsage, type UsageCatalogModel } from "./model-usage";

export type ModelPrice = {
  inputPerMillion: number;
  outputPerMillion: number;
  source: string;
  basis: string;
  note?: string;
};

export const PRICES_CHECKED_ON = "2026-11-18";
const foundrySource =
  "https://devblogs.microsoft.com/foundry/whats-new-in-microsoft-foundry-september-2026/";
const foundry62Source =
  "https://techcommunity.microsoft.com/blog/azure-ai-foundry-blog/gpt-6-2-astra-and-gpt-6-2-sol-now-generally-available-in-microsoft-foundry/4574122";
const foundryBasis = "Azure Global Standard · contexto corto";

// Reference list prices, not an account's negotiated invoice. Exact model IDs only:
// a new deployment alias or model must not silently inherit another model's rate.
const prices: Readonly<Record<string, ModelPrice>> = {
  "openai/gpt-6.2-sol": {
    inputPerMillion: 2,
    outputPerMillion: 10,
    source: foundry62Source,
    basis: foundryBasis,
  },
  "openai/gpt-6.2-astra": {
    inputPerMillion: 8,
    outputPerMillion: 40,
    source: foundry62Source,
    basis: foundryBasis,
  },
  "openai/gpt-6.1-sol": {
    inputPerMillion: 2,
    outputPerMillion: 10,
    source: foundrySource,
    basis: foundryBasis,
  },
  "openai/gpt-6-astra": {
    inputPerMillion: 10,
    outputPerMillion: 50,
    source: foundrySource,
    basis: foundryBasis,
  },
  "openai/gpt-6-luna": {
    inputPerMillion: 0.1,
    outputPerMillion: 0.5,
    source: foundrySource,
    basis: foundryBasis,
  },
  "openai/gpt-6.1-terra": {
    inputPerMillion: 1,
    outputPerMillion: 5,
    source:
      "https://techcommunity.microsoft.com/blog/azure-ai-foundry-blog/gpt-6-1-terra-now-generally-available-in-microsoft-foundry-build-agents-that-see/4567769",
    basis: foundryBasis,
  },
  "google/gemini-4-argon": {
    inputPerMillion: 4,
    outputPerMillion: 20,
    source: "https://cloud.google.com/model-garden/pricing",
    basis: "Vertex AI Global · tarifa de lista antes de créditos",
    note: "La promoción hasta el 30/11/2026 devuelve el 50% del gasto elegible en créditos; aquí no se descuenta.",
  },
};

export function modelPrice(provider: string, model: string): ModelPrice | null {
  return prices[`${provider}/${model}`] ?? null;
}

export type CostEstimate = {
  inputUsd: number | null;
  outputUsd: number | null;
  totalUsd: number | null;
  partial: boolean;
};

export function estimateUsageCost(
  measurements: UsageCatalogModel["measurements"],
  price: ModelPrice | null,
): CostEstimate {
  const { tokens, partial } = summarizeUsage(measurements);
  if (!price || tokens === null)
    return { inputUsd: null, outputUsd: null, totalUsd: null, partial: true };
  // Never charge reserved quota or use total tokens at an averaged price.
  const inputUsd = (tokens.input * price.inputPerMillion) / 1_000_000;
  const outputUsd = (tokens.output * price.outputPerMillion) / 1_000_000;
  return { inputUsd, outputUsd, totalUsd: inputUsd + outputUsd, partial };
}

export function estimateCatalogCost(catalog: UsageCatalogModel[]) {
  const estimates = catalog.map((entry) =>
    estimateUsageCost(
      entry.measurements,
      modelPrice(entry.provider, entry.model),
    ),
  );
  const known = estimates.filter((estimate) => estimate.totalUsd !== null);
  return {
    inputUsd: known.length
      ? known.reduce((sum, estimate) => sum + (estimate.inputUsd ?? 0), 0)
      : null,
    outputUsd: known.length
      ? known.reduce((sum, estimate) => sum + (estimate.outputUsd ?? 0), 0)
      : null,
    totalUsd: known.length
      ? known.reduce((sum, estimate) => sum + (estimate.totalUsd ?? 0), 0)
      : null,
    partial: estimates.some((estimate) => estimate.partial),
    estimatedModels: known.length,
    totalModels: catalog.length,
  };
}
