import { expect, test } from "bun:test";
import type { TaskState } from "../src/openduet/multiagent/contracts";
import {
  candidateOfficialUrls,
  collectPendingOfficialEvidence,
} from "../src/openduet/multiagent/pending-research-sources";

test("pending review reuses official text, ignores embedded feed links and records only new page reads", async () => {
  const known = "https://openai.com/index/sample";
  const fresh = "https://help.openai.com/en/articles/sample";
  const feed = "https://openai.com/news/rss.xml";
  const evidence = {
    version: 1,
    queries: ["original search"],
    grounding: [],
    supports: [],
    pages: [
      {
        requestedUrl: known,
        directUrl: known,
        status: "read",
        retrievedAt: "2026-01-01T00:00:00Z",
        requests: [known],
        passages: [{ text: "Saved original passage." }],
        links: [{ url: feed, title: "Original sample feed" }],
      },
    ],
  };
  const task: TaskState = {
    id: "research",
    role: "researcher",
    status: "failed",
    attempt: 1,
    objective: "Sample",
    acceptance: ["Verify"],
    dependsOn: [],
    outcome: {
      text: `References: ${feed} and ${known}.`,
      evidence: [],
      artifacts: [],
    },
    checkpoint: {
      input: [],
      steps: 1,
      calls: [
        {
          id: "prior",
          name: "vertex_grounded_research",
          state: "completed",
          args: {},
          result: JSON.stringify({ researchEvidence: evidence }),
        },
      ],
    },
  };
  const urls = candidateOfficialUrls(task, [feed, fresh, known, known + "/"]);
  expect(urls).toEqual([fresh, known]);
  const reads: string[] = [];
  const request = (async (url: string) => {
    reads.push(String(url));
    return new Response(
      "<main><h1>Sample</h1><p>New official sample passage.</p></main>",
      { headers: { "content-type": "text/html" } },
    );
  }) as typeof fetch;
  const result = await collectPendingOfficialEvidence(
    task,
    urls,
    [{ id: "open", statement: "New sample passage." }],
    new AbortController().signal,
    [],
    request,
  );
  expect(reads).toEqual([fresh]);
  expect(result.queries).toEqual([]);
  expect(result.pages.find((p) => p.directUrl === known)).toMatchObject({
    reusedFromSavedEvidence: true,
    retrievedAt: "2026-01-01T00:00:00Z",
  });
  expect(
    result.pages
      .find((p) => p.directUrl === fresh)
      ?.passages.some((p) => p.text.includes("New official sample passage.")),
  ).toBe(true);
});
