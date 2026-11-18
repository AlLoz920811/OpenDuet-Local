import { expect, test } from "bun:test";
import type { ModelResponse } from "../src/openduet/multiagent/models";
import {
  createPendingClaimEvaluator,
  identifyPendingClaims,
  type PendingClaim,
  validateClaimFindings,
} from "../src/openduet/multiagent/pending-claims";
import { createEvaluator } from "../src/openduet/multiagent/runners";
import type { ResearchEvidence } from "../src/openduet/research-evidence";

const url = "https://openai.com/index/synthetic-release/";
const quote = "The preview includes eight seats.";
const when = "2026-11-18T06:00:00.000Z";
const evidence: ResearchEvidence = {
  version: 1,
  queries: ["actual provider search"],
  grounding: [{ index: 0, title: "unverified", url: "https://example.org" }],
  supports: [{ text: "untrusted provider prose", chunkIndices: [0] }],
  pages: [
    {
      status: "unavailable",
      requestedUrl: url,
      directUrl: url,
      retrievedAt: when,
      passages: [{ text: "unavailable bytes" }],
    },
    {
      status: "read",
      requestedUrl: url,
      directUrl: url,
      retrievedAt: when,
      passages: [{ text: quote }],
    },
    {
      status: "read",
      requestedUrl: "https://openai.com/news/rss.xml",
      directUrl: "https://openai.com/news/rss.xml",
      retrievedAt: when,
      passages: [{ text: "feed-only claim" }],
    },
    {
      status: "read",
      requestedUrl: "https://example.org/third-party",
      directUrl: "https://example.org/third-party",
      retrievedAt: when,
      passages: [{ text: "third-party text" }],
    },
  ],
};
const signal = new AbortController().signal;
function response(value: unknown): ModelResponse {
  return {
    status: "completed",
    output: [
      {
        type: "message",
        content: [{ type: "output_text", text: JSON.stringify(value) }],
      },
    ],
  };
}

test("only pending statements are sent to the evaluator, only official verbatim passages bind decisions", async () => {
  const claims: PendingClaim[] = [
    { id: "seats", statement: "La vista previa incluye ocho plazas." },
    { id: "price", statement: "El precio es 10." },
    { id: "false-price", statement: "El precio es 20." },
    {
      id: "original",
      statement: "El investigador original empleó búsquedas.",
      requiresOriginalTrace: true,
    },
  ];
  const evaluate = createPendingClaimEvaluator(
    async (_model, _effort, body) => {
      expect(body.tools).toBeUndefined();
      const payload = JSON.parse(String(body.input));
      expect(payload.claims.map((c: PendingClaim) => c.id)).toEqual([
        "seats",
        "price",
        "false-price",
      ]);
      expect(payload.pages).toHaveLength(1);
      expect(String(body.input)).not.toContain("untrusted provider prose");
      expect(String(body.input)).not.toContain("feed-only claim");
      expect(String(body.input)).not.toContain("third-party text");
      expect(String(body.input)).not.toContain("unavailable bytes");
      expect(String(body.input)).not.toContain("original");
      const passageId = payload.pages[0].passages[0].passageId;
      return response({
        findings: [
          {
            id: "seats",
            status: "confirmed",
            reason: "Lo documenta el anuncio.",
            citations: [{ passageId, quote }],
          },
          {
            id: "price",
            status: "confirmed",
            reason: "Hay evidencia.",
            citations: [{ passageId, quote: "The price is 10." }],
          },
          {
            id: "false-price",
            status: "contradicted",
            reason: "Es falso.",
            citations: [],
          },
          {
            id: "settled",
            status: "contradicted",
            reason: "Intenta reabrir otro dictamen.",
            citations: [],
          },
        ],
      });
    },
    "owner",
    "bot",
  );
  const results = await evaluate(claims, evidence, signal);
  expect(results.map((r) => [r.id, r.status])).toEqual([
    ["seats", "confirmed"],
    ["price", "pending"],
    ["false-price", "pending"],
    ["original", "pending"],
  ]);
  expect(results[0]?.citations).toEqual([{ url, quote, retrievedAt: when }]);
  expect(results[3]?.reason).toContain("registro original");
});

test("empty or purely historical sets do not invoke a model; repeated claim IDs fail closed", async () => {
  const evaluate = createPendingClaimEvaluator(
    async () => {
      throw new Error("unneeded model call");
    },
    "owner",
    "bot",
  );
  const c: PendingClaim = {
    id: "a",
    statement: "Método original",
    requiresOriginalTrace: true,
  };
  expect(await evaluate([], evidence, signal)).toEqual([]);
  expect((await evaluate([c], evidence, signal))[0]?.reason).toContain(
    "registro original",
  );
  expect(
    (
      await evaluate(
        [{ id: "b", statement: "Número" }],
        { ...evidence, pages: [] },
        signal,
      )
    )[0]?.status,
  ).toBe("pending");
  await expect(evaluate([c, c], evidence, signal)).rejects.toThrow("unique");
});

test("the persistence validator rejects duplicate findings, false hosts, wrong timestamps and omitted rows independently", () => {
  const claims = ["a", "b", "c", "d", "e", "f", "g"].map((id) => ({
    id,
    statement: id,
  }));
  const ok = {
    id: "a",
    status: "contradicted",
    reason: "Fuente explícita.",
    citations: [{ url, quote, retrievedAt: when }],
  };
  const result = validateClaimFindings(claims, evidence, [
    ok,
    { ...ok, id: "b" },
    { ...ok, id: "b" },
    {
      ...ok,
      id: "c",
      citations: [{ url, quote, retrievedAt: "2001-01-01T00:00:00.000Z" }],
    },
    {
      ...ok,
      id: "d",
      citations: [
        {
          url: "https://example.org/third-party",
          quote: "third-party text",
          retrievedAt: when,
        },
      ],
    },
    {
      ...ok,
      id: "e",
      citations: [
        {
          url: "https://openai.com/news/rss.xml",
          quote: "feed-only claim",
          retrievedAt: when,
        },
      ],
    },
    {
      ...ok,
      id: "f",
      citations: [{ url, quote: "unavailable bytes", retrievedAt: when }],
    },
  ]);
  expect(result.map((r) => r.status)).toEqual([
    "contradicted",
    "pending",
    "pending",
    "pending",
    "pending",
    "pending",
    "pending",
  ]);
});

test("a research verdict on a new provider receipt exposes stable IDs for unresolved factual statements", async () => {
  const text = "¿Se ofrecían   ocho plazas el día del anuncio?";
  const evaluate = createEvaluator(
    async (_model, _effort, body) => {
      expect(String(body.instructions)).toContain("pendingStatements");
      return response({
        accepted: false,
        feedback: "Falta acreditar las plazas.",
        pendingStatements: [text, text.replace(/\s+/g, " ")],
      });
    },
    "owner",
    "bot",
  );
  const result = await evaluate(
    {
      id: "research",
      role: "researcher",
      status: "reviewing",
      attempt: 1,
      objective: "Investigar la vista previa",
      acceptance: ["Verifica las plazas"],
      dependsOn: [],
      checkpoint: {
        input: [],
        steps: 1,
        calls: [
          {
            id: "receipt",
            name: "vertex_grounded_research",
            args: {},
            state: "completed",
            result: JSON.stringify({ researchEvidence: evidence }),
          },
        ],
      },
    },
    { text: "Síntesis", evidence: [], artifacts: [] },
    signal,
  );
  expect(result.pendingClaims).toEqual(identifyPendingClaims([text]));
  expect(result.pendingClaims?.[0]?.id).toMatch(/^claim-[0-9a-f]{24}$/);
});

test("long lists are sent in disjoint batches, with the complete source text available each time", async () => {
  const claims = Array.from({ length: 24 }, (_, i) => ({
    id: `c${i}`,
    statement: `Ejemplo ${i}`,
  }));
  const sent: string[] = [];
  let calls = 0;
  const evaluate = createPendingClaimEvaluator(
    async (_model, _effort, body) => {
      const payload = JSON.parse(String(body.input));
      calls++;
      expect(payload.pages[0].passages[0].text).toBe(quote);
      sent.push(...payload.claims.map((c: PendingClaim) => c.id));
      return response({
        findings: payload.claims.map((c: PendingClaim) => ({
          id: c.id,
          status: "pending",
          reason: "Falta prueba.",
          citations: [],
        })),
      });
    },
    "owner",
    "bot",
  );
  expect((await evaluate(claims, evidence, signal)).length).toBe(24);
  expect(calls).toBeGreaterThan(1);
  expect(sent).toEqual(claims.map((c) => c.id));
});
test("a large new research receipt exposes page offsets into the complete immutable record", async () => {
  const pages: ResearchEvidence["pages"] = Array.from(
    { length: 12 },
    (_, pi) => ({
      status: "read",
      requestedUrl: url,
      directUrl: url,
      retrievedAt: when,
      links: [{ url, title: "large discovery list".repeat(200) }],
      passages: Array.from({ length: 12 }, (_, j) => ({
        text: `🚀 Page ${pi} passage ${j} ${"sample ".repeat(32)}`,
      })),
    }),
  );
  const raw = JSON.stringify({ researchEvidence: { ...evidence, pages } });
  const checkpoint = {
    input: [],
    steps: 1,
    calls: [
      {
        id: "record",
        name: "vertex_grounded_research",
        args: {},
        state: "completed" as const,
        result: raw,
      },
    ],
  };
  const evaluate = createEvaluator(
    async (_model, _effort, request) => {
      const result = JSON.parse(
        JSON.parse(String(request.input)).observedToolResults[0].result,
      );
      expect(result.projected).toBe(true);
      expect(result.pages[11].passages).toHaveLength(2);
      expect(result.pages[11].passageCount).toBe(12);
      expect(
        [...raw]
          .slice(result.pages[11].passageOffset)
          .join("")
          .startsWith(JSON.stringify(pages[11]!.passages)),
      ).toBe(true);
      expect(JSON.stringify(result)).not.toContain("large discovery list");
      expect((request.tools as { name: string }[]).map((t) => t.name)).toEqual([
        "read_observation",
      ]);
      return response({
        accepted: true,
        feedback: "ok",
        pendingStatements: [],
      });
    },
    "owner",
    "bot",
  );
  await evaluate(
    {
      id: "r",
      role: "researcher",
      status: "reviewing",
      attempt: 1,
      objective: "Prueba",
      acceptance: ["Prueba"],
      dependsOn: [],
      checkpoint,
    },
    { text: "Prueba", evidence: [], artifacts: [] },
    signal,
  );
  expect(checkpoint.calls[0]!.result).toBe(raw);
});
