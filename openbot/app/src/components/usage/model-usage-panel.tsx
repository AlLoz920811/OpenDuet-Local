import { modelPrice } from "@openbot/shared/model-pricing";
import type {
  ModelUsage,
  ModelUsageReport,
  UsageCatalogModel,
  UsageStatus,
} from "@openbot/shared/model-usage";
import { architectureUsageCatalog } from "@openbot/shared/model-usage-catalog";
import { useId, useState } from "react";
import { DuetIcon } from "@/components/duet/icons";
import { Button } from "@/components/ui/button";
import { ModelConsumption, SourceConsumption, TotalCost } from "./model-cost";

const number = new Intl.NumberFormat("es-MX");
const date = new Intl.DateTimeFormat("es-MX", {
  dateStyle: "short",
  timeStyle: "short",
});
const providers: Record<string, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google",
};

const statuses: Record<UsageStatus, string> = {
  active: "Activo",
  unused: "Sin uso",
  unavailable: "Sin medición disponible",
};
const filters = [
  { id: "all", label: "Todos" },
  { id: "active", label: "Activos" },
  { id: "unused", label: "Sin uso" },
  { id: "unavailable", label: "Sin medición disponible" },
] as const;

function CatalogRow({
  entry,
  now,
  stale,
}: {
  entry: UsageCatalogModel;
  now: number;
  stale: boolean;
}) {
  const unconfigured = entry.measurements.length === 0;
  const multipleSources = entry.measurements.length > 1;
  const [expanded, setExpanded] = useState(false);
  const breakdownId = useId();
  return (
    <article
      aria-label={entry.model}
      className="grid min-w-0 gap-5 border-b border-duet-hair py-6 lg:grid-cols-[1.1fr_2fr] lg:gap-8"
    >
      <div className="min-w-0">
        <h2 className="break-words text-base font-semibold text-duet-ink">
          {entry.model}
        </h2>
        <p className="mt-1 text-sm text-duet-ink-2">
          {providers[entry.provider] ?? entry.provider}
        </p>
        <p
          className={`mt-2 inline-flex max-w-full items-center gap-1.5 rounded-md px-2 py-1 text-xs font-medium ${entry.status === "active" ? "bg-duet-accent-soft text-duet-accent" : "bg-duet-tile text-duet-ink-2"}`}
        >
          <DuetIcon
            name={
              entry.status === "active"
                ? "activity"
                : entry.status === "unused"
                  ? "clock"
                  : "alert"
            }
            size={14}
          />
          {statuses[entry.status]}
        </p>
        {entry.roles
          .filter((role) => role !== "Catálogo de OpenDuet")
          .map((role) => (
            <p key={role} className="mt-2 text-xs text-duet-ink-2">
              {role}
            </p>
          ))}
        {unconfigured ? (
          <p className="mt-2 text-xs text-duet-ink-2">Aún sin mediciones</p>
        ) : null}
      </div>
      <div className="min-w-0 space-y-5">
        <ModelConsumption entry={entry} stale={stale} />
        {unconfigured ? (
          <UnknownMeasurements unused />
        ) : multipleSources ? (
          <div>
            <Button
              variant="ghost"
              className="min-h-11"
              aria-expanded={expanded}
              aria-controls={breakdownId}
              onClick={() => setExpanded((value) => !value)}
            >
              <span aria-hidden className={expanded ? "rotate-90" : ""}>
                <DuetIcon name="chevronRight" size={16} />
              </span>
              {expanded ? "Ocultar" : "Ver"} desglose por origen
            </Button>
            <div id={breakdownId} hidden={!expanded} className="mt-3 space-y-5">
              {expanded ? (
                <SourceMeasurements entry={entry} now={now} stale={stale} />
              ) : null}
            </div>
          </div>
        ) : (
          <SourceMeasurements entry={entry} now={now} stale={stale} />
        )}
      </div>
    </article>
  );
}

function SourceMeasurements({
  entry,
  now,
  stale,
}: {
  entry: UsageCatalogModel;
  now: number;
  stale: boolean;
}) {
  return entry.measurements.map((measurement, index) => (
    <div key={`${measurement.sourceId}-${measurement.snapshot?.id ?? index}`}>
      <p className="mb-3 text-xs text-duet-ink-2">
        {measurement.label}
        {measurement.snapshot
          ? ` · Desde ${date.format(measurement.snapshot.since)}`
          : " · Sin telemetría"}
      </p>
      {entry.measurements.length > 1 ? (
        <SourceConsumption
          measurement={measurement}
          price={modelPrice(entry.provider, entry.model)}
        />
      ) : null}
      {measurement.snapshot ? (
        <>
          <ModelMeasurements
            model={measurement.snapshot}
            now={now}
            stale={stale}
          />
          <RequestBreakdown breakdown={measurement.snapshot.requestBreakdown} />
        </>
      ) : (
        <UnknownMeasurements unused={false} />
      )}
    </div>
  ));
}

function UnknownMeasurements({ unused }: { unused: boolean }) {
  return (
    <dl className="grid min-w-0 grid-cols-2 gap-x-6 gap-y-4 xl:grid-cols-3">
      <div>
        <dt className="text-xs text-duet-ink-2">Cuota y espera</dt>
        <dd className="mt-1 text-lg text-duet-ink">—</dd>
      </div>
      <div className="col-span-2 xl:col-span-1">
        <dt className="text-xs text-duet-ink-2">Medición</dt>
        <dd className="mt-1 text-xs leading-5 text-duet-ink-2">
          {unused
            ? "Sin actividad registrada. Se medirá al usarlo en un servicio conectado."
            : "El servicio no entrega métricas. No se puede determinar su consumo ni su espera."}
        </dd>
      </div>
    </dl>
  );
}

export function ModelUsagePanel({
  report,
  now,
  stale,
}: {
  report: ModelUsageReport;
  now: number;
  stale: boolean;
}) {
  const [filter, setFilter] = useState<"all" | UsageStatus>("all");
  const catalog = architectureUsageCatalog(report);
  const shown = catalog.filter(
    (entry) => filter === "all" || entry.status === filter,
  );
  return (
    <section aria-label="Catálogo de modelos" className="mt-7">
      <TotalCost catalog={catalog} stale={stale} />
      <fieldset
        aria-label="Filtrar modelos por estado"
        className="flex min-w-0 flex-wrap gap-2"
      >
        {filters.map(({ id, label }) => (
          <Button
            key={id}
            variant={filter === id ? "secondary" : "ghost"}
            aria-pressed={filter === id}
            onClick={() => setFilter(id)}
          >
            {label}{" "}
            <span className="tabular-nums">
              {id === "all"
                ? catalog.length
                : catalog.filter((entry) => entry.status === id).length}
            </span>
          </Button>
        ))}
      </fieldset>
      <p className="mt-3 max-w-prose text-xs leading-5 text-duet-ink-2">
        Activo: tiene solicitudes desde el inicio del servicio. Sin uso: no
        registra solicitudes. Sin medición: falta telemetría de un servicio
        configurado. Solo se incluyen modelos asignados al orquestador, los
        especialistas y el evaluador.
      </p>
      {report.sources
        .filter(
          (source) =>
            !source.available &&
            catalog.some((entry) =>
              entry.measurements.some(
                (measurement) => measurement.sourceId === source.id,
              ),
            ),
        )
        .map((source) => (
          <p
            key={source.id}
            role="status"
            className="mt-3 text-sm text-duet-ink-2"
          >
            {source.label} no está disponible. Sus modelos conservan su lugar en
            la lista con medición desconocida.
          </p>
        ))}
      <p
        role="status"
        className="mt-6 border-b border-duet-hair pb-3 text-xs text-duet-ink-2"
      >
        {shown.length} de {catalog.length} modelos
      </p>
      {shown.length ? (
        shown.map((entry) => (
          <CatalogRow key={entry.id} entry={entry} now={now} stale={stale} />
        ))
      ) : (
        <p className="py-6 text-sm text-duet-ink-2">
          {catalog.length
            ? "No hay modelos en este estado."
            : "No se encontraron modelos de la arquitectura en el reporte de consumo."}
        </p>
      )}
    </section>
  );
}

function RequestBreakdown({
  breakdown,
}: {
  breakdown: ModelUsage["requestBreakdown"];
}) {
  if (!breakdown) {
    return (
      <p className="mt-3 text-xs text-duet-ink-2">
        Sin desglose de contexto disponible.
      </p>
    );
  }
  const fields = [
    ["Instrucciones", breakdown.instructions],
    ["Turno actual", breakdown.currentTurn],
    ["Historial", breakdown.history],
    ["Definiciones de herramientas", breakdown.toolSchemas],
    ["Resultados de herramientas", breakdown.toolResults],
    ["Otros", breakdown.other],
    ["Reserva para la respuesta", breakdown.outputReserve],
  ] as const;
  const input = fields
    .slice(0, -1)
    .reduce((total, [, tokens]) => total + tokens, 0);
  return (
    <section
      aria-label="Tokens por componente"
      className="mt-4 border-t border-duet-hair pt-3"
    >
      <h4 className="text-sm font-medium text-duet-ink">
        Tokens por componente
      </h4>
      <p className="mt-1 text-xs text-duet-ink-2">
        Última solicitud estimada · {date.format(breakdown.sampledAt)}
      </p>
      <dl className="mt-3 grid grid-cols-2 gap-3 tabular-nums">
        {fields.map(([label, tokens]) => (
          <div key={label}>
            <dt className="text-xs text-duet-ink-2">{label}</dt>
            <dd className="text-sm font-medium text-duet-ink">
              {number.format(tokens)}
            </dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-xs text-duet-ink-2">
        Entrada estimada: {number.format(input)} /{" "}
        {number.format(breakdown.inputLimit)} tokens
      </p>
      {Boolean(breakdown.contextTokensSaved) && (
        <p className="mt-1 text-xs text-duet-ink-2">
          {number.format(breakdown.contextTokensSaved ?? 0)} tokens de entrada ahorrados al preparar el contexto
        </p>
      )}
    </section>
  );
}

function ModelMeasurements({
  model,
  now,
  stale,
}: {
  model: ModelUsage;
  now: number;
  stale: boolean;
}) {
  const seconds = Math.max(0, Math.ceil((model.readyAt - now) / 1_000));
  const countdown = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  const waiting = seconds > 0 || model.queued > 0;
  return (
    <dl className="grid min-w-0 grid-cols-2 gap-x-6 gap-y-5 tabular-nums">
      <div>
        <dt className="text-xs text-duet-ink-2">Cuota local · últimos 60 s</dt>
        <dd className="mt-1 text-sm font-medium text-duet-ink">
          {number.format(model.reservedTokens)} /{" "}
          {number.format(model.tokensPerMinute)}
        </dd>
        <dd className="mt-2">
          <div
            role="progressbar"
            aria-label={`Tokens reservados de ${model.model}`}
            aria-valuemin={0}
            aria-valuemax={model.tokensPerMinute}
            aria-valuenow={Math.min(
              model.tokensPerMinute,
              model.reservedTokens,
            )}
            aria-valuetext={`${number.format(model.reservedTokens)} tokens reservados de ${number.format(model.tokensPerMinute)}`}
            className="h-1.5 overflow-hidden rounded-full bg-duet-tile"
          >
            <div
              className="h-full rounded-full bg-duet-accent"
              style={{
                width: `${Math.min(100, (model.reservedTokens / model.tokensPerMinute) * 100)}%`,
              }}
            />
          </div>
        </dd>
        <dd className="mt-2 text-xs leading-5 text-duet-ink-2">
          {number.format(
            Math.max(0, model.tokensPerMinute - model.reservedTokens),
          )}{" "}
          tokens disponibles
          <br />
          {model.requestsInMinute} / {model.requestsPerMinute} solicitudes
        </dd>
      </div>
      <div className="min-w-0">
        <div>
          <dt className="text-xs text-duet-ink-2">
            {waiting ? "Espera estimada" : "Disponibilidad"}
          </dt>
          <dd className="mt-1 flex items-center gap-2 text-sm font-medium text-duet-ink">
            <DuetIcon name={waiting ? "clock" : "checkCircle"} size={16} />
            {stale
              ? "Sin actualizar"
              : seconds
                ? countdown
                : model.queued
                  ? "Procesando cola"
                  : "Disponible"}
          </dd>
        </div>
        <dd className="mt-1 text-xs leading-5 text-duet-ink-2 xl:mt-2">
          {number.format(model.queued)} en espera
          <br />
          {model.cooldownUntil > now
            ? "Pausa del proveedor"
            : waiting
              ? "Admisión según cuota local"
              : `${number.format(model.requests)} ${model.requests === 1 ? "solicitud" : "solicitudes"} desde el inicio`}
        </dd>
      </div>
    </dl>
  );
}
