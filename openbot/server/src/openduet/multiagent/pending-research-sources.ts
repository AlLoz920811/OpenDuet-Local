import {
  collectOfficialPages,
  isOfficialPageUrl,
  type ResearchEvidence,
  researchEvidenceSchema,
} from "../research-evidence";
import type { TaskState } from "./contracts";
import type { PendingClaim } from "./pending-claims";

/** Recover only captured publisher pages. Generated prose supplies candidate URLs, never passages. */
function savedPages(task: TaskState): ResearchEvidence["pages"] {
  const pages =
    task.pendingResearchReviews?.flatMap((r) => r.evidence?.pages ?? []) ?? [];
  for (const call of task.checkpoint?.calls ?? []) {
    if (
      call.state !== "completed" ||
      !call.result ||
      !["vertex_grounded_research", "vertex_research_revision"].includes(
        call.name,
      )
    )
      continue;
    try {
      const saved = researchEvidenceSchema.safeParse(
        JSON.parse(call.result).researchEvidence,
      );
      if (saved.success) pages.push(...saved.data.pages);
    } catch {
      /* Legacy receipts can lack structured passages. */
    }
  }
  return pages;
}

function pageKey(value: string) {
  const url = new URL(value);
  url.hash = "";
  return url.href.replace(/\/$/, "");
}

export function urlsInResearchText(text: string): string[] {
  return (text.match(/https:\/\/[^\s<>()[\]"`]+/gu) ?? []).map((url) =>
    url.replace(/[.,;:]+$/, ""),
  );
}

export function candidateOfficialUrls(
  task: TaskState,
  supplied: readonly string[],
) {
  const text = task.outcome?.text ?? "";
  const mentions = urlsInResearchText(text);
  const candidates = [
    ...supplied,
    ...savedPages(task).flatMap((page) =>
      page.directUrl ? [page.directUrl] : [],
    ),
    ...(task.outcome?.sources?.map((source) => source.url) ?? []),
    ...mentions,
  ];
  const result = new Map<string, string>();
  for (const url of candidates) {
    if (isOfficialPageUrl(url) && !result.has(pageKey(url)))
      result.set(pageKey(url), url);
  }
  return [...result.values()].slice(0, 16);
}

export async function collectPendingOfficialEvidence(
  task: TaskState,
  urls: readonly string[],
  pending: readonly PendingClaim[],
  signal: AbortSignal,
  passageQueries: readonly string[] = [],
  request: typeof fetch = fetch,
): Promise<ResearchEvidence> {
  const terms = [...passageQueries, ...pending.map((claim) => claim.statement)];
  const cache = new Map<string, ResearchEvidence["pages"][number]>();
  const previouslyTried = new Set<string>();
  for (const page of savedPages(task)) {
    if (isOfficialPageUrl(page.requestedUrl))
      previouslyTried.add(pageKey(page.requestedUrl));
    if (
      page.status === "read" &&
      (!passageQueries.length ||
        JSON.stringify(page.passageQueries) ===
          JSON.stringify(passageQueries)) &&
      page.passages.length &&
      page.directUrl &&
      isOfficialPageUrl(page.directUrl)
    ) {
      cache.set(pageKey(page.directUrl), page);
      if (isOfficialPageUrl(page.requestedUrl))
        cache.set(pageKey(page.requestedUrl), page);
    }
  }
  const pages: ResearchEvidence["pages"] = [];
  const seen = new Set<string>();
  async function read(candidates: readonly string[]) {
    const missing = [];
    for (const url of candidates) {
      if (!isOfficialPageUrl(url) || seen.has(pageKey(url))) continue;
      seen.add(pageKey(url));
      const saved = cache.get(pageKey(url));
      if (saved) {
        if (!pages.some((page) => page.directUrl === saved.directUrl)) {
          pages.push({ ...saved, reusedFromSavedEvidence: true });
        }
        if (saved.directUrl) seen.add(pageKey(saved.directUrl));
      } else missing.push(url);
    }
    for (const page of await collectOfficialPages(
      missing,
      terms,
      signal,
      request,
    )) {
      pages.push(
        passageQueries.length
          ? { ...page, passageQueries: [...passageQueries] }
          : page,
      );
      if (page.directUrl) seen.add(pageKey(page.directUrl));
      for (const hop of page.requests ?? []) seen.add(pageKey(hop));
    }
  }
  await read(urls.slice(0, 16));
  // Follow only topical publisher links found in fetched HTML, for one hop and within the original budget.
  const tokens = [
    ...new Set(
      terms
        .join(" ")
        .toLowerCase()
        .match(/[\p{L}\p{N}.-]{3,}/gu) ?? [],
    ),
  ].filter(
    (token) =>
      !/^(para|con|del|los|las|una|que|por|the|and|eran|desde)$/.test(token),
  );
  const related = pages
    .flatMap((page) => page.links ?? [])
    .map((link) => {
      const target = `${link.url} ${link.title}`.toLowerCase();
      return {
        url: link.url,
        score: tokens.filter((t) => target.includes(t)).length,
      };
    })
    .filter(
      (link) =>
        link.score >= 2 &&
        !seen.has(pageKey(link.url)) &&
        !previouslyTried.has(pageKey(link.url)),
    )
    .sort((a, b) => b.score - a.score);
  const allowance = Math.min(4, Math.max(0, 16 - pages.length));
  if (allowance && !passageQueries.length)
    await read(
      [...new Set(related.map((link) => link.url))].slice(0, allowance),
    );
  // Direct-source review does not ask Vertex to search. Each page retains retrieval time and actual GETs.
  return { version: 1, queries: [], grounding: [], supports: [], pages };
}
