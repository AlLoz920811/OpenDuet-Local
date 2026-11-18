import spec from "./model-providers.json";
import type {
  UsageCatalogModel,
  ModelUsageReport,
  UsageModelDefinition,
  UsageSource,
} from "./model-usage";

/** Runtime registrations identify architecture members, including models with no requests yet.
 * Fail closed when an older server has no catalogue; observed traffic alone does not imply membership.
 */
export function architectureUsageCatalog(
  report: ModelUsageReport,
): UsageCatalogModel[] {
  return (report.catalog ?? []).flatMap((entry) => {
    const roles = entry.roles.filter((role) =>
      role.startsWith("Multiagente: "),
    );
    return roles.length ? [{ ...entry, roles }] : [];
  });
}

/** References shipped by OpenDuet, not a claim of entitlement at the vendor. */
export function shippedModelCatalog(): UsageModelDefinition[] {
  return [
    ...Object.entries(spec.providers).map(([provider, value]) => ({
      provider,
      model: value.default_model,
      role: "Catálogo de OpenDuet",
    })),
    ...Object.values(spec.bots).map(({ provider, model }) => ({
      provider,
      model,
      role: "Catálogo de OpenDuet",
    })),
  ];
}

/** Merge catalogue and observations without manufacturing budgets or requests for unused models. */
export function buildUsageCatalog(
  sources: UsageSource[],
  definitions: UsageModelDefinition[],
): UsageCatalogModel[] {
  const models = new Map<string, UsageCatalogModel>();
  const entry = (provider: string, model: string) => {
    const id = `${provider}/${model}`;
    let found = models.get(id);
    if (!found) {
      found = {
        id,
        provider,
        model,
        roles: [],
        status: "unused",
        measurements: [],
      };
      models.set(id, found);
    }
    return found;
  };
  for (const definition of definitions) {
    const row = entry(definition.provider, definition.model);
    if (!row.roles.includes(definition.role)) row.roles.push(definition.role);
    if (
      definition.sourceId &&
      !row.measurements.some((item) => item.sourceId === definition.sourceId)
    ) {
      row.measurements.push({
        sourceId: definition.sourceId,
        label:
          sources.find((source) => source.id === definition.sourceId)?.label ??
          "Servicio configurado",
        snapshot: null,
      });
    }
  }
  for (const source of sources) {
    for (const snapshot of source.models) {
      const row = entry(snapshot.provider, snapshot.model);
      // Multiple deployments may share a model ID; their quotas remain independent.
      const placeholder = row.measurements.findIndex(
        (item) => item.sourceId === source.id && !item.snapshot,
      );
      const measurement = {
        sourceId: source.id,
        label: source.label,
        snapshot: source.available ? snapshot : null,
      };
      if (placeholder >= 0) row.measurements[placeholder] = measurement;
      else row.measurements.push(measurement);
    }
  }
  for (const row of models.values()) {
    if (
      row.measurements.some(
        ({ snapshot }) =>
          !snapshot ||
          (snapshot.unreportedResponses > 0 &&
            snapshot.reportedResponses === 0),
      )
    )
      row.status = "unavailable";
    else if (
      row.measurements.some(
        ({ snapshot }) =>
          snapshot && (snapshot.requests > 0 || snapshot.queued > 0),
      )
    )
      row.status = "active";
  }
  const order = { active: 0, unused: 1, unavailable: 2 };
  return [...models.values()].sort(
    (a, b) =>
      order[a.status] - order[b.status] ||
      a.provider.localeCompare(b.provider) ||
      a.model.localeCompare(b.model),
  );
}
