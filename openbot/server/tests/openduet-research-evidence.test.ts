import { expect, test } from "bun:test";
import { ModelBudget, modelBudgetPolicy } from "../../shared/model-budget";
import {
  collectOfficialPages,
  isOfficialPageUrl,
  recordedGrounding,
} from "../src/openduet/research-evidence";
import { createResearcher } from "../src/openduet/specialists";

const pageUrl = "https://openai.com/index/sample";
const redirectUrl =
  "https://vertexaisearch.cloud.google.com/grounding-api-redirect/Sample123";
const signal = new AbortController().signal;
function isolatedBudget() {
  let now = 0;
  return new ModelBudget(modelBudgetPolicy("google", {}), {
    now: () => now,
    wait: async (ms) => {
      now += ms;
    },
  });
}
const html = (text: string) =>
  new Response(text, {
    headers: { "content-type": "text/html; charset=utf-8" },
  });
const mock = (
  fn: (url: string, init?: RequestInit) => Response | Promise<Response>,
) =>
  ((url: URL | string | Request, init?: RequestInit) =>
    Promise.resolve(fn(String(url), init))) as typeof fetch;

test("observed provider queries are distinct from generated claims and independently fetched quotations", async () => {
  const generated = "El modelo dice que el plan cuesta cien.";
  const read = new Set<string>();
  const vertex = mock(() =>
    Response.json({
      candidates: [
        {
          finishReason: "STOP",
          content: { parts: [{ text: generated }] },
          groundingMetadata: {
            webSearchQueries: ["actual request sent"],
            groundingChunks: [{ web: { title: "Official", uri: redirectUrl } }],
            groundingSupports: [
              { segment: { text: generated }, groundingChunkIndices: [0, 99] },
            ],
          },
        },
      ],
    }),
  );
  const run = createResearcher("test-project", {
    budget: isolatedBudget(),
    getAccessToken: async () => "unit-test",
    fetch: vertex,
    pageFetch: mock((url, init) => {
      expect(init?.redirect).toBe("manual");
      expect(init?.credentials).toBe("omit");
      expect(new Headers(init?.headers).has("authorization")).toBe(false);
      read.add(url);
      if (url === redirectUrl)
        return new Response(null, {
          status: 302,
          headers: { location: pageUrl },
        });
      if (url === pageUrl)
        return html(
          '<main><p>The eligible plan costs &amp; includes two seats.</p><script><p>fake claim</p></script><a href="/index/help">Help article</a></main>',
        );
      throw new Error("unexpected page");
    }),
  });
  const answer = await run("Synthetic policy", signal);
  const evidence = answer.researchEvidence!;
  expect(evidence.queries).toEqual(["actual request sent"]);
  expect(evidence.queryAttempts).toEqual([
    { attempt: 1, reported: true, queries: ["actual request sent"] },
  ]);
  expect(evidence.supports).toEqual([{ text: generated, chunkIndices: [0] }]);
  const page = evidence.pages[0]!;
  expect(page).toMatchObject({
    status: "read",
    directUrl: pageUrl,
    requestedUrl: redirectUrl,
    requests: [redirectUrl, pageUrl],
  });
  expect(page.passages).toContainEqual({
    text: "The eligible plan costs & includes two seats.",
  });
  expect(page.links).toContainEqual({
    url: "https://openai.com/index/help",
    title: "Help article",
  });
  expect(JSON.stringify(page.passages)).not.toContain("fake claim");
  expect(JSON.stringify(page.passages)).not.toContain(generated);
  expect(read.size).toBe(2);
});
test("retries retain the provider's actual queries and distinguish absent metadata on the successful attempt", async () => {
  let request = 0;
  const run = createResearcher("test-project", {
    budget: isolatedBudget(),
    getAccessToken: async () => "test",
    wait: async () => {},
    fetch: mock(() =>
      Response.json({
        candidates: [
          {
            finishReason: ++request === 1 ? "MAX_TOKENS" : "STOP",
            content: { parts: [{ text: "Generated words" }] },
            groundingMetadata: {
              ...(request === 1
                ? { webSearchQueries: ["first observed search"] }
                : {}),
              groundingChunks: [{ web: { uri: "https://example.org/source" } }],
            },
          },
        ],
      }),
    ),
  });
  const evidence = (await run("Task", signal)).researchEvidence!;
  expect(evidence.queryAttempts).toEqual([
    { attempt: 1, reported: true, queries: ["first observed search"] },
    { attempt: 2, reported: false, queries: [] },
  ]);
  expect(evidence.queries).toEqual(["first observed search"]);
  expect(evidence.pages[0]?.requests).toEqual([]);
});
test("a terminal provider failure retains observed queries without claiming a successful page visit", async () => {
  const run = createResearcher("test-project", {
    budget: isolatedBudget(),
    getAccessToken: async () => "test",
    fetch: mock(() =>
      Response.json({
        candidates: [
          {
            finishReason: "SAFETY",
            groundingMetadata: { webSearchQueries: ["actual attempted query"] },
          },
        ],
      }),
    ),
  });
  await expect(run("Synthetic task", signal)).rejects.toMatchObject({
    code: "incomplete",
    researchEvidence: {
      version: 1,
      queries: ["actual attempted query"],
      pages: [],
    },
  });
});
test("segment offsets refer to UTF-8 bytes; invalid and private thought segments are discarded", () => {
  const doc = recordedGrounding(
    {
      groundingChunks: [
        { web: { uri: pageUrl } },
        { web: { uri: "http://bad.test/" } },
      ],
      groundingSupports: [
        {
          segment: { partIndex: 1, startIndex: 4, endIndex: 9 },
          groundingChunkIndices: [0, 1],
        },
        {
          segment: { partIndex: 0, text: "internal" },
          groundingChunkIndices: [0],
        },
        {
          segment: { partIndex: 1, text: "invented" },
          groundingChunkIndices: [0],
        },
      ],
    },
    [{ thought: true, text: "internal" }, { text: "🚀hello." }],
  );
  expect(doc.supports).toEqual([{ text: "hello", chunkIndices: [0] }]);
});
test("feed and untrusted targets are excluded before GET, including redirect destinations and encoded forms", async () => {
  const feed = "https://openai.com/news/rss.xml";
  const forbidden = [
    feed,
    "https://openai.com/news/%72ss.xml",
    "https://openai.com/news/rss.XML/",
    "https://openai.com/news/atom",
    "https://openai.com/feeds",
    "https://openai.com/feed%2Frss",
    "https://openai.com:444/index/",
    "https://openai.com/news?format=rss",
    "https://openai.com.evil.test/",
    "https://localhost/",
    "https://[::1]/",
    "http://openai.com/news",
    "https://help.openai.com/en/?q=RSS",
  ];
  for (const url of forbidden) expect(isOfficialPageUrl(url)).toBe(false);
  const calls: string[] = [];
  const pages = await collectOfficialPages(
    [...forbidden, redirectUrl],
    ["openai"],
    signal,
    mock((url) => {
      calls.push(url);
      return new Response(null, { status: 302, headers: { location: feed } });
    }),
  );
  expect(calls).toEqual([redirectUrl]);
  expect(pages.every((p) => p.status === "excluded" && !p.directUrl)).toBe(
    true,
  );
});
test("unsupported sources are not quotations; published links and normalized redirects read a final target once", async () => {
  const link = `${pageUrl}/paper.pdf`;
  const calls: string[] = [];
  const pages = await collectOfficialPages(
    [redirectUrl, pageUrl, link],
    ["plans"],
    signal,
    mock((url) => {
      calls.push(url);
      if (url === redirectUrl)
        return new Response(null, {
          status: 302,
          headers: { location: pageUrl },
        });
      if (url === link)
        return new Response("fake", {
          headers: { "content-type": "application/pdf" },
        });
      return html("<main><p>Plans cost five dollars per seat.</p></main>");
    }),
  );
  expect(calls).toEqual([redirectUrl, pageUrl, link]);
  expect(pages[2]).toMatchObject({
    status: "unavailable",
    reason: "unsupported_content_type",
    passages: [],
  });
  expect(pages[1]?.directUrl).toBe(pageUrl);
});
test("article dates and model price rows retain their source context despite navigation noise", async () => {
  const url = "https://developers.openai.com/api/docs/changelog";
  const menu =
    "<div><a href='/index/sales'>Astra Sol sales price releases product model</a></div>".repeat(
      40,
    );
  const body =
    '<html><head><title>API model changelog</title><meta property="article:published_time" content="2026-11-17T11:00:00Z"><script type="application/ld+json">{"@type":"NewsArticle","url":"https://developers.openai.com/api/docs/changelog","datePublished":"2026-11-16"}</script></head><body>' +
    menu +
    '<main><h2>November 17, 2026</h2><h3>GPT-6.2 Sol</h3><time datetime="2026-11-17">November 17, 2026</time>' +
    "<p>Pricing applies to one million text tokens in the standard API.</p><table><thead><tr><th>Model</th><th>Input</th><th>Output</th></tr></thead>" +
    "<tbody><tr><td><div>GPT-6.2 Sol</div></td><td><span>$2</span></td><td><p>$8</p></td></tr></tbody></table>" +
    "<p>Published the updated API model snapshot.</p><h2>October 2, 2026</h2><p>The previous version used a different rate.</p></main></body></html>";
  const [page] = await collectOfficialPages(
    [url],
    ["Astra Sol sales price releases product model tokens"],
    signal,
    mock(() => html(body)),
  );
  expect(page?.title).toBe("API model changelog");
  expect(page?.publication).toContainEqual({
    field: "article:published_time",
    value: "2026-11-17T11:00:00Z",
  });
  expect(page?.publication).toContainEqual({
    field: "datePublished",
    value: "2026-11-16",
  });
  expect(page?.publication).toContainEqual({
    field: "time[datetime]",
    value: "2026-11-17",
  });
  const row = page?.passages.find((p) => p.text === "GPT-6.2 Sol $2 $8");
  expect(row?.columnHeaders).toEqual(["Model", "Input", "Output"]);
  expect(row?.section).toContain("November 17, 2026");
  expect(
    page?.passages.find((p) => p.text.includes("previous version"))?.section,
  ).toBe("October 2, 2026");
  expect(
    page?.passages.some((p) => p.text.includes("sales price releases product")),
  ).toBe(false);
});
test("a source slug prioritizes matching safety sections and retains publication labels from visible text", async () => {
  const url =
    "https://deploymentsafety.openai.com/reports/ai-self-improvement-capabilities";
  const security = Array.from(
    { length: 28 },
    (_, i) =>
      `<p>Cybersecurity benchmark ${i} compares Astra, Sol, autonomous misuse, security evaluation, and safety capabilities.</p>`,
  ).join("");
  const body =
    "<main><h1>Deployment safety report</h1><div>Published November 17, 2026</div><h2>Cybersecurity</h2>" +
    security +
    "<h2>AI self-improvement</h2><p>Astra reaches High on AI self-improvement. Sol falls below the High threshold for this capability.</p></main>";
  const [page] = await collectOfficialPages(
    [url],
    ["Astra Sol autonomous misuse benchmark security evaluation"],
    signal,
    mock(() => html(body)),
  );
  expect(page?.publication).toContainEqual({
    field: "visiblePublicationLabel",
    value: "Published November 17, 2026",
  });
  expect(page?.passages).toContainEqual({
    text: "Astra reaches High on AI self-improvement. Sol falls below the High threshold for this capability.",
    section: "Deployment safety report / AI self-improvement",
  });
  expect(
    page?.passages.some((v) => v.text.includes("Cybersecurity benchmark")),
  ).toBe(true);
});
test("an explicit help-center search is an observed GET and is separate from Vertex search queries", async () => {
  const url = "https://help.openai.com/en/?q=ChatGPT%20for%20Sales";
  expect(isOfficialPageUrl(url)).toBe(true);
  const [page] = await collectOfficialPages(
    [url],
    ["sales"],
    signal,
    mock(() => html("<p>A search result for Sales.</p>")),
  );
  expect(page).toMatchObject({
    requestedUrl: url,
    directUrl: url,
    requests: [url],
  });
});
