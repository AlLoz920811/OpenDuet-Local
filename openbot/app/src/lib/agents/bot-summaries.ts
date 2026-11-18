/**
 * The current answer each "Settings for this Bot" row states, computed from its query on every
 * render so it updates itself when the page behind it changes something.
 */

import { appConfig } from "@/lib/generated/application-config";

export function countLabel(
  count: number,
  one: string,
  many: string,
  none: string,
): string {
  if (count === 0) return none;
  return `${count} ${count === 1 ? one : many}`;
}

export function accessSummary(skills: number, apps: number): string {
  const parts = [
    skills ? countLabel(skills, "habilidad", "habilidades", "") : "",
    apps ? countLabel(apps, "aplicación", "aplicaciones", "") : "",
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : "Sin permisos asignados";
}

/**
 * Who else can use it. Publishing and visibility are separate records: a public Bot nobody published
 * is still open to everyone in the deployment.
 */
export function sharingSummary(
  published: { audience: "team" | "people" } | undefined,
  visibility: "public" | "private",
): string {
  if (!published) {
    return visibility === "public" ? "Todos (público)" : "Sin compartir";
  }
  return published.audience === "team"
    ? "Todo el equipo"
    : "Personas y grupos específicos";
}

export function setupSummary(agent: {
  builtIn: boolean;
  endpoint: string | null;
}): string {
  if (agent.builtIn || !agent.endpoint) return "Integrado";
  try {
    return new URL(agent.endpoint).host;
  } catch {
    return agent.endpoint;
  }
}

const TRANSPORT_LABEL: Record<string, string> = {
  slack: "Slack",
  teams: "Microsoft Teams",
  sms: "SMS",
};

/** Where this Bot's conversations continue outside OpenBot, each place once. */
export function reachSummary(transports: readonly string[]): string {
  const places = [...new Set(transports)]
    .map((transport) => TRANSPORT_LABEL[transport] ?? transport)
    .sort((a, b) => a.localeCompare(b));
  return places.length
    ? places.join(", ")
    : `Solo en ${appConfig.brand.productName}`;
}

/** The apps feeding this Bot facts, and whether it researches in the background. */
export function memorySummary(sources: number, research: boolean): string {
  const parts = [
    sources ? countLabel(sources, "fuente", "fuentes", "") : "",
    research
      ? sources
        ? "investigación en segundo plano activada"
        : "Investigación en segundo plano activada"
      : "",
  ].filter(Boolean);
  return parts.length ? parts.join(", ") : "Sin conexiones";
}
