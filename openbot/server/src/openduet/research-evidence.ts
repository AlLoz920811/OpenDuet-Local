import { isIP } from "node:net";
import { z } from "zod";
import { checkNavigationTarget } from "../computer/target";

const pageSchema = z.object({
  requestedUrl: z.string(),
  passageQueries: z.array(z.string()).optional(),
  directUrl: z.string().optional(),
  status: z.enum(["read", "unavailable", "excluded"]),
  retrievedAt: z.string(),
  requests: z.array(z.string()).optional(),
  reason: z.string().optional(),
  reusedFromSavedEvidence: z.boolean().optional(),
  title: z.string().optional(),
  publication: z
    .array(
      z.object({
        field: z.enum([
          "article:published_time",
          "datePublished",
          "time[datetime]",
          "visiblePublicationLabel",
        ]),
        value: z.string(),
      }),
    )
    .optional(),
  links: z.array(z.object({ url: z.string(), title: z.string() })).optional(),
  passages: z.array(
    z.object({
      text: z.string(),
      section: z.string().optional(),
      columnHeaders: z.array(z.string()).optional(),
    }),
  ),
});
export const researchEvidenceSchema = z.object({
  version: z.literal(1),
  queries: z.array(z.string()),
  queryAttempts: z
    .array(
      z.object({
        attempt: z.number().int().positive(),
        reported: z.boolean(),
        queries: z.array(z.string()),
      }),
    )
    .optional(),
  grounding: z.array(
    z.object({
      index: z.number().int().nonnegative(),
      title: z.string(),
      url: z.string(),
    }),
  ),
  supports: z.array(
    z.object({
      text: z.string(),
      chunkIndices: z.array(z.number().int().nonnegative()),
    }),
  ),
  pages: z.array(pageSchema),
});
export type ResearchEvidence = z.infer<typeof researchEvidenceSchema>;
type Page = z.infer<typeof pageSchema>;
export const groundingMetadataSchema = z.object({
  webSearchQueries: z.array(z.string()).optional(),
  groundingChunks: z
    .array(
      z.object({
        web: z
          .object({ uri: z.string().optional(), title: z.string().optional() })
          .optional(),
      }),
    )
    .optional(),
  groundingSupports: z
    .array(
      z.object({
        segment: z
          .object({
            text: z.string().optional(),
            partIndex: z.number().int().nonnegative().optional(),
            startIndex: z.number().int().nonnegative().optional(),
            endIndex: z.number().int().nonnegative().optional(),
          })
          .optional(),
        groundingChunkIndices: z
          .array(z.number().int().nonnegative())
          .optional(),
      }),
    )
    .optional(),
});
type Grounding = z.infer<typeof groundingMetadataSchema>;

export function publicGroundingUrl(value: string) {
  const url = URL.parse(value);
  if (
    url?.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    !checkNavigationTarget(url.href).allowed ||
    /\.(?:local|internal|lan|home\.arpa)$/i.test(url.hostname) ||
    isIP(url.hostname.replace(/^\[|\]$/g, "")) ||
    [...url.searchParams.keys()].some((key) =>
      /^(?:token|access_token|api[_-]?key|signature|x-amz-signature)$/i.test(
        key,
      ),
    )
  )
    return undefined;
  return url;
}

export function recordedGrounding(
  metadata: Grounding | undefined,
  parts: { text?: string; thought?: boolean }[],
) {
  const grounding: ResearchEvidence["grounding"] = [];
  for (const [index, chunk] of (metadata?.groundingChunks ?? []).entries()) {
    const url = publicGroundingUrl(chunk.web?.uri ?? "");
    if (url)
      grounding.push({
        index,
        title: chunk.web?.title || url.hostname,
        url: url.href,
      });
  }
  const indices = new Set(grounding.map((item) => item.index));
  const supports: ResearchEvidence["supports"] = [];
  for (const support of metadata?.groundingSupports ?? []) {
    const segment = support.segment;
    if (!segment) continue;
    const part = parts[segment.partIndex ?? 0];
    if (!part?.text || part.thought) continue;
    const chunkIndices = (support.groundingChunkIndices ?? []).filter((index) =>
      indices.has(index),
    );
    if (!chunkIndices.length) continue;
    let text = segment.text;
    if (!text && segment.endIndex !== undefined) {
      const bytes = new TextEncoder().encode(part.text);
      const start = segment.startIndex ?? 0;
      if (start >= segment.endIndex || segment.endIndex > bytes.length)
        continue;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(
          bytes.subarray(start, segment.endIndex),
        );
      } catch {
        continue;
      }
    }
    if (text?.trim() && part.text.includes(text))
      supports.push({ text, chunkIndices });
  }
  return { grounding, supports };
}

const officialOrigins = [
  "openai.com",
  "www.openai.com",
  "help.openai.com",
  "platform.openai.com",
  "developers.openai.com",
  "cdn.openai.com",
  "deploymentsafety.openai.com",
];
const redirectHost = "vertexaisearch.cloud.google.com";
const maxBytes = 4 * 1024 * 1024;
export function isOfficialPageUrl(
  input: string,
  additionalHosts: readonly string[] = (
    process.env.OPENDUET_RESEARCH_OFFICIAL_HOSTS ?? ""
  ).split(","),
) {
  const url = publicGroundingUrl(input);
  if (!url?.hostname.includes(".")) return false;
  if (url.search) {
    const q = url.searchParams.get("q") ?? "";
    if (
      url.hostname !== "help.openai.com" ||
      !/^\/en\/?$/.test(url.pathname) ||
      [...url.searchParams].length !== 1 ||
      !/^[\p{L}\p{N}.,+ -]{1,160}$/u.test(q) ||
      /\b(?:rss|feed|atom)\b/i.test(q)
    )
      return false;
  }
  const hosts = new Set([
    ...officialOrigins,
    ...additionalHosts
      .map((v) => v.trim().toLowerCase())
      .filter((v) => /^(?:[a-z0-9-]+\.)+[a-z]{2,63}$/.test(v)),
  ]);
  if (!hosts.has(url.hostname)) return false;
  // Reject encoded route separators and dot segments instead of interpreting them differently at each hop.
  if (/%2[ef]|%5c|%25/i.test(url.pathname)) return false;
  try {
    const path = decodeURIComponent(url.pathname);
    return !/(?:^|\/)(?:rss(?:\d+)?|atom|feeds?)(?:\.|\/|$)|\.(?:rss|atom|xml)(?:\/|$)|[\\?#;]/i.test(
      path,
    );
  } catch {
    return false;
  }
}
function groundingRedirect(url: URL) {
  return (
    url.hostname === redirectHost &&
    !url.search &&
    /^\/grounding-api-redirect\/[a-z0-9_+=/-]+$/i.test(url.pathname)
  );
}
function decodeText(s: string) {
  const known: Record<string, string> = {
    amp: "&",
    quot: '"',
    apos: "'",
    lt: "<",
    gt: ">",
    nbsp: " ",
    rsquo: "’",
    lsquo: "‘",
    rdquo: "”",
    ldquo: "“",
    ndash: "–",
    mdash: "—",
    hellip: "…",
    trade: "™",
    copy: "©",
    reg: "®",
    times: "×",
  };
  return s
    .replace(/&(#(?:\d+|x[\da-f]+)|[a-z]+);/gi, (full, key: string) => {
      if (!key.startsWith("#")) return known[key] ?? full;
      const numeric =
        key[1]?.toLowerCase() === "x"
          ? parseInt(key.slice(2), 16)
          : Number(key.slice(1));
      return numeric > 0 &&
        numeric <= 0x10ffff &&
        !(numeric >= 0xd800 && numeric <= 0xdfff)
        ? String.fromCodePoint(numeric)
        : full;
    })
    .replace(/\s+/gu, " ")
    .trim();
}
function keywordTerms(keywords: string[]) {
  const stop = new Set([
    "this",
    "with",
    "from",
    "when",
    "what",
    "which",
    "only",
    "these",
    "that",
    "have",
    "para",
    "como",
    "este",
    "esta",
    "desde",
    "sobre",
    "hasta",
    "cuando",
    "haya",
    "cada",
    "otras",
    "otros",
    "solo",
  ]);
  return [
    ...new Set(
      keywords
        .join(" ")
        .toLowerCase()
        .match(/[\p{L}\p{N}.$+-]{3,}/gu) ?? [],
    ),
  ]
    .filter((v) => !stop.has(v))
    .slice(0, 250);
}
type Passage = Page["passages"][number];
type Block = Passage & {
  main?: boolean;
  linked?: boolean;
  row?: boolean;
  heading?: boolean;
};

function selectPassages(blocks: Block[], terms: string[], sourceUrl?: string) {
  const slug = sourceUrl
    ? (new URL(sourceUrl).pathname.split("/").filter(Boolean).at(-1) ?? "")
    : "";
  const generic = new Set([
    "article",
    "blog",
    "index",
    "capabilities",
    "introduction",
    "introducing",
    "guide",
    "docs",
    "documentation",
    "news",
    "html",
    "model",
    "models",
  ]);
  const focus = [
    ...new Set(
      slug
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter((t) => t.length >= 2 && !generic.has(t)),
    ),
  ];
  const useMain = blocks.some(
    (block) => block.main && !block.linked && block.text.length >= 24,
  );
  const candidates = new Map<
    string,
    { passage: Passage; block: Block; lower: string; terms: string[] }
  >();
  for (const block of blocks) {
    if (useMain && !block.main) continue;
    const value = block.text.replace(/\s+/gu, " ").trim();
    if (!value || (value.length < 6 && !block.section && !block.row)) continue;
    for (const match of value.matchAll(/.{1,250}(?=\s|$)|\S{1,250}/gu)) {
      const text = match[0].trim();
      if (!text) continue;
      const key = JSON.stringify([text, block.section, block.columnHeaders]);
      if (candidates.has(key)) continue;
      const lower = [text, block.section ?? "", ...(block.columnHeaders ?? [])]
        .join(" ")
        .toLowerCase();
      const passage: Passage = { text };
      if (block.section) passage.section = block.section;
      if (block.columnHeaders?.length)
        passage.columnHeaders = block.columnHeaders;
      candidates.set(key, {
        passage,
        block,
        lower,
        terms: terms.filter((t) => lower.includes(t)),
      });
    }
  }
  const counts = new Map<string, number>();
  for (const entry of candidates.values())
    for (const t of entry.terms) counts.set(t, (counts.get(t) ?? 0) + 1);
  const ranked = [...candidates.values()]
    .map((entry) => {
      const { block, passage } = entry;
      let score = entry.terms.reduce(
        (sum, t) => sum + Math.log(1 + candidates.size / (counts.get(t) ?? 1)),
        0,
      );
      if (block.row && /\d/.test(passage.text)) score += 4;
      if (
        /\p{Sc}\s*\d|\d[\d,.]*\s*(?:tokens?|%|ppm|milliseconds?|per million)\b/iu.test(
          passage.text,
        )
      )
        score += 3;
      if (passage.text.length >= 30) score += 2;
      const leaf = passage.section?.split(" / ").at(-1) ?? "";
      const ownTokens = new Set(
        passage.text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [],
      );
      const tokens = new Set([
        ...ownTokens,
        ...(leaf.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []),
      ]);
      const matches = focus.filter((t) => tokens.has(t)).length;
      const targeted =
        focus.length > 0 &&
        matches >=
          Math.min(focus.length, Math.max(2, Math.ceil(focus.length * 0.7))) &&
        !block.linked &&
        !block.heading;
      if (targeted)
        score += 5 + matches + 2 * focus.filter((t) => ownTokens.has(t)).length;
      if (block.linked) score *= 0.06;
      if (block.heading && passage.text.length < 45) score *= 0.65;
      return { score, passage, targeted };
    })
    .sort((a, b) => b.score - a.score);
  const selected = new Set<Passage>(
    ranked
      .filter((item) => item.targeted)
      .slice(0, 4)
      .map((item) => item.passage),
  );
  const sections = new Set<string>();
  for (const item of ranked) {
    if (selected.size >= 8) break;
    if (item.passage.section && !sections.has(item.passage.section)) {
      selected.add(item.passage);
      sections.add(item.passage.section);
    }
  }
  for (const item of ranked) {
    if (selected.size >= 16) break;
    selected.add(item.passage);
  }
  return [...selected];
}

const dateLabel =
  /^(?:(?:(?:mon|tue|wed|thu|fri|sat|sun)\w*)[, ]+)?(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*[\s.,/-]+\d{1,2}(?:st|nd|rd|th)?(?:[,\s/-]+\d{4})?|\d{4}-\d{2}-\d{2})$/i;

// Preserve the publisher's label exactly; a revision date or a bare date is not a publication label.
const publicationLabel =
  /^(?:published(?:\s+on)?|publicad[oa](?:\s+el)?)\s*[:·-]?\s+(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*\s+\d{1,2}(?:st|nd|rd|th)?[,]?\s+\d{4}|\d{1,2}\s+de\s+(?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)\s+de\s+\d{4}|\d{4}-\d{2}-\d{2})\b/i;

function jsonPublication(raw: string, page: string): string[] {
  if (raw.length > 120000) return [];
  try {
    const json = JSON.parse(raw);
    const entries = Array.isArray(json)
      ? json
      : Array.isArray(json?.["@graph"])
        ? json["@graph"]
        : [json];
    return entries.flatMap((entry) => {
      const types = Array.isArray(entry?.["@type"])
        ? entry["@type"]
        : [entry?.["@type"]];
      if (
        !types.some(
          (type: unknown) =>
            typeof type === "string" &&
            /^(?:WebPage|Article|NewsArticle|TechArticle|BlogPosting|Report)$/i.test(
              type,
            ),
        )
      )
        return [];
      const declared =
        typeof entry.url === "string"
          ? entry.url
          : typeof entry.mainEntityOfPage === "string"
            ? entry.mainEntityOfPage
            : entry.mainEntityOfPage?.["@id"];
      if (typeof declared === "string") {
        const normalized = URL.parse(declared, page);
        const current = new URL(page);
        if (
          !normalized ||
          normalized.origin !== current.origin ||
          normalized.pathname.replace(/\/$/, "") !==
            current.pathname.replace(/\/$/, "")
        )
          return [];
      }
      return typeof entry.datePublished === "string"
        ? [entry.datePublished]
        : [];
    });
  } catch {
    return [];
  }
}

async function parsePage(
  html: string,
  base: string,
  terms: string[],
  additionalHosts?: readonly string[],
) {
  const blocks: Block[] = [];
  const links = new Map<string, string>();
  const publication: NonNullable<Page["publication"]> = [];
  let precedingPublicationLabel = "";
  const headings: string[] = [];
  const tables: { headers: string[] }[] = [];
  let text = "",
    linkedLength = 0,
    ignored = 0,
    main = 0,
    activeDate = "",
    title = "",
    definition = "";
  let heading: { level: number; text: string } | undefined,
    docTitle: string[] | undefined;
  let jsonLd: string[] | undefined,
    structuredBytes = 0;
  let row: { cells: string[]; header: boolean } | undefined,
    cell: string[] | undefined;
  let anchor: { url: string; text: string } | undefined;
  const section = () => {
    const labels = [activeDate, ...headings.filter(Boolean).slice(-2)];
    return [...new Set(labels.filter(Boolean))].join(" / ").slice(-220);
  };
  const recordDate = (
    field: NonNullable<Page["publication"]>[number]["field"],
    value: string | null,
  ) => {
    if (
      !value ||
      !(field === "visiblePublicationLabel"
        ? publicationLabel.test(value)
        : /^\d{4}-\d{2}-\d{2}(?:[Tt ][0-9:.+\-Zz]+)?$/.test(value)) ||
      publication.length >= 40
    )
      return;
    if (
      !publication.some((item) => item.field === field && item.value === value)
    )
      publication.push({ field, value });
  };
  const flush = () => {
    const visible = decodeText(text);
    if (visible && !row && !heading && !docTitle) {
      if (!linkedLength) {
        const label =
          visible.match(publicationLabel)?.[0] ??
          (precedingPublicationLabel
            ? `${precedingPublicationLabel} ${visible}`.match(
                publicationLabel,
              )?.[0]
            : undefined);
        if (label) recordDate("visiblePublicationLabel", label);
      }
      precedingPublicationLabel =
        /^(?:published(?: on)?|publicad[oa](?: el)?):?$/i.test(visible)
          ? visible
          : "";
      if (dateLabel.test(visible) && linkedLength === 0) activeDate = visible;
      const location = section();
      blocks.push({
        text: visible,
        section: location || undefined,
        main: main > 0,
        linked: linkedLength > 0.8 * text.trim().length,
      });
    }
    text = "";
    linkedLength = 0;
  };
  let sawTitleHeading = false;
  const reader = new HTMLRewriter()
    .on("*", {
      element(e) {
        if (ignored) return;
        const tag = e.tagName.toLowerCase(),
          role = e.getAttribute("role");
        const hasBody = ![
          "area",
          "base",
          "br",
          "col",
          "embed",
          "hr",
          "img",
          "input",
          "link",
          "meta",
          "param",
          "source",
          "track",
          "wbr",
        ].includes(tag);
        const skip =
          [
            "script",
            "style",
            "template",
            "noscript",
            "nav",
            "footer",
            "aside",
            "form",
            "svg",
          ].includes(tag) ||
          role === "navigation" ||
          role === "complementary" ||
          e.getAttribute("data-slot") === "sidebar" ||
          e.hasAttribute("hidden") ||
          e.getAttribute("aria-hidden") === "true";
        if (skip) {
          if (!hasBody) return;
          flush();
          ignored++;
          const structured =
            tag === "script" &&
            e.getAttribute("type")?.toLowerCase() === "application/ld+json";
          if (structured) {
            jsonLd = [];
            structuredBytes = 0;
          }
          e.onEndTag(() => {
            if (structured && jsonLd && structuredBytes <= 120000) {
              for (const v of jsonPublication(jsonLd.join(""), base))
                recordDate("datePublished", v);
            }
            if (structured) jsonLd = undefined;
            ignored--;
          });
          return;
        }
        if (tag === "meta") {
          const key = (
            e.getAttribute("property") ??
            e.getAttribute("name") ??
            e.getAttribute("itemprop")
          )?.toLowerCase();
          if (key === "article:published_time")
            recordDate("article:published_time", e.getAttribute("content"));
          if (key === "datepublished")
            recordDate("datePublished", e.getAttribute("content"));
          if (!title && key === "og:title")
            title = decodeText(e.getAttribute("content") ?? "").slice(0, 200);
          return;
        }
        if (tag === "br") {
          text += " ";
          if (cell) cell.push(" ");
          return;
        }
        if (!hasBody) return;
        const ends: (() => void)[] = [];
        if (tag === "main" || tag === "article" || role === "main") {
          flush();
          const outerDate = activeDate,
            outerHeadings = [...headings];
          main++;
          ends.push(() => {
            flush();
            main--;
            activeDate = outerDate;
            headings.splice(0, headings.length, ...outerHeadings);
          });
        }
        if (tag === "title") {
          docTitle = [];
          ends.push(() => {
            if (!title)
              title = decodeText(docTitle?.join("") ?? "").slice(0, 200);
            docTitle = undefined;
            text = "";
            linkedLength = 0;
          });
        }
        if (tag === "time")
          recordDate("time[datetime]", e.getAttribute("datetime"));
        if (/^h[1-6]$/.test(tag)) {
          flush();
          const level = Number(tag[1]);
          heading = { level, text: "" };
          ends.push(() => {
            const label = decodeText(heading?.text ?? "").slice(0, 200);
            if (label) {
              const published = label.match(publicationLabel)?.[0];
              if (published) recordDate("visiblePublicationLabel", published);
              headings.length = level;
              headings[level - 1] = label;
              if (dateLabel.test(label)) activeDate = label;
              if (level === 1 && !sawTitleHeading && (main || !title)) {
                title = label;
                sawTitleHeading = true;
              }
              blocks.push({
                text: label,
                section: section() || undefined,
                main: main > 0,
                heading: true,
                linked: linkedLength > 0.8 * text.trim().length,
              });
            }
            heading = undefined;
            text = "";
            linkedLength = 0;
          });
        }
        if (tag === "table" || role === "table" || role === "grid") {
          tables.push({ headers: [] });
          ends.push(() => {
            tables.pop();
          });
        }
        if ((tag === "tr" || role === "row") && !row) {
          flush();
          row = { cells: [], header: true };
          ends.push(() => {
            if (!row) return;
            const current = tables.at(-1);
            if (row.header && row.cells.length && current)
              current.headers = row.cells;
            else if (row.cells.length) {
              const labels = current?.headers;
              blocks.push({
                text: row.cells.join(" "),
                main: main > 0,
                section: section() || undefined,
                row: true,
                columnHeaders:
                  labels && labels.length === row.cells.length
                    ? [...labels]
                    : undefined,
              });
            }
            row = undefined;
            cell = undefined;
            text = "";
            linkedLength = 0;
          });
        }
        if (
          row &&
          (tag === "td" ||
            tag === "th" ||
            role === "cell" ||
            role === "gridcell" ||
            role === "columnheader")
        ) {
          if (tag !== "th" && role !== "columnheader") row.header = false;
          cell = [];
          ends.push(() => {
            if (row && cell) row.cells.push(decodeText(cell.join("")));
            cell = undefined;
          });
        }
        if (tag === "dt" || tag === "dd") {
          flush();
          const term = tag === "dt";
          ends.push(() => {
            const label = decodeText(text);
            if (term) definition = label;
            else if (label && definition)
              blocks.push({
                text: label,
                section: [section(), definition].filter(Boolean).join(" / "),
                main: main > 0,
                row: true,
              });
            text = "";
            linkedLength = 0;
          });
        }
        if (
          !ends.length &&
          ["div", "section", "p", "li", "blockquote"].includes(tag)
        ) {
          flush();
          ends.push(flush);
        }
        const href = tag === "a" ? e.getAttribute("href") : null;
        if (href) {
          const url = URL.parse(href, base);
          if (url) url.hash = "";
          const current = {
            url:
              url && isOfficialPageUrl(url.href, additionalHosts)
                ? url.href
                : "",
            text: "",
          };
          anchor = current;
          ends.push(() => {
            const label = decodeText(current.text);
            if (current.url && label && !links.has(current.url))
              links.set(current.url, label.slice(0, 160));
            anchor = undefined;
          });
        }
        if (ends.length)
          e.onEndTag(() => {
            for (const end of ends) end();
          });
      },
    })
    .onDocument({
      text(chunk) {
        if (jsonLd) {
          structuredBytes += chunk.text.length;
          if (structuredBytes <= 120000) jsonLd.push(chunk.text);
        }
        if (ignored) return;
        if (docTitle) docTitle.push(chunk.text);
        text += chunk.text;
        if (heading) heading.text += chunk.text;
        if (cell) cell.push(chunk.text);
        if (anchor) {
          anchor.text += chunk.text;
          linkedLength += chunk.text.length;
        }
      },
      end() {
        flush();
      },
    });
  await reader.transform(new Response(html)).arrayBuffer();
  const ranked = [...links]
    .map(([url, title]) => ({ url, title }))
    .map((item) => ({
      item,
      score: terms.filter((t) =>
        `${item.title} ${item.url}`.toLowerCase().includes(t),
      ).length,
    }))
    .sort((a, b) => b.score - a.score);
  return {
    passages: selectPassages(blocks, terms, base),
    links: ranked.slice(0, 32).map((x) => x.item),
    ...(title ? { title } : {}),
    ...(publication.length ? { publication } : {}),
  };
}

async function boundedBody(response: Response): Promise<string | undefined> {
  const reader = response.body?.getReader();
  if (!reader) return undefined;
  const decoder = new TextDecoder();
  const pieces: string[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return undefined;
      }
      pieces.push(decoder.decode(part.value, { stream: true }));
    }
    pieces.push(decoder.decode());
    return pieces.join("");
  } finally {
    reader.releaseLock();
  }
}

/** Only anonymous GETs to configured publisher origins. Vertex may supply a redirect, never page evidence itself. */
export async function collectOfficialPages(
  links: readonly string[],
  keywords: readonly string[],
  signal: AbortSignal,
  request: typeof fetch = globalThis.fetch,
  additionalHosts?: readonly string[],
): Promise<Page[]> {
  const terms = keywordTerms([...keywords]);
  const pending = [...new Set(links)].slice(0, 16);
  const pages: Page[] = [];
  const loads = new Map<
    string,
    Promise<
      Pick<Page, "directUrl" | "status" | "reason" | "links" | "passages"> & {
        next?: string;
      }
    >
  >();
  async function load(url: URL, timeout: AbortSignal) {
    const res = await request(url.href, {
      method: "GET",
      signal: timeout,
      credentials: "omit",
      redirect: "manual",
      referrerPolicy: "no-referrer",
      headers: { accept: "text/html, text/plain;q=0.9" },
    });
    try {
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        const location = res.headers.get("location");
        const next = location ? URL.parse(location, url) : null;
        if (!next)
          return {
            status: "unavailable" as const,
            reason: "invalid_redirect",
            passages: [],
          };
        return {
          status: "unavailable" as const,
          next: next.href,
          passages: [],
        };
      }
      if (!res.ok)
        return {
          status: "unavailable" as const,
          reason: `http_${res.status}`,
          passages: [],
        };
      if (!isOfficialPageUrl(url.href, additionalHosts))
        return {
          status: "excluded" as const,
          reason: "not_official",
          passages: [],
        };
      const type = res.headers
        .get("content-type")
        ?.split(";")[0]
        ?.trim()
        .toLowerCase();
      if (type !== "text/html" && type !== "text/plain")
        return {
          status: "unavailable" as const,
          reason: "unsupported_content_type",
          passages: [],
        };
      if (Number(res.headers.get("content-length")) > maxBytes)
        return {
          status: "unavailable" as const,
          reason: "page_too_large",
          passages: [],
        };
      const body = await boundedBody(res);
      if (body === undefined)
        return {
          status: "unavailable" as const,
          reason: "empty_or_too_large",
          passages: [],
        };
      if (/^\s*(?:<\?xml|<rss\b|<feed\b)/i.test(body))
        return { status: "excluded" as const, reason: "feed", passages: [] };
      const parsed =
        type === "text/html"
          ? await parsePage(body, url.href, terms, additionalHosts)
          : {
              passages: selectPassages(
                body.split(/\r?\n/).map((text) => ({ text })),
                terms,
              ),
            };
      if (!parsed.passages.length)
        return {
          status: "unavailable" as const,
          reason: "no_readable_passages",
          passages: [],
        };
      return { status: "read" as const, directUrl: url.href, ...parsed };
    } finally {
      if (!res.bodyUsed) await res.body?.cancel().catch(() => {});
    }
  }
  for (const raw of pending) {
    signal.throwIfAborted();
    let url = publicGroundingUrl(raw);
    if (!url) continue;
    url.hash = "";
    const base: Page = {
      requestedUrl:
        url.search && !isOfficialPageUrl(url.href, additionalHosts)
          ? url.origin + url.pathname
          : url.href,
      status: "excluded",
      retrievedAt: new Date().toISOString(),
      requests: [],
      passages: [],
    };
    const seen = new Set<string>();
    const timeout = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
    try {
      let finished = false;
      while (url && seen.size < 5 && !seen.has(url.href)) {
        if (
          !isOfficialPageUrl(url.href, additionalHosts) &&
          !groundingRedirect(url)
        ) {
          base.reason = "excluded_destination";
          break;
        }
        seen.add(url.href);
        let req = loads.get(url.href);
        if (!req) {
          base.requests?.push(url.href);
          req = load(url, timeout);
          loads.set(url.href, req);
        }
        const result = await req;
        if (!result.next) {
          Object.assign(base, result);
          finished = true;
          break;
        }
        url = publicGroundingUrl(result.next);
        if (url) url.hash = "";
      }
      if (!finished && !base.reason)
        base.reason = "invalid_or_excessive_redirect";
    } catch {
      signal.throwIfAborted();
      base.status = "unavailable";
      base.reason = timeout.aborted ? "timed_out" : "read_failed";
    }
    pages.push(base);
  }
  return pages;
}
