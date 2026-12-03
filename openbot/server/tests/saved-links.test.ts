import { expect, test } from "bun:test";
import type { RunAgentInput } from "@ag-ui/client";
import { createActorAgentResolver } from "../src/agents/agent-resolver";
import {
  extractSavedLinks,
  formatSavedLinks,
  savedLinkQuery,
} from "../src/openduet/saved-links";

const question = "¿Cuál es la liga de la app de calculadora que hicimos?";
const input = (content = question): RunAgentInput => ({
  messages: [{ id: "question", role: "user", content }],
  threadId: "new-thread",
  runId: "trial",
  tools: [],
  context: [],
  state: {},
});
const first =
  "/api/computers/openduet/files/download?path=PROJECTS%2Fopenduet-calculadora-prueba%2Findex.html";
const second =
  "/api/computers/openduet/files/download?path=PROJECTS%2FCALCULADORA%2Findex.html";
const reply = (id: string, content: string) => ({
  id,
  role: "assistant",
  content,
});

test("remembered link lookups match the title and project and disambiguate versions", () => {
  const query = savedLinkQuery(input());
  expect(query).toEqual(["calculadora"]);
  expect(
    savedLinkQuery(
      input("Dame la liga de la calculadora y después modifícala"),
    ),
  ).toBeUndefined();
  expect(
    savedLinkQuery(input("¿Cuál es la URL para crear una calculadora?")),
  ).toBeUndefined();
  const links = extractSavedLinks(
    [
      reply("p", `[Descargar la calculadora HTML](${first})`),
      reply("q", `[Calculadora del proyecto](${second})`),
      reply("duplicate", `[Descargar la calculadora HTML](${first})`),
    ],
    "openduet",
  );
  expect(links).toHaveLength(2);
  const answer = formatSavedLinks(query!, [{ channelId: "source", links }]);
  expect(answer).toContain(first);
  expect(answer).toContain(second);
  expect(answer).toContain("/channel/source");
  expect(
    formatSavedLinks(["desconocido"], [{ channelId: "source", links }]),
  ).toBeUndefined();
});

test("the index ignores other speakers, unsafe URLs, private tokens and in-progress tool messages", () => {
  expect(
    extractSavedLinks(
      [
        { id: "u", role: "user", content: `[Calculadora](${first})` },
        { ...reply("tooling", `[Calculadora](${first})`), toolCalls: [{}] },
        reply(
          "inject",
          [
            "[a](javascript:alert)",
            "[b](//example.org)",
            "[c](https://example.org/?access_token=private)",
            "[d](/api/computers/otro/files/download?path=p)",
            "[e](https://user:password@example.org/private)",
          ].join(" "),
        ),
      ],
      "openduet",
    ),
  ).toEqual([]);
});

test("the regular chat returns a recalled link without running model, selector or memory", async () => {
  const seen: string[] = [];
  const resolver = createActorAgentResolver({
    loadAgents: async () => [
      {
        id: "openduet",
        type: "built_in",
        name: "OpenDuet",
        systemPrompt: "Use the agent.",
      },
    ],
    model: { provider: "openai", defaultModel: "unused" },
    resolveModelApiKey: async () => null,
    loadPersonalMemoryForActor: () => async () => {
      seen.push("memory");
      return "";
    },
    recallSavedLinkForActor: (actor) => async (botId, ask) => {
      expect(savedLinkQuery(ask)).toEqual(["calculadora"]);
      seen.push(`${actor.id}/${botId}`);
      return `[Calculadora](${first})`;
    },
  });
  const agent = await resolver.resolveAgentForActor(
    { id: "alice", role: "user" },
    "openduet",
  );
  agent.threadId = "new-thread";
  agent.addMessage(input().messages[0]);
  await agent.runAgent();
  expect(seen).toEqual(["alice/openduet"]);
  expect(agent.messages.at(-1)?.content).toBe(`[Calculadora](${first})`);
});
