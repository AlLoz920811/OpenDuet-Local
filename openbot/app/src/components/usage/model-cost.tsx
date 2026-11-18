import {
  type CostEstimate,
  estimateCatalogCost,
  estimateUsageCost,
  type ModelPrice,
  modelPrice,
  PRICES_CHECKED_ON,
} from "@openbot/shared/model-pricing";
import {
  summarizeUsage,
  type UsageCatalogModel,
} from "@openbot/shared/model-usage";

const number = new Intl.NumberFormat("es-MX");
const usd = new Intl.NumberFormat("es-MX", {
  minimumFractionDigits: 4,
  maximumFractionDigits: 4,
});
const detailedUsd = new Intl.NumberFormat("es-MX", {
  minimumFractionDigits: 4,
  maximumFractionDigits: 8,
});
const rate = new Intl.NumberFormat("es-MX", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const date = new Intl.DateTimeFormat("es-MX", {
  dateStyle: "short",
  timeStyle: "short",
});

function dollars(value: number | null, detailed = false) {
  if (value === null) return "—";
  if (!detailed && value > 0 && value < 0.0001) return "< $0.0001 USD";
  return `$${(detailed ? detailedUsd : usd).format(value)} USD`;
}

function UsageAmounts({
  usage,
  estimate,
}: {
  usage: ReturnType<typeof summarizeUsage>;
  estimate: CostEstimate;
}) {
  return (
    <dl
      aria-label="Tokens y gasto acumulados"
      className="grid min-w-0 grid-cols-2 gap-4 tabular-nums sm:gap-6"
    >
      <div className="min-w-0">
        <dt className="text-xs text-duet-ink-2">Tokens consumidos</dt>
        <dd className="mt-1 break-words text-lg font-semibold text-duet-ink">
          {usage.tokens === null ? "—" : number.format(usage.tokens.total)}
        </dd>
        {usage.tokens !== null ? (
          <dd className="mt-1 text-xs leading-5 text-duet-ink-2">
            {number.format(usage.tokens.input)} entrada ·{" "}
            {number.format(usage.tokens.output)} salida
          </dd>
        ) : null}
      </div>
      <div className="min-w-0">
        <dt className="text-xs text-duet-ink-2">Gasto acumulado estimado</dt>
        <dd className="mt-1 break-words text-lg font-semibold text-duet-ink">
          {dollars(estimate.totalUsd)}
        </dd>
        {estimate.totalUsd !== null ? (
          <dd className="mt-1 text-xs leading-5 text-duet-ink-2">
            {dollars(estimate.inputUsd, true)} entrada ·{" "}
            {dollars(estimate.outputUsd, true)} salida
          </dd>
        ) : null}
      </div>
    </dl>
  );
}

function RecentUsage({ usage }: { usage: ReturnType<typeof summarizeUsage> }) {
  return (
    <dl className="mt-3 flex gap-1 text-xs text-duet-ink-2">
      <dt>Últimos 60 s:</dt>
      <dd>
        {usage.recent === null ? "—" : `${number.format(usage.recent)} tokens`}
      </dd>
    </dl>
  );
}

export function ModelConsumption({
  entry,
  stale,
}: {
  entry: UsageCatalogModel;
  stale: boolean;
}) {
  const price = modelPrice(entry.provider, entry.model);
  const usage = summarizeUsage(entry.measurements);
  const estimate = estimateUsageCost(entry.measurements, price);
  const single =
    entry.measurements.length === 1 ? entry.measurements[0]?.snapshot : null;
  return (
    <div className="min-w-0">
      <UsageAmounts usage={usage} estimate={estimate} />
      {usage.partial && usage.tokens !== null ? (
        <p className="mt-2 text-xs text-duet-ink-2">
          Total parcial: faltan mediciones de alguna fuente o respuesta.
        </p>
      ) : usage.tokens === null ? (
        <p className="mt-2 text-xs text-duet-ink-2">
          Sin datos suficientes de consumo.
        </p>
      ) : null}
      {!price ? (
        <p className="mt-2 text-xs text-duet-ink-2">Precio no configurado.</p>
      ) : null}
      <p className="mt-2 text-xs leading-5 text-duet-ink-2">
        {single
          ? `Acumulado desde ${date.format(single.since)}`
          : "Acumulado desde el último reinicio de cada servicio."}
        {stale ? " Sin actualizar." : ""}
      </p>
      <RecentUsage usage={usage} />
      {price ? (
        <details className="mt-3 text-xs leading-5 text-duet-ink-2">
          <summary className="w-fit cursor-pointer rounded py-2 font-medium text-duet-ink focus-visible:outline-2 focus-visible:outline-offset-2">
            Tarifas y cálculo
          </summary>
          <div className="mt-2 space-y-2">
            <p>
              Por 1 millón de tokens: ${rate.format(price.inputPerMillion)}{" "}
              entrada · ${rate.format(price.outputPerMillion)} salida (USD).
            </p>
            <p>
              {price.basis}.{" "}
              <a
                href={price.source}
                target="_blank"
                rel="noopener noreferrer"
                className="underline underline-offset-2 hover:text-duet-ink"
                aria-label={`Fuente de precios de ${entry.model}`}
              >
                Fuente oficial
              </a>
            </p>
            <p>
              Gasto = (tokens de entrada × tarifa de entrada + tokens de salida
              × tarifa de salida) / 1,000,000.
            </p>
            {price.note ? <p>{price.note}</p> : null}
          </div>
        </details>
      ) : null}
    </div>
  );
}

export function SourceConsumption({
  measurement,
  price,
}: {
  measurement: UsageCatalogModel["measurements"][number];
  price: ModelPrice | null;
}) {
  const usage = summarizeUsage([measurement]);
  return (
    <div className="mb-4">
      <UsageAmounts
        usage={usage}
        estimate={estimateUsageCost([measurement], price)}
      />
      {usage.partial ? (
        <p className="mt-2 text-xs text-duet-ink-2">
          Medición incompleta de este origen.
        </p>
      ) : null}
      <RecentUsage usage={usage} />
    </div>
  );
}

export function TotalCost({
  catalog,
  stale,
}: {
  catalog: UsageCatalogModel[];
  stale: boolean;
}) {
  const estimate = estimateCatalogCost(catalog);
  const usage = summarizeUsage(catalog.flatMap((entry) => entry.measurements));
  return (
    <section
      aria-label="Consumo total"
      className="mb-6 rounded-xl border border-duet-hair bg-duet-tile p-4 sm:p-5"
    >
      <h2 className="mb-4 text-sm font-medium text-duet-ink">
        Consumo hasta el momento
      </h2>
      <UsageAmounts usage={usage} estimate={estimate} />
      <p className="mt-3 text-xs leading-5 text-duet-ink-2">
        {estimate.totalUsd === null
          ? "Sin datos suficientes para estimar el gasto."
          : estimate.partial
            ? "Total parcial: faltan datos de consumo o precios."
            : "Tokens y gasto de todos los modelos con medición disponible."}{" "}
        {estimate.estimatedModels} de {estimate.totalModels} modelos con
        estimación de gasto.
        {stale ? " Sin actualizar." : ""}
      </p>
      <p className="mt-2 max-w-prose text-xs leading-5 text-duet-ink-2">
        Desde el último reinicio de cada servicio hasta la última actualización.
        Incluye todos los modelos del panel, aunque filtres la lista. No incluye
        el historial anterior a los reinicios.
      </p>
      <p className="mt-2 max-w-prose text-xs leading-5 text-duet-ink-2">
        Gasto estimado a partir de los tokens reportados, a tarifa de lista; no
        es una factura. No ajusta caché, contexto largo, créditos, impuestos ni
        herramientas. Última revisión de precios de referencia el{" "}
        {PRICES_CHECKED_ON}.
      </p>
    </section>
  );
}
