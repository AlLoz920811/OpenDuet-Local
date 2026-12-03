import type { WorkflowActivity } from "@openbot/shared/multiagent-observability";
import { roleName } from "./agent-names";

export const managementSkillSlug = "gestionar-tareas-del-chat";

export type DeleteTarget = { all: true } | { referenced:"one"|"many" } | {queued:true} | { numbers: number[] } | { number: number } | { position: number } | { title: string } | { selected: true };
export type ManagementIntent = { action: "status"; target: Target } | { action: "delete"; target: DeleteTarget } | { action: "help" };
export function managementIntent(text: string): ManagementIntent | null {
  if (text.length > 4000) return null;
  const explicit = /^\/gestionar-tareas-del-chat(?:\s|$)/i.test(text.trim());
  const request = explicit ? text.trim().replace(/^\/gestionar-tareas-del-chat\s*/i, "") : text;
  const progress = progressQuestion(request);
  if (progress !== null) return { action: "status", target: progress };
  const query = normalize(request).replace(/^[¿¡]+|[?!.]+$/g, "").replace(/^orquestador[, :]*/, "")
    .replace(/^por favor,?\s+|,?\s+por favor$/g, "");
  const reference = /^(?:elimina|borra|quita|cancela)(?:(las?|los?)| (estas?|esas?|estos?|esos?)(?: tareas?| trabajos?)?)$/.exec(query);
  if (reference) return {action:"delete",target:{referenced:(reference[1] ?? reference[2])!.endsWith("s") ? "many" : "one"}};
  const removal = query.match(/^(?:(?:puedes|podrias|quiero(?: que)?|necesito(?: que)?) )?(?:elimin(?:a|ar|es)|borr(?:a|ar|es)|quit(?:a|ar|es)|cancel(?:a|ar|es)) (.+)$/);
  if (removal) {
    const target = removal[1]!;
    if (/^(?:todas (?:las |mis )?tareas|todos (?:los |mis )?trabajos)(?: (?:del chat|del tablero|pendientes))?$/.test(target))
      return {action:"delete",target:{all:true}};
    const list = target.replace(/^(?:(?:las?|los?|el|mis) )?[#@]?(?:tareas?|trabajos?)\s*(?:numeros?\s*)?/, "");
    if (/^#?\d{1,5}(?:\s*(?:,\s*(?:y\s+)?|y (?:luego |despues )?|e )\s*(?:(?:la|el) )?(?:tarea |trabajo )?#?\d{1,5})+$/.test(list))
      return {action:"delete",target:{numbers:[...new Set(Array.from(list.matchAll(/\d+/g), m=>Number(m[0])))]}};
    const numbered = target.match(/^(?:(?:la|el) )?[#@]?(?:tarea|trabajo)\s*(?:numero\s*)?#?(\d+)(?: de la cola)?$/);
    if (numbered) return { action: "delete", target: { number: Number(numbered[1]) } };
    if (/^#?\d{1,5}$/.test(list)) return {action:"delete",target:{number:Number(list.replace("#",""))}};
    const position = target.match(/^(?:(?:la|el) )?(?:(?:tarea|trabajo) )?(?:en (?:la )?posicion |posicion )(\d+) (?:de la|en la|en) cola$/);
    if (position || /^(?:la primera|el primer trabajo|la primera tarea) (?:de la|en) cola$/.test(target))
      return { action: "delete", target: { position: position ? Number(position[1]) : 1 } };
    if (/^(?:esta tarea|este trabajo|la tarea seleccionada)$/.test(target)) return { action: "delete", target: { selected: true } };
    if (/^(?:las|los) (?:que (?:estan|siguen) )?en cola$/.test(target) || /^(?:todas las tareas|todos los trabajos|las tareas|los trabajos) en cola$/.test(target))
      return {action:"delete",target:{queued:true}};
    const named = target.match(/^(?:la tarea|el trabajo) (?:de |llamad[oa] )?(.+)$/);
    if (named && !/\b(?:y|luego|despues|tambien)\b/.test(named[1]!)) return { action: "delete", target: { title: named[1]!.replace(/^[«"]|[»"]$/g,"") } };
  }
  return explicit ? {action:"help"} : null;
}

export type DeletionItem = {id: string; number: number; title: string};
export function deletionCandidates<T extends ProgressJob>(target: DeleteTarget, jobs: T[], selected: string | null, references: string[] = []): T[] {
  const live = jobs.filter(j => isOpenJob(j) && j.intent !== "delete");
  if ("referenced" in target) {
    const ids = target.referenced === "one" && selected ? [selected] : references;
    if (!ids.length && target.referenced === "one" && live.length === 1) return live;
    if (target.referenced === "one" && ids.length !== 1) return [];
    const byId = new Map(live.map(j=>[j.id,j]));
    const matches = ids.map(id=>byId.get(id));
    return matches.every((j): j is T => !!j) ? matches : [];
  }
  if ("queued" in target) return live.filter(j => j.phase === "queued").sort((a,b)=>a.number-b.number);
  if ("all" in target) return live.sort((a,b) => a.number - b.number);
  if ("numbers" in target || "number" in target) {
    const byNumber = new Map(live.map(j => [j.number,j]));
    const result = ("numbers" in target ? target.numbers : [target.number]).map(n => byNumber.get(n));
    return result.every((j): j is T => !!j) ? result : [];
  }
  const matches = live.filter(j => "position" in target ? j.phase === "queued" && j.queuePosition === target.position :
    "selected" in target ? j.id === selected : normalize(j.title).includes(target.title) || normalize(j.prompt ?? "").includes(target.title));
  return matches.length === 1 ? matches : [];
}
export function deletionCandidate<T extends ProgressJob>(target: DeleteTarget, jobs:T[], selected:string|null) {
  const matches = deletionCandidates(target,jobs,selected);
  return matches.length === 1 ? matches[0] : undefined;
}
const enumeration = new Intl.ListFormat("es", {type:"conjunction"});
export function deletionQuestion(items: DeletionItem[], all = false, history = false) {
  const first = items[0]!;
  if (items.length === 1) return history
    ? "¿Quieres quitar «" + first.title + "» del historial y conservar sus archivos?"
    : "¿Quieres eliminar la tarea " + first.number + ", «" + first.title + "», y conservar sus archivos?";
  const sequence = items.map(j => String(j.number));
  const order = items.every((j,i) => !i || items[i-1]!.number > j.number) ? "de mayor a menor" : "en ese orden";
  return "¿Quieres eliminar " + (all ? "todas las tareas del tablero (" + enumeration.format(sequence) + ")" :
    "las tareas " + enumeration.format(sequence) + ", " + order) + "? Conservaré sus archivos.\n\n" +
    items.map(j => "Tarea " + j.number + " · " + j.title).join("\n");
}

export type ProgressJob = {
  id: string;
  thread: string;
  cohort: string;
  prompt?: string;
  number: number;
  title: string;
  intent: string;
  phase: string;
  queuePosition?: number | null;
  activity: { kind: string; resource: string } | null;
};

export const isOpenJob = (job: ProgressJob) =>
  !["completed", "failed", "deleted"].includes(job.phase);

export function jobStatus(job: ProgressJob, peers: ProgressJob[] = []) {
  if (job.intent === "delete") return "Está terminando el paso actual para poder eliminarse";
  if (job.phase === "queued") {
    if (job.intent === "pause") return "Está en pausa en la cola";
    return job.queuePosition === 1 ? "Es la siguiente en la cola" :
      job.queuePosition ? "Ocupa el puesto " + job.queuePosition + " en la cola" : "Está esperando su turno en la cola";
  }
  if (job.intent === "pause") return job.phase === "paused" ? "Está en pausa" : "Se detendrá al terminar el paso actual";
  if (job.phase === "input") return "Necesita tu respuesta para continuar";
  if (job.phase === "paused") return "Está reanudándose";
  if (job.phase === "failed") return "No pudo terminar";
  if (job.phase === "completed") return "Ya terminó";
  if (job.activity?.kind === "waiting") {
    const holder = peers.find(other => other.id !== job.id && other.activity?.kind === "acquired" &&
      other.activity.resource === job.activity?.resource);
    const resource = job.activity.resource.startsWith("model:") ? "el modelo" :
      /desktop|computer/.test(job.activity.resource) ? "el escritorio" : /render/.test(job.activity.resource) ? "el renderizador" : "el recurso compartido";
    return holder ? "Está esperando a que la tarea " + holder.number + " libere " + resource :
      "Está esperando a que se libere " + resource;
  }
  return job.phase === "ready" ? "Está por empezar" : "Está en curso";
}

const normalize = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .trim()
    .replace(/\s+/g, " ");
type Target = "all" | "current" | "latest" | "running" | "queued" | number[] | { title: string };

export function progressQuestion(text: string): Target | null {
  if (text.length > 320) return null;
  let query = normalize(text)
    .replace(/[¿¡]/g, "")
    .replace(/[?!.]+$/, "")
    .trim()
    .replace(/^orquestador\s*[:,]?\s+/, "")
    .replace(/^por favor,?\s+/, "")
    .replace(/,?\s+por favor$/, "");
  const prefix = query.match(/^[#@]?tarea\s+(\d+)\s*[:·,-]\s*(.+)$/);
  if (prefix) query = prefix[2]!;
  query = query
    .replace(
      /^(?:me puedes |puedes |podrias |quiero saber |quisiera saber )/,
      "",
    )
    .replace(
      /^(?:dime|decirme|dame|darme|muestrame|mostrarme|muestra|consulta|consultar|revisa|revisar|indica|indicame|informame|solicito|me das)\s+/,
      "",
    );
  if (/^(?:(?:que hay|que queda|cuantas tareas hay|cuantos trabajos hay) en (?:la )?cola|(?:el )?estado de la cola|(?:la |mi )?cola(?: de (?:tareas|trabajos))?)$/.test(query)) return "queued";
  const groups = query.replace(/^(?:(?:que|cuales)(?: son)?(?: las| los)? |lista |listar |ver |hay )?/, "")
    .replace(/^(?:mis |las |los )?(?:tareas|trabajos)\s+/, "").replace(/^(?:estan|hay|siguen)\s+/, "");
  if (groups !== query) {
    const modes = groups.split(/\s+y\s+(?:cuales\s+)?(?:estan\s+)?/);
    const filters = modes.map(m => /^(?:en (?:la )?(?:cola|espera)|encolad[ao]s)$/.test(m) ? "queued" :
      /^(?:en (?:curso|ejecucion|progreso)|ejecutandose)$/.test(m) ? "running" : null);
    if (filters.every(Boolean)) return filters.length > 1 ? "all" : filters[0]!;
  }
  if (
    /^(?:que tareas (?:siguen|estan)|hay (?:tareas|trabajos)) pendientes$/.test(
      query,
    )
  )
    return prefix ? null : "all";

  // Match a complete status request. An extra instruction belongs to the normal composer.
  const request = query
    .replace(/^(?:cual es |cuales son |cual seria )/, "")
    .replace(/^(?:el |un |los )/, "")
    .replace(/^(?:resumen|reporte) (?:del |de )/, "");
  const head =
    request.match(
      /^(?:\/estado|estado|estatus|status|avances?|progresos?)(?: actual)?(?:\s+|$)/,
    ) ??
    request.match(
      /^(?:como (?:van?|avanzan?|marchan?|estan?)|en que van?|(?:ya )?termin(?:o|aron))(?:\s+|$)/,
    ) ??
    request.match(
      /^(?:que (?:avance|progreso) (?:llevan?|tienen?)|que (?:esta|estan) haciendo|en que (?:paso|estado) (?:estan?|van?))(?:\s+|$)/,
    );
  if (!head) return null;
  const subject = request
    .slice(head[0].length)
    .replace(/^(?:de |del |sobre |en )/, "")
    .replace(/^(?:la |el |las |los |mis? |tus? )/, "");
  if (
    !subject ||
    /^(?:esta tarea|este trabajo|tarea|trabajo|tarea actual|trabajo actual)$/.test(
      subject,
    )
  ) {
    return prefix ? [Number(prefix[1])] : "current";
  }
  if (prefix) return null;
  if (
    /^(?:(?:todas? |todos? |ambas? |ambos? |dos |tres |[23] )(?:las |los |mis |tus )?)?(?:tareas|trabajos|agentes)(?: (?:activos|activas|en curso|en ejecucion|pendientes))?$/.test(
      subject,
    ) ||
    /^(?:todas|todos|ambas|ambos|dos|tres|[23])$/.test(subject)
  )
    return "all";
  if (/^(?:ultima tarea|ultimo trabajo|ultima|ultimo)$/.test(subject))
    return "latest";
  const numbers = subject.replace(
    /^[#@]?(?:tareas?|trabajos?)\s*(?:numero\s+)?/,
    "",
  );
  if (
    /^#?\d{1,5}(?:\s*(?:,|y|e)\s*(?:(?:la |el )?(?:tarea |trabajo )?)?#?\d{1,5})*$/.test(
      numbers,
    )
  )
    return [
      ...new Set(Array.from(numbers.matchAll(/\d+/g), (n) => Number(n[0]))),
    ];
  const named = subject.match(
    /^(?:tarea|trabajo)\s+(?:de |del |sobre |llamad[oa] )(.+)$/,
  );
  if (
    named &&
    /^[\p{L}\d -]+$/u.test(named[1]!) &&
    !/\b(?:y|luego|despues|tambien|para que)\b/.test(named[1]!)
  )
    return { title: named[1]!.replace(/^(?:la |el )/, "") };
  return null;
}

export function progressSelection(target: Target, jobs: ProgressJob[], selection: string | null) {
  const live = jobs.filter(j => isOpenJob(j) && j.intent !== "delete").sort((a,b) => a.number - b.number);
  const current = jobs.find((j) => j.id === selection);
  const recent = jobs.at(-1);
  let found: ProgressJob[];
  const notices: string[] = [];
  if (Array.isArray(target)) {
    const cohort = live.at(-1)?.cohort ?? current?.cohort ?? recent?.cohort;
    found = [];
    for (const number of target) {
      const match = live.find(j => j.number === number) ?? jobs.findLast(
        (j) => j.cohort === cohort && j.number === number,
      );
      if (match) found.push(match);
      else
        notices.push(
          "No encuentro la tarea " + number + " en el grupo actual.",
        );
    }
  } else if (typeof target === "object") {
    const matches = jobs.filter((j) =>
      normalize(j.title).includes(target.title),
    );
    found = matches.filter(isOpenJob);
    if (!found.length) found = matches.slice(-1);
    if (!found.length) notices.push("No encuentro un trabajo con ese nombre.");
  } else if (target === "queued" || target === "running") {
    found = live.filter(j => (j.phase === "queued") === (target === "queued"));
    if (!found.length) notices.push(target === "queued" ? "Ahora no hay tareas en cola." : "Ahora no hay trabajos en curso.");
  } else if (target === "latest") {
    found = recent ? [recent] : [];
  } else {
    found = target === "current" && current ? [current] : live;
  }
  return {found,live,notices};
}

export function progressAnswer(
  target: Target,
  jobs: ProgressJob[],
  selection: string | null,
  activities: (thread: string) => WorkflowActivity[] = () => [],
) {
  const {found,live,notices}=progressSelection(target,jobs,selection);
  const lines = found.map((job) => {
    const status = jobStatus(job, live);
    const line = "La tarea " + job.number + ", «" + job.title + "», " +
      status.charAt(0).toLocaleLowerCase("es") + status.slice(1) + ".";
    if (!isOpenJob(job)) return line;
    const steps = activities(job.thread).flatMap((flow) => flow.tasks);
    const details = new Set(
      steps.flatMap((step) => {
        if (step.status === "running")
          return [roleName(step.role) + " está trabajando."];
        if (step.status === "reviewing")
          return [
            "El evaluador está revisando el trabajo de " +
              roleName(step.role) +
              ".",
          ];
        if (step.status === "waiting")
          return [roleName(step.role) + " está en espera."];
        return [];
      }),
    );
    return [line, ...details].join(" ");
  });
  if (target === "all" && live.some(j => j.phase === "queued")) {
    const groupLines = (waiting: boolean) => lines.filter((_,i) => (found[i]!.phase === "queued") === waiting).join("\n") || "Ninguna.";
    return "En curso\n" + groupLines(false) + "\n\nEn cola\n" + groupLines(true);
  }
  return [...lines, ...notices].join("\n") || "Ahora no hay trabajos en curso.";
}
