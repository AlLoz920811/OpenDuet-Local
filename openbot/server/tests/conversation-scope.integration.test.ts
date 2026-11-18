import { expect, test } from "bun:test";
import type { Message, RunAgentInput } from "@ag-ui/client";
import { LLMock } from "@copilotkit/aimock";
import { z } from "zod";
import { buildAgents } from "../src/copilot";
import {
  conversationScope,
  scopedTools,
  withChatCalendar,
} from "../src/agents/conversation-scope";

const seed =
  "Hagamos una revisión de un proyecto ficticio llamado Faro. Tenemos 24 pedidos, de los cuales 18 se entregaron a tiempo.";
const followup =
  "¿Cuántos pedidos de Faro llegaron tarde? Responde solo con la cifra.";
const user = (content: string): Message => ({
  id: crypto.randomUUID(),
  role: "user",
  content,
});
const input = (...messages: Message[]): RunAgentInput => ({
  messages,
  threadId: "isolated-faro",
  runId: "local",
  tools: [],
  context: [],
  state: {},
});
const granted = [
  "microsoft-outlook/outlook_list_messages",
  "google-drive/search_files",
  "google-drive/update_sheet_range",
  "google-drive/read_sheet_range",
  "exa/web_search_exa",
  "bot/run_multi_agent_workflow",
].map((ref) => ({
  ref,
  name: ref.replace(/[/-]/g, "_"),
  description: "Synthetic capability",
  parameters: z.object({}),
  execute: async () => {
    throw new Error("Unexpected side effect");
  },
}));

test("a cloned real chat agent sends Faro history, user instructions and clock, and exposes no tool or memory on the follow-up", async () => {
  const mock = new LLMock();
  const prior = process.env.OPENAI_BASE_URL;
  let memoryReads = 0;
  let handoffs = 0;
  try {
    process.env.OPENAI_BASE_URL = await mock.start();
    mock.onMessage(/.*/, { content: "6" });
    const agents = await buildAgents(
      [
        {
          id: "openduet",
          type: "built_in",
          name: "OpenDuet",
          systemPrompt: "Keep the tenant instructions.",
        },
      ],
      { provider: "openai", defaultModel: "gpt-4o-mini" },
      "local-fixture",
      undefined,
      async () => granted,
      undefined,
      "Unused operational catalog ".repeat(4000),
      undefined,
      undefined,
      undefined,
      async () => {
        handoffs++;
        return [];
      },
      async () => "Reply in the user's language.",
      { kind: "person" },
      undefined,
      undefined,
      undefined,
      async () => {
        memoryReads++;
        return "Private saved memory";
      },
    );
    const agent = agents.openduet.clone();
    const oldTool: Message = {
      id: "past-call",
      role: "assistant",
      toolCalls: [
        {
          id: "past",
          type: "function",
          function: { name: granted[0].name, arguments: "{}" },
        },
      ],
    };
    agent.setMessages([
      user(seed),
      { id: "initial", role: "assistant", content: "El 75 % llegó a tiempo." },
      oldTool,
      {
        id: "past-output",
        role: "tool",
        toolCallId: "past",
        content: "PRIVATE_FIXTURE_BODY",
      },
      user(followup),
    ]);
    await agent.runAgent({
      context: [
        {
          description: "OpenDuet channel",
          value: "Keep channel instructions.",
        },
        {
          description: "A2UI render tool usage guide — fixture",
          value: "Heavy UI fixture ".repeat(3000),
        },
        {
          description: "OpenBot personal memory",
          value: "Stale private memory",
        },
      ],
      tools: [
        {
          name: "frontend_open_mailbox",
          description: "Test only",
          parameters: { type: "object" },
        },
      ],
    });
    expect(mock.getRequests()).toHaveLength(1);
    const body = JSON.stringify(mock.getRequests()[0].body);
    for (const expected of [
      seed,
      followup,
      "75 %",
      "Keep the tenant",
      "Keep channel",
      "Reply in the user's language",
      "OpenDuet turn calendar",
    ])
      expect(body).toContain(expected);
    for (const denied of [
      "PRIVATE_FIXTURE_BODY",
      "AGUISendState",
      "open_mailbox",
      "Heavy UI fixture",
      "Unused operational catalog",
      "Private saved memory",
      "Stale private memory",
      ...granted.map((tool) => tool.name),
    ])
      expect(body).not.toContain(denied);
    expect(agent.messages.some((message) => message.id === "past-output")).toBe(
      true,
    );
    expect(agent.messages.at(-1)).toMatchObject({
      role: "assistant",
      content: "6",
    });
    expect([handoffs, memoryReads]).toEqual([0, 0]);
  } finally {
    if (prior === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = prior;
    await mock.stop();
  }
});

test("a mixed exercise gives only the specifically requested existing grants; direct examples never inherit model or UI requests", () => {
  const scope = (...texts: string[]) =>
    conversationScope(input(...texts.map(user)));
  expect([...scope(seed, followup)!]).toEqual([]);
  expect([
    ...scope(
      seed,
      "Escribe un asunto de correo para informar ese resultado, sin enviar nada.",
    )!,
  ]).toEqual([]);
  expect([...scope("Calcula el 18 de 24.")!]).toEqual([]);
  expect([
    ...scope(seed, "Explica cómo funcionaría «busca en mi Gmail».")!,
  ]).toEqual([]);
  const mixed = scope(
    seed,
    "Crea una tabla con los datos del chat en Google Sheets, sin abrir Outlook.",
  );
  expect(scopedTools(granted, mixed!).map((tool) => tool.ref)).toEqual([
    "google-drive/update_sheet_range",
    "google-drive/read_sheet_range",
  ]);
  expect(
    scopedTools(
      granted,
      scope("Busca en Internet, sin consultar mis cuentas.")!,
    ).map((tool) => tool.ref),
  ).toEqual(["exa/web_search_exa"]);
  expect(
    scope("Busca mis correos de Outlook y calcula cuántos son."),
  ).toBeNull();
  expect(scope(seed, "Cambio de tema. Abre el repositorio real.")).toBeNull();
  expect(
    conversationScope({
      ...input(user(seed)),
      resume: [{ interruptId: "existing", payload: {} }],
    }),
  ).toEqual(new Set());
  expect(scope("¿Qué fecha es hoy?")).toEqual(new Set());
  expect(scope("Translate into French: Hello, neighbor.")).toEqual(new Set());
});

test("restricted public search reaches the independent researcher with only the person's public question", async () => {
  const mock = new LLMock();
  const prior = process.env.OPENAI_BASE_URL;
  const question = "Busca en Internet información pública sobre los frailecillos";
  const submitted: unknown[] = [];
  const inputs: RunAgentInput[] = [];
  try {
    process.env.OPENAI_BASE_URL = await mock.start();
    let step = 0;
    mock.onMessage(/.*/, () => ++step === 1 ? {toolCalls:[{name:"research_public_question",arguments:"{}"}]} : {content:"Se revisaron las fuentes."});
    const agents = await buildAgents(
      [{id:"openduet", type:"built_in", name:"OpenDuet",systemPrompt:"Respond."}],
      {provider:"openai",defaultModel:"gpt-4o-mini"}, "local-fixture", undefined, async () => granted, undefined, undefined, undefined, undefined, undefined,
      async (_id, incoming) => {
        inputs.push(incoming);
        return [{...granted[5], execute: async (args) => { submitted.push(args); return "Public fixture result."; }}];
      },
    );
    const agent = agents.openduet.clone();
    agent.setMessages([user("PRIVATE_SYNTHETIC_PREVIOUS_DETAIL"),user(`${question}, sin consultar mis cuentas.`)]);
    await agent.runAgent();
    expect(submitted).toEqual([{objective:question,tasks:[{
      id:"research",role:"researcher",objective:question,acceptance:["Answer the public question using verifiable public sources."],dependsOn:[],requiredTools:["googleSearch"],
    }]}]);
    expect(inputs).toHaveLength(1);
    expect(inputs[0].messages.map((message) => message.content)).toEqual([question]);
    const modelCall = JSON.stringify(mock.getRequests()[0].body);
    expect(modelCall).toContain("research_public_question");
    for (const forbidden of ["run_multi_agent_workflow","outlook_list_messages","exa_web_search_exa","AGUISendState"]) expect(modelCall).not.toContain(forbidden);
  } finally {
    if (prior === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = prior;
    await mock.stop();
  }
});

test("relative dates use the local civil day even when UTC has crossed midnight", () => {
  const current = withChatCalendar(
    input(user("¿Qué fecha es hoy?")),
    new Date("2026-11-18T02:00:00Z"),
    "America/Mexico_City",
  );
  expect(current.context[0].value).toContain(
    "Local date: 2026-11-17. Time zone: America/Mexico_City.",
  );
  expect(current.context[0].value).toContain("2026-11-18T02:00:00.000Z");
});
