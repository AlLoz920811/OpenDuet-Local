import type { RunAgentInput } from "@ag-ui/client";
import { latestUserText } from "../plugins/selection";

export type SavedLink = {
  url: string;
  title: string;
  project?: string;
  messageId: string;
};

export type SourceMessage = {
  role: string;
  id: string;
  content?: unknown;
  toolCalls?: unknown[];
};

const normalize = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

const noise = new Set([
  "app",
  "aplicacion",
  "archivo",
  "descargar",
  "html",
  "proyecto",
  "web",
  "pagina",
  "sitio",
  "version",
  "reporte",
  "documento",
  "del",
  "los",
  "las",
  "por",
  "favor",
  "para",
  "donde",
  "sobre",
  "anterior",
  "guardado",
]);

function terms(text: string) {
  return [
    ...new Set(
      (normalize(text).match(/[a-z0-9]{3,}/g) ?? []).filter(
        (word) => !noise.has(word),
      ),
    ),
  ];
}

export function savedLinkQuery(input: RunAgentInput): string[] | undefined {
  if (input.resume?.length) return;
  const text = normalize(latestUserText(input.messages)).trim();
  if (text.length > 240) return;
  const match =
    /^(?:[¿¡]\s*)?(?:(?:cual(?:es)? (?:es|son)|donde (?:esta|estan)|dame|pasa(?:me)?|comparte(?:me)?|muestra(?:me)?|recupera)\s+)?(?:el |la |los |las )?(?:liga[s]?|link[s]?|enlace[s]?|url[s]?)\s+(?:de |del |para |a )(.+?)[?.!]*$/.exec(
      text,
    );
  if (!match) return;
  const object = match[1];
  if (
    /[;\n]|\by\s+(?:luego|despues|tambien|edita|modifica|envia|abre)|\b(?:crea|crear|busca|buscar|publica|publicar|envia|enviar|descarga|abre|investiga|internet|actualiza|modifica|compara)\b/.test(
      object,
    )
  )
    return;
  const query = terms(
    object.replace(
      /\b(?:que (?:hicimos|creamos|generamos|guardamos|creaste|generaste|entregaste|compartiste)|en (?:el|este|otro) chat)\b/g,
      "",
    ),
  );
  return query.length && query.length <= 8 ? query : undefined;
}

const hasControl = (value: string) =>
  Array.from(value).some((char) => char.charCodeAt(0) < 32);

function safeLink(value: string, botId: string) {
  if (value.length > 2048 || /[\s<>"'\\]/.test(value) || hasControl(value))
    return;
  const relative = value.startsWith("/") && !value.startsWith("//");
  if (!relative && !/^https?:\/\//i.test(value)) return;
  let url: URL;
  try {
    url = new URL(value, "http://saved.local");
  } catch {
    return;
  }
  if (
    url.username ||
    url.password ||
    [...url.searchParams.keys()].some((key) =>
      /(?:token|signature|password|secret|credential|api[_-]?key|^sig$)/i.test(
        key,
      ),
    )
  )
    return;
  const download =
    url.pathname ===
    `/api/computers/${encodeURIComponent(botId)}/files/download`;
  if (relative && !download && !/^\/pages\/[\w-]+$/.test(url.pathname)) return;
  if (!relative && /^\/api\//.test(url.pathname) && !download) return;
  const path = download ? url.searchParams.get("path") : null;
  if (
    download &&
    (!path ||
      path.includes("\\") ||
      hasControl(path) ||
      path.split("/").some((segment) => segment === "..") ||
      path.startsWith("/"))
  )
    return;
  const project = path?.match(/^(?:Sandbox|PROJECTS)\/([^/]+)\//i)?.[1] ?? undefined;
  const link = (relative ? url.pathname + url.search + url.hash : url.href)
    .replace(/\(/g, "%28")
    .replace(/\)/g, "%29");
  return { url: link, project };
}

export function extractSavedLinks(
  messages: readonly SourceMessage[],
  botId: string,
) {
  const found = new Map<string, SavedLink>();
  for (const message of messages.slice(-400).reverse()) {
    if (
      message.role !== "assistant" ||
      message.toolCalls?.length ||
      typeof message.content !== "string" ||
      /^\*\*Enlaces? guardados?\*\*/i.test(message.content)
    )
      continue;
    const content = message.content
      .slice(0, 16000)
      .replace(/\x60\x60\x60[\s\S]*?\x60\x60\x60/g, "");
    for (const match of content.matchAll(
      /(?<!!)\[([^\]\n]{1,160})\]\(([^\s)]+)\)|(?:^|\s)(https?:\/\/[^\s<>\])]+)/g,
    )) {
      const href = match[2] ?? match[3]?.replace(/[.,;!]$/, "");
      if (!href) continue;
      const target = safeLink(href, botId);
      if (!target || found.has(target.url)) continue;
      const title = (
        match[1] ??
        target.project ??
        new URL(target.url, "http://saved.local").hostname
      )
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 160);
      found.set(target.url, { ...target, title, messageId: message.id });
      if (found.size >= 80) return [...found.values()];
    }
  }
  return [...found.values()];
}

export function formatSavedLinks(
  query: readonly string[],
  sources: readonly { channelId: string; links: readonly SavedLink[] }[],
) {
  const matches = new Map<
    string,
    { title: string; project?: string; channelId: string }
  >();
  for (const source of sources)
    for (const link of source.links) {
      const keys = terms(`${link.title} ${link.project ?? ""} ${link.url}`);
      if (query.every((term) => keys.includes(term)) && !matches.has(link.url))
        matches.set(link.url, { ...link, channelId: source.channelId });
    }
  if (!matches.size) return;
  const label = (value: string) => value.replace(/[\\[\]\x60*_<>]/g, "\\$&");
  const lines = [...matches]
    .slice(0, 6)
    .map(
      ([url, item]) =>
        `- [${label(item.title)}](${url})${item.project ? ` · ${label(item.project)}` : ""} · [Conversación de origen](/channel/${encodeURIComponent(item.channelId)})`,
    );
  return `**${matches.size === 1 ? "Enlace guardado" : "Enlaces guardados"}**\n\n${lines.join("\n")}`;
}
