import { useState, type FormEvent } from "react";
import { z } from "zod";
import type { WorkflowActivity, WorkStatus } from "@openbot/shared/multiagent-observability";
import type { ScheduleField, ScoutOpportunity, WorkflowWidget } from "@openbot/shared/workflow-widgets";
import type { CreativeMedia } from "@openbot/shared/creative-media";
import { Badge, GalleryFrame } from "@/components/gallery/frame";
import { ChecklistCard, MetricsCard, NoticeCard } from "@/components/gallery/cards";
import { LineChartCard, ProgressChartCard } from "@/components/gallery/charts";
import { DataTable } from "@/components/gallery/table";
import { FormCard } from "@/components/gallery/form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useConversation } from "@/lib/copilot/conversation";
import { roleName } from "@/lib/plugins/agent-names";
import { Movie } from "./creative-media-card";
import { RouteMap, type RouteMapReceipt } from "./route-map";

const numeric = new Intl.NumberFormat("es-MX", { maximumFractionDigits: 1 });
const dateTime = new Intl.DateTimeFormat("es-MX", { dateStyle: "medium", timeStyle: "short" });
const date = (value: string) => dateTime.format(new Date(value));
const states: Record<WorkStatus, string> = {
  pending: "Pendiente", running: "En curso", reviewing: "En evaluación", completed: "Completado",
  waiting: "En espera", failed: "Falló", cancelled: "Cancelado",
};
const disclosure = "cursor-pointer rounded text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-4";

function RouteCard({ widget, receipt }: { widget: Extract<WorkflowWidget, { kind: "route" }>; receipt?: RouteMapReceipt }) {
  const conversation = useConversation();
  const [departure, setDeparture] = useState("");
  const [invalid, setInvalid] = useState(false);
  const [mapOpen, setMapOpen] = useState(false);
  const { data, input } = widget;
  const main = data.routes[0]!;
  const title = input ? input.origin + " → " + input.destination : undefined;
  function recalculate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!input || !conversation) return;
    const when = departure ? new Date(departure).getTime() : undefined;
    if (when !== undefined && (!Number.isFinite(when) || when <= Date.now())) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    conversation.ask(
      "Calcula de nuevo la ruta con tráfico para estos datos: " + JSON.stringify({
        origin: input.origin, destination: input.destination,
        ...(when !== undefined ? { departureTime: new Date(when).toISOString() } : {}),
        ...(input.alternatives !== undefined ? { alternatives: input.alternatives } : {}),
      }) + (when === undefined ? ". Salida ahora." : ". Conserva la hora de salida indicada."),
    );
  }
  return (
    <section aria-label="Estimación de ruta con tráfico" data-workflow-widget="route">
      <MetricsCard title="Ruta con tráfico" caption={title} metrics={[
        { label: "Duración estimada", value: numeric.format(main.durationSeconds / 60) + " min" },
        { label: "Distancia", value: numeric.format(main.distanceMeters / 1000) + " km" },
        { label: "Proveedor", value: data.source === "Google Maps / Google Routes API" ? "Google Routes" : data.source },
      ]} />
      <div className="space-y-2 px-1 text-sm text-muted-foreground">
        <p>Consulta {date(data.queriedAt)} · Salida {date(data.departureTime)}</p>
        {receipt && <div className="space-y-2">
          <Button variant="outline" size="sm" aria-expanded={mapOpen} onClick={() => setMapOpen(open => !open)}>
            {mapOpen ? "Cerrar mapa" : "Ver mapa interactivo"}
          </Button>
          {mapOpen && <RouteMap receipt={receipt} provider={data.source === "Google Maps / Google Routes API" ? "Google Maps" : data.source} />}
        </div>}
        <details>
          <summary className={disclosure}>Detalles del tráfico{data.providerAttempts?.length ? " y respaldo" : ""}</summary>
          <div className="mt-2 space-y-2">
            <DataTable title="Trayectos devueltos" columns={["Trayecto", "Minutos", "Kilómetros", "Fuente"]} rows={data.routes.map((route, index) => ({
              cells: [index === 0 ? "Principal" : "Alternativa " + index,
                Number((route.durationSeconds / 60).toFixed(1)), Number((route.distanceMeters / 1000).toFixed(2)), data.source],
            }))} />
            {main.staticDurationSeconds !== undefined && <p>Duración de referencia {numeric.format(main.staticDurationSeconds / 60)} min</p>}
            {data.providerAttempts?.map((attempt, index) => <p className="break-words" key={index}>{attempt.provider} · {attempt.status}</p>)}
          </div>
        </details>
        {input && conversation && <details>
          <summary className={disclosure}>Recalcular ruta</summary>
          <form onSubmit={recalculate} className="mt-2 flex flex-wrap items-end gap-2">
            <label className="grid min-w-0 gap-1">
              Salida en tu zona horaria
              <Input type="datetime-local" value={departure} onChange={e => { setDeparture(e.target.value); setInvalid(false); }} aria-invalid={invalid || undefined} />
            </label>
            <Button size="sm" type="submit">{departure ? "Consultar salida" : "Consultar para salir ahora"}</Button>
            {invalid && <p role="alert" className="w-full">Elige una hora futura o deja el campo vacío para salir ahora.</p>}
          </form>
        </details>}
      </div>
    </section>
  );
}

const actionLabels = { create: "Crear", update: "Actualizar", delete: "Eliminar", read: "Leer", "no-op": "Sin cambio" };
const cloudLabels = { azure: "Azure", gcp: "Google Cloud", aws: "AWS" };

export function ReceiptWidget({ widget, receipt }: { widget: WorkflowWidget; receipt?: RouteMapReceipt }) {
  switch (widget.kind) {
    case "route":
      return <RouteCard widget={widget} receipt={receipt} />;
    case "plan": {
      const plan = widget.data;
      const counts = ["create", "update", "delete"].map(action =>
        plan.changes.filter(change => change.actions.some(item => item === action)).length);
      const cloud = cloudLabels[plan.cloud];
      return <section aria-label="Vista previa del plan" data-workflow-widget="plan">
        <MetricsCard title={"Plan de Terraform · " + cloud} caption={plan.name} metrics={[
          { label: "Altas", value: String(counts[0]) }, { label: "Cambios", value: String(counts[1]) }, { label: "Bajas", value: String(counts[2]) },
        ]} />
        <div className="space-y-2 px-1 text-sm text-muted-foreground">
          <p className="break-words">{cloud} · {plan.account}{plan.region && " · " + plan.region}</p>
          <p>Vigencia del plan {date(plan.expiresAt)} · {plan.previewOnly ? "Ensayo local" : "La ejecución requiere la aprobación del plan"}</p>
          {plan.costEstimate && <p>Costo estimado {numeric.format(plan.costEstimate.amount)} {plan.costEstimate.currency}</p>}
          <details>
            <summary className={disclosure}>Cambios e identidad del plan</summary>
            <DataTable title="Cambios del plan guardado" columns={["Recurso", "Acción"]} rows={plan.changes.map(change => ({
              cells: [change.address, change.actions.map(action => actionLabels[action]).join(" y ")],
            }))} />
            <p className="break-all">Plan <code>{plan.planId}</code></p>
            <p className="break-all">SHA-256 <code>{plan.sha256}</code></p>
          </details>
        </div>
      </section>;
    }
    case "costs": {
      const costs = widget.data;
      return <section aria-label="Costos de Azure" data-workflow-widget="costs">
        <MetricsCard title="Gasto registrado en Azure" caption={costs.period.from + " → " + costs.period.to} metrics={Object.entries(costs.totalsByCurrency).slice(0, 6).map(([currency, value]) => ({
          label: currency, value: value.toLocaleString("es-MX", { maximumFractionDigits: 4 }) + " " + currency,
        }))} />
        <DataTable title="Desglose de costos" caption={costs.groups.length > 100 ? "Primeras 100 filas del recibo" : undefined} columns={["Grupo", "Importe", "Moneda"]} rows={costs.groups.slice(0, 100).map(group => ({
          cells: [group.group, group.amount, group.currency],
        }))} />
        <NoticeCard title="Datos de facturación" body="Cost Management puede registrar cargos con retraso. Las cifras corresponden al periodo consultado." />
      </section>;
    }
    case "inventory": {
      const inventory = widget.data;
      const caption = inventory.namesComplete ? inventory.totalRecords + " recursos" : "Primeros 100 de " + inventory.totalRecords + " recursos";
      return <DataTable title="Recursos de Azure" caption={caption} columns={["Nombre", "Tipo", "Grupo", "Región"]} rows={inventory.listedResources.map(resource => ({
        cells: [resource.name, resource.type, resource.resourceGroup, resource.location],
      }))} />;
    }
  }
}

export function CostHistory({ widgets }: { widgets: WorkflowWidget[] }) {
  const grouped = new Map<string, Map<string, { to: string; value: number }>>();
  for (const widget of widgets) {
    if (widget.kind !== "costs" || !widget.data.account) continue;
    const { account, period, totalsByCurrency } = widget.data;
    for (const [currency, value] of Object.entries(totalsByCurrency)) {
      const key = account.name + " · " + account.id + " · " + currency;
      const periods = grouped.get(key) ?? new Map();
      periods.set(period.from + " → " + period.to, { to: period.to, value });
      grouped.set(key, periods);
    }
  }
  return [...grouped].map(([name, periods]) => {
    if (periods.size < 2) return null;
    const points = [...periods].sort(([, a], [, b]) => a.to.localeCompare(b.to));
    return <LineChartCard key={name} title="Gasto por periodo consultado" labels={points.map(([label]) => label)}
      series={[{ name, values: points.map(([, period]) => period.value) }]} />;
  });
}

export function WorkflowTracker({ activity }: { activity: WorkflowActivity }) {
  const conversation = useConversation();
  const tasks = activity.tasks;
  if (!tasks.length) return null;
  const completed = tasks.filter(task => task.status === "completed").length;
  const tests = tasks.flatMap(task => task.tests ?? []);
  return <section aria-label="Seguimiento del flujo" data-workflow-widget="workflow">
    <ProgressChartCard title="Seguimiento del flujo" caption={states[activity.status]}
      points={[{ label: "Pasos completados", value: completed, target: tasks.length }]} />
    <details className="px-1">
      <summary className={disclosure}>Pasos y evidencia</summary>
      <ol className="divide-y divide-border">
        {tasks.map(task => <li key={task.id} className="space-y-1 py-3 text-sm">
          <div className="flex flex-wrap items-center gap-2">
            <strong>{roleName(task.role)}</strong>
            <Badge tone={task.status === "failed" ? "negative" : task.status === "completed" ? "positive" : "neutral"}>{states[task.status]}</Badge>
            {task.evaluation && <Badge tone={task.evaluation === "accepted" ? "positive" : "negative"}>
              {task.evaluation === "accepted" ? "Evaluación aceptada" : "Evaluación rechazada"}
            </Badge>}
          </div>
          <p className="break-words text-muted-foreground">{task.objective}</p>
          {task.resultSummary && <p className="break-words">{task.resultSummary}</p>}
          <p className="text-xs text-muted-foreground">{task.evidenceCount !== undefined && task.evidenceCount + " referencias registradas · "}{task.calls.length} llamadas</p>
        </li>)}
      </ol>
    </details>
    {tests.length > 0 && <ChecklistCard title="Ejecuciones de Testing" items={tests.map((test, index) => ({
      text: "Ejecución " + (index + 1),
      done: test.exitCode === 0 && !test.timedOut,
      note: test.timedOut ? "Tiempo agotado" : test.exitCode === undefined ? "Sin recibo de salida" : "Código de salida " + test.exitCode,
    }))} />}
    {activity.canResume && conversation && <Button className="mt-2" size="sm" variant="outline"
      onClick={() => conversation.ask("Reanuda el flujo " + activity.id + " desde su último paso guardado.")}>Reanudar flujo</Button>}
  </section>;
}

const scheduleLabels: Record<ScheduleField, { label: string; help: string }> = {
  date: { label: "Fecha", help: "Usa AAAA-MM-DD." },
  time: { label: "Hora", help: "Usa HH:MM en formato de 24 horas." },
  timezone: { label: "Zona horaria", help: "Por ejemplo, America/Mexico_City." },
};

export function ScheduleDetails({ id, fields }: { id: string; fields: ScheduleField[] }) {
  const conversation = useConversation();
  if (!conversation || !fields.length) return null;
  const needed = [...new Set(fields)];
  return <FormCard args={{
    title: "Datos para programar la tarea",
    fields: needed.map(field => ({ id: field, ...scheduleLabels[field], type: "text", required: true })),
    submitLabel: "Enviar datos",
  }} respond={async (answer: { status: string; values?: Record<string, string> }) => {
    if (answer.status !== "submitted" || !answer.values) return;
    const values = answer.values;
    if (values.date && !z.iso.date().safeParse(values.date).success) throw new Error("Fecha inválida");
    if (values.time && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(values.time)) throw new Error("Hora inválida");
    if (values.timezone) new Intl.DateTimeFormat("es-MX", { timeZone: values.timezone });
    conversation.ask("Estos son los datos pendientes de la tarea programada del flujo " + id + ". Usa el encargo original y conserva los demás datos: " + JSON.stringify(values));
  }} />;
}

function useSavedReview<T>(key: string, initial: T) {
  const [state, setState] = useState<T>(() => {
    try {
      const stored = localStorage.getItem(key);
      return stored ? JSON.parse(stored) as T : initial;
    } catch {
      return initial;
    }
  });
  return [state, (next: T) => {
    setState(next);
    try { localStorage.setItem(key, JSON.stringify(next)); } catch {}
  }] as const;
}

export function CreativeComparison({ id, media }: { id: string; media: CreativeMedia[] }) {
  const assets = [...new Map(media.flatMap(group => group.assets.flatMap(asset =>
    asset.url && !asset.failed ? [[asset.url, { url: asset.url, kind: group.kind }] as const] : [],
  ))).values()];
  return assets.length >= 2 && <Comparison key={id} id={id} assets={assets} />;
}

function Comparison({ id, assets }: { id: string; assets: { url: string; kind: CreativeMedia["kind"] }[] }) {
  const [first, setFirst] = useState(0);
  const [second, setSecond] = useState(1);
  const [review, setReview] = useSavedReview("openduet:creative-review:" + id, { selected: -1, note: "" });
  const [note, setNote] = useState(review.note);
  const options = assets.map((asset, index) => <option key={asset.url} value={index}>Versión {index + 1} · {asset.kind === "video" ? "video" : "imagen"}</option>);
  return <section aria-label="Comparación creativa" data-workflow-widget="creative">
    <GalleryFrame title="Comparar versiones" caption="Selección y notas guardadas en este navegador.">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        {[{ index: first, select: setFirst }, { index: second, select: setSecond }].map(({ index, select }, panel) => {
          const asset = assets[index];
          return <div className="min-w-0 space-y-2" key={panel}>
            <select aria-label={panel ? "Segunda versión" : "Primera versión"} className="w-full rounded-md border border-border bg-background p-2 text-sm"
              value={index} onChange={e => select(Number(e.target.value))}>{options}</select>
            {asset && (asset.kind === "video" ? <Movie url={asset.url} linkText={"Ver video " + (index + 1)} /> :
              <img src={asset.url} alt={"Vista previa de la versión " + (index + 1)} className="aspect-video w-full rounded-md bg-muted object-contain" loading="lazy" referrerPolicy="no-referrer" />)}
            <Button size="sm" variant={review.selected === index ? "secondary" : "outline"} aria-pressed={review.selected === index}
              onClick={() => setReview({ selected: index, note: review.note })}>Elegir versión {index + 1}</Button>
          </div>;
        })}
      </div>
      <form className="mt-4 space-y-2" onSubmit={event => { event.preventDefault(); setReview({ ...review, note }); }}>
        <label className="grid gap-1 text-sm">Notas de revisión
          <Textarea rows={2} maxLength={1000} value={note} onChange={event => setNote(event.target.value)} />
        </label>
        <Button size="sm" type="submit" variant="outline" disabled={note === review.note}>Guardar nota</Button>
        <p aria-live="polite" className="text-xs text-muted-foreground">
          {review.selected >= 0 ? "Versión " + (review.selected + 1) + " elegida. " : ""}{review.note && note === review.note ? "Nota guardada." : ""}
        </p>
      </form>
    </GalleryFrame>
  </section>;
}

function deadlinePassed(deadline: string | null) {
  if (!deadline) return false;
  if (deadline.length > 10) return Date.parse(deadline) <= Date.now();
  const today = new Date();
  const localDate = [today.getFullYear(), today.getMonth() + 1, today.getDate()].map(part => String(part).padStart(2, "0")).join("-");
  return deadline < localDate;
}

export function ScoutQueue({ id, entries }: { id: string; entries: ScoutOpportunity[] }) {
  const [saved, setSaved] = useSavedReview<string[]>("openduet:scout-review:" + id, []);
  const [filter, setFilter] = useState("");
  const [onlySaved, setOnlySaved] = useState(false);
  const search = filter.trim().toLocaleLowerCase("es");
  const visible = entries.filter(entry => !deadlinePassed(entry.deadline) && (!onlySaved || saved.includes(entry.url)) &&
    (entry.title + " " + entry.buyer).toLocaleLowerCase("es").includes(search))
    .sort((a, b) => (a.deadline ?? "9999").localeCompare(b.deadline ?? "9999"));
  return <section aria-label="Oportunidades verificadas" data-workflow-widget="scout">
    <GalleryFrame title="Oportunidades de Scout" caption="Avisos públicos verificados. La selección se guarda en este navegador.">
      <div className="flex flex-wrap items-center gap-2">
        <Input aria-label="Filtrar oportunidades" placeholder="Comprador o servicio" className="min-w-0 flex-1" value={filter} onChange={event => setFilter(event.target.value)} />
        <Button size="sm" variant="outline" aria-pressed={onlySaved} onClick={() => setOnlySaved(!onlySaved)}>Solo marcadas</Button>
      </div>
      {visible.length === 0 && <p role="status" className="mt-3 text-sm text-muted-foreground">{filter || onlySaved ? "Sin coincidencias." : "Sin oportunidades vigentes verificadas."}</p>}
      <ul className="divide-y divide-border">
        {visible.map(entry => <li key={entry.url} className="flex flex-wrap items-start justify-between gap-2 py-3 text-sm">
          <div className="min-w-0 break-words">
            <a href={entry.url} target="_blank" rel="noreferrer" className="font-medium underline underline-offset-4">{entry.title}</a>
            <p className="text-muted-foreground">{entry.buyer} · {entry.deadline ?? "Plazo sin publicar"}</p>
          </div>
          <Button size="sm" variant="outline" aria-pressed={saved.includes(entry.url)} onClick={() =>
            setSaved(saved.includes(entry.url) ? saved.filter(url => url !== entry.url) : [...saved, entry.url])
          }>{saved.includes(entry.url) ? "Marcada" : "Marcar para revisar"}</Button>
        </li>)}
      </ul>
    </GalleryFrame>
  </section>;
}
