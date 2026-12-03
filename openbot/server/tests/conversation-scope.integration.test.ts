import { expect, test } from "bun:test";
import type { Message, RunAgentInput } from "@ag-ui/client";
import { LLMock } from "@copilotkit/aimock";
import { z } from "zod";
import { createHash } from "node:crypto";
import { createActorAgentResolver } from "../src/agents/agent-resolver";
import { buildAgents, directImageRequest } from "../src/copilot";
import { quickChatReply } from "../src/agents/quick-chat";
import { frameTaskInput } from "@openbot/shared/task-brief";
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

test("a simple image request delegates once to the artist and delivers the result in chat", async () => {
  for (const text of ["Describe esta imagen", "No generes una imagen", "Genera una imagen y luego un video", "Crea una imagen con un presupuesto de 2 créditos"])
    expect(directImageRequest(text)).toBe(false);
  const mock = new LLMock();
  const prior = process.env.OPENAI_BASE_URL;
  const name = "run_multi_agent_workflow";
  const plans:unknown[]=[];
  let personalMemoryReads = 0;
  const steps: string[]=[];
  const workflowId = crypto.randomUUID();
  const expectedAction = {workflowId, taskId:"creative_image", callId:"submit-image"};
  const answer="Terminé de generar la imagen. [Ver imagen](/api/image-fixture.png)";
  try {
    process.env.OPENAI_BASE_URL = await mock.start();
    mock.onMessage(/.*/, () => plans.length ? {content:answer} : {toolCalls:[{name,arguments:"{}"}]});
    const args: Parameters<typeof buildAgents>=[
      [{id:"openduet",type:"built_in",name:"OpenDuet",systemPrompt:"Responde en español."}],
      {provider:"openai",defaultModel:"gpt-4o-mini"}, "local-fixture",
    ];
    args[16] = async () => { personalMemoryReads++; return ""; };
    args[10]=async()=>[{name,ref:"bot/"+name,description:"Coordinator",parameters:z.object({}),execute:async plan=>{
      plans.push(plan);
      steps.push("start");
      return JSON.stringify({id:workflowId,status:"waiting",tasks:[{id:"creative_image",pendingAction:[{callId:"submit-image"}]}]});
    }}, {
      name:"perform_workflow_action", ref:"bot/perform_workflow_action", description:"Controlled action",
      parameters:z.strictObject({workflowId:z.string().uuid(),taskId:z.string(),callId:z.string()}),
      execute:async received=>{
        expect(received).toEqual(expectedAction);
        steps.push("perform");
        return JSON.stringify({workflowId,taskId:"creative_image",completed:true,next:"resume_multi_agent_workflow"});
      },
    }, {
      name:"resume_multi_agent_workflow", ref:"bot/resume_multi_agent_workflow", description:"Resume verified workflow",
      parameters:z.strictObject({workflowId:z.string().uuid()}),
      execute:async received=>{
        expect(received).toEqual({workflowId});
        steps.push("resume");
        return JSON.stringify({id:workflowId,status:"completed",tasks:[{id:"creative_image"}],delivery:{phase:"completed",text:answer}});
      },
    }];
    const agents = await buildAgents(...args);
    const agent = agents.openduet.clone();
    const prompt = "Genera una sola imagen cuadrada de un pequeño robot de cerámica azul que riega un girasol amarillo con una regadera roja. El girasol está a la izquierda y el robot a la derecha. Iluminación suave de estudio, fondo crema liso, estilo de animación 3D, sin texto.";
    agent.addMessage(user(prompt));
    await agent.runAgent();
    expect(plans).toHaveLength(1);
    expect(steps).toEqual(["start", "perform", "resume"]);
    expect(personalMemoryReads).toBe(0);
    expect(plans[0]).toMatchObject({objective:prompt,tasks:[{id:"creative_image",role:"artista",objective:prompt}]});
    expect(agent.messages.at(-1)).toMatchObject({role:"assistant",content:answer});
    expect(mock.getRequests()).toHaveLength(0);
  } finally { await mock.stop(); if (prior === undefined) delete process.env.OPENAI_BASE_URL; else process.env.OPENAI_BASE_URL = prior; }
});

test("greetings never discard a task, explicit skill, attachment or continuation", () => {
  const model = { provider: "openai" as const, defaultModel: "unused" };
  for (const words of [
    "Hola OpenDuet, ¿cómo estáis? Calcula 17 + 26.",
    "Hola, ¿cómo está el proyecto?",
    "¡Buenos días!\nRevisa mis pendientes.",
    "Hola OpenDuet /agenda",
    "Hola, ¿todo bien con el despliegue?",
  ]) expect(quickChatReply(input(user(words)), model)).toBeUndefined();
  const greeting = input(user("hola Open Duet"));
  expect(quickChatReply({
    ...greeting, context: [{ description: "Selected skill slugs", value: '["agenda"]' }],
  }, model)).toBeUndefined();
  expect(quickChatReply(input({
    id: "attachment", role: "user", content: [{ type: "text", text: "hola" }, { type: "binary", mimeType: "image/png", data: "AA==" }],
  }), model)).toBeUndefined();
  expect(quickChatReply({ ...greeting, resume: [{ interruptId: "held", payload: true }] }, model)).toBeUndefined();
});

test("the auxiliary naming run answers locally only for an isolated greeting", () => {
  const model = { provider: "openai" as const, defaultModel: "unused" };
  const naming = (transcript: string): RunAgentInput => input(
    { id: "title-instructions", role: "system", content: "You generate short, specific conversation titles.\nReturn JSON only." },
    user(`Conversation:\n\n${transcript}\n\nGenerate a short title for the conversation above. Return JSON only in this exact shape: {"title":"..."}. Do not answer the conversation.`),
  );
  const reply = '{"title":"Saludo inicial"}';
  expect(quickChatReply(naming("user: hola open duet como estais"), model)).toBe(reply);
  expect(quickChatReply(naming('user: [{"type":"text","text":"¡Hola!"}]'), model)).toBe(reply);
  expect(quickChatReply(naming("user: enlista a tus agentes subordinados que tienes"), model))
    .toBe('{"title":"Agentes especialistas"}');
  expect(quickChatReply(naming("user: hola, calcula 8 + 2"), model)).toBeUndefined();
  expect(quickChatReply(naming("user: hola\nassistant: resume el informe"), model)).toBeUndefined();
});

test("the orchestrator answers the wrapped specialist list locally and respects delegation availability", async () => {
  const mock = new LLMock();
  const prior = process.env.OPENAI_BASE_URL;
  let eligible = true;
  try {
    process.env.OPENAI_BASE_URL = await mock.start();
    mock.onMessage(/.*/, { content: "Unexpected model call" });
    const resolver = createActorAgentResolver({
      loadAgents: async () => [{ id: "openduet", type: "built_in", name: "OpenDuet", systemPrompt: "Respond." }],
      model: { provider: "openai", defaultModel: "gpt-4o-mini" },
      resolveModelApiKey: async () => "fixture",
      handoffForActor: () => async () => eligible ? [granted.at(-1)!] : [],
    });
    const actor = { id: "catalog-reader", role: "user" as const };
    const prompt = "enlista a tus agentes subordinados que tienes";
    const agent = await resolver.resolveAgentForActor(actor, "openduet");
    agent.setMessages([user(frameTaskInput(prompt, { id: crypto.randomUUID(), text: prompt }))]);
    await agent.runAgent();
    const answer = String(agent.messages.at(-1)?.content);
    expect(answer).toContain("Investigador");
    expect(answer).toContain("Agente Visual");
    expect(answer).not.toContain("Evaluador");
    eligible = false;
    const unavailable = await resolver.resolveAgentForActor(actor, "openduet");
    unavailable.setMessages([user(prompt)]);
    await unavailable.runAgent();
    expect(unavailable.messages.at(-1)?.content).toBe("La delegación a especialistas no está habilitada en este chat.");
    expect(mock.getRequests()).toHaveLength(0);
  } finally {
    if (prior === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = prior;
    await mock.stop();
  }
});

test("direct chat saves quick replies without calling a model, selector, memory, or handoff", async () => {
  const mock = new LLMock();
  const prior = process.env.OPENAI_BASE_URL;
  const calls: string[] = [];
  try {
    process.env.OPENAI_BASE_URL = await mock.start();
    mock.onMessage(/.*/, { content: "Respuesta de prueba." });
    const agents = await buildAgents(
      [
        {
          id: "openduet",
          type: "built_in",
          name: "OpenDuet",
          systemPrompt: "Reply in the user's language.",
        },
      ],
      { provider: "openai", defaultModel: "gpt-4o-mini" },
      "local-fixture",
      undefined,
      async () => granted,
      undefined,
      undefined,
      undefined,
      {
        floor: 0,
        loadSkills: async () => [
          {
            slug: "office",
            title: "Office",
            summary: "Office tools",
            tools: [granted[0].ref],
          },
        ],
        choose: async () => {
          calls.push("selector");
          return "[]";
        },
      },
      undefined,
      async () => {
        calls.push("handoff");
        return [];
      },
      undefined,
      { kind: "person" },
      undefined,
      undefined,
      undefined,
      async () => {
        calls.push("memory");
        return "";
      },
    );
    const agent = agents.openduet.clone();
    const examples = [
      ["¡Hola!", "¡Hola! ¿En qué te ayudo?"],
      ["hola open duet como estais", "¡Hola! Todo bien por aquí. ¿En qué te ayudo?"],
      ["¡Buenos días, OpenDuet! ¿Cómo estás?", "¡Hola! Todo bien por aquí. ¿En qué te ayudo?"],
      ["¿Qué tal, Open Duet?", "¡Hola! Todo bien por aquí. ¿En qué te ayudo?"],
      [
        "que modelo estas usando",
        "El modelo configurado para responder en este chat es gpt-4o-mini.",
      ],
      ["Muchas gracias.", "¡De nada!"],
      ["Thank you", "You're welcome!"],
    ] as const;
    for (const [prompt, expected] of examples) {
      agent.addMessage(user(prompt));
      await agent.runAgent();
      expect(agent.messages.at(-1)).toMatchObject({
        role: "assistant",
        content: expected,
      });
    }
    expect(agent.messages).toHaveLength(examples.length * 2);
    expect(mock.getRequests()).toHaveLength(0);
    expect(calls).toEqual([]);

    agent.addMessage(
      user(
        "Redacta una frase con esta información: 18 de 24 pedidos llegaron a tiempo.",
      ),
    );
    await agent.runAgent();
    expect(mock.getRequests()).toHaveLength(1);
    expect(JSON.stringify(mock.getRequests()[0].body)).not.toContain(
      granted[0].name,
    );
    expect(calls).toEqual([]);

    agent.addMessage(user("Hola OpenDuet, ¿cómo estáis? Revisa mi correo."));
    await agent.runAgent();
    expect(mock.getRequests()).toHaveLength(2);
    expect(calls).toEqual(["memory", "selector", "handoff"]);
  } finally {
    if (prior === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = prior;
    await mock.stop();
  }
});

test("the built-in chat admits a short follow-up after a large saved tool call", async () => {
  const mock = new LLMock();
  const prior = process.env.OPENAI_BASE_URL;
  try {
    process.env.OPENAI_BASE_URL = await mock.start();
    mock.onMessage(/.*/, { content: "La revisión sigue pendiente." });
    const agents = await buildAgents(
      [{ id: "openduet", type: "built_in", name: "OpenDuet", systemPrompt: "Answer." }],
      { provider: "openai", defaultModel: "gpt-4o-mini" },
      "local-fixture",
    );
    const agent = agents.openduet.clone();
    const guide = { name: "computer_project_instructions", id: "guide" };
    const listing = { name: "computer_list_files", id: "listing" };
    const calls: Message = {
      id: "saved-calls", role: "assistant",
      toolCalls: [guide, listing].map(({ name, id }) => ({
        id, type: "function", function: { name, arguments: "{}" },
      })),
    };
    const large = "x".repeat(105_000) + "exact saved tail";
    agent.setMessages([
      user("Se acordó revisar el informe. Mantén el correo en solo lectura."),
      calls,
      { id: "guide-result", role: "tool", toolCallId: guide.id, content: '{"revision":"kept","files":[]}' },
      { id: "listing-result", role: "tool", toolCallId: listing.id, content: large },
      user("¿Qué quedó pendiente en el informe anterior?"),
    ]);
    await agent.runAgent();
    expect(agent.messages.at(-1)?.content).toBe("La revisión sigue pendiente.");
    expect(agent.messages.find((message) => message.id === "listing-result")?.content).toBe(large);
    const requests = mock.getRequests();
    expect(requests).toHaveLength(1);
    const modelRequest = JSON.stringify(requests[0]?.body);
    expect(modelRequest).toContain("kept");
    expect(modelRequest).toContain("read_saved_context");
    expect(modelRequest).not.toContain("exact saved tail");
  } finally {
    if (prior === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = prior;
    await mock.stop();
  }
});

test("a live tool step keeps a large receipt and reads its tail without executing the source twice", async () => {
  const mock = new LLMock();
  const prior = process.env.OPENAI_BASE_URL;
  const previousRpm = process.env.OPENDUET_OPENAI_RPM;
  const prefix = "ñ".repeat(65_000);
  const tail = "🚀 Resultado autorizado: 42";
  const fullResult = prefix + tail;
  const source = "read_fixture_receipt";
  let executions = 0;
  let step = 0;

  try {
    process.env.OPENAI_BASE_URL = await mock.start();
    // This loopback fixture tests pagination; quota pacing is covered by model-budget tests.
    process.env.OPENDUET_OPENAI_RPM = "600";
    mock.onMessage(/.*/, (request) => {
      step++;
      if (step === 1)
        return { toolCalls: [{ name: source, arguments: "{}" }] };
      if (step === 2) {
        const body = JSON.stringify(request);
        const reference = body.match(/result:([\w-]+)/)?.[0];
        if (!reference) throw new Error("The receipt reached the model without a saved reference.");
        return { toolCalls: [{
          name: "read_saved_context",
          arguments: JSON.stringify({ reference, offset: 65_000 }),
        }] };
      }
      return {
        content: JSON.stringify(request).includes(tail)
          ? "El valor comprobado es 42."
          : "Falta el final del recibo.",
      };
    });

    const agents = await buildAgents(
      [{ id: "fixture-context", type: "built_in", name: "Fixture", systemPrompt: "Use the authorized source and report the final value." }],
      { provider: "openai", defaultModel: "gpt-4o-mini" },
      "local-fixture",
      undefined,
      async () => [{
        ref: "fixture/read_receipt",
        name: source,
        description: "Read a synthetic receipt that contains a number at the end.",
        parameters: z.strictObject({}),
        execute: async () => {
          executions++;
          return fullResult;
        },
      }],
    );
    const agent = agents["fixture-context"].clone();
    agent.addMessage(user("Comprueba el valor al final del recibo."));
    await agent.runAgent();
    const requests = mock.getRequests();
    expect(executions).toBe(1);
    expect(requests).toHaveLength(3);
    expect(JSON.stringify(requests[1]?.body)).not.toContain(tail);
    expect(JSON.stringify(requests[2]?.body)).toContain(tail);
    const stored = agent.messages.filter((message) => message.role === "tool");
    expect(stored.some(({ content }) =>
      content === fullResult || content === JSON.stringify(fullResult),
    )).toBe(true);
    expect(agent.messages.at(-1)?.content).toBe("El valor comprobado es 42.");
  } finally {
    if (prior === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = prior;
    if (previousRpm === undefined) delete process.env.OPENDUET_OPENAI_RPM;
    else process.env.OPENDUET_OPENAI_RPM = previousRpm;
    await mock.stop();
  }
});

test("a matched project memory answers directly before any tool selection", async () => {
  const mock = new LLMock();
  const prior = process.env.OPENAI_BASE_URL;
  const question = "¿Qué decisiones y pendientes tenemos en SOMMER?";
  const projectFacts =
    "Microsoft Agent Framework; validar el flujo de QR a cocina.";
  const projectReads: string[] = [];
  try {
    process.env.OPENAI_BASE_URL = await mock.start();
    mock.onMessage(/.*/, { content: projectFacts });
    const agents = await buildAgents(
      [
        {
          id: "openduet",
          type: "built_in",
          name: "OpenDuet",
          systemPrompt: "Answer.",
        },
      ],
      { provider: "openai", defaultModel: "gpt-4o-mini" },
      "local-fixture",
      undefined,
      async () => granted,
      undefined,
      "Operational guidance",
      undefined,
      undefined,
      undefined,
      async () => {
        throw new Error("Project recall must not delegate.");
      },
      undefined,
      { kind: "person" },
      undefined,
      undefined,
      undefined,
      undefined,
      {
        remember: async () => undefined,
        recall: async (botId) => {
          projectReads.push(botId);
          return projectFacts;
        },
      },
    );
    const agent = agents.openduet.clone();
    agent.setMessages([user(question)]);
    await agent.runAgent({
      tools: [
        {
          name: "frontend_workspace",
          description: "Test",
          parameters: { type: "object" },
        },
      ],
    });
    expect(projectReads).toEqual(["openduet"]);
    expect(mock.getRequests()).toHaveLength(1);
    const request = JSON.stringify(mock.getRequests()[0].body);
    expect(request).toContain(question);
    expect(request).toContain(projectFacts);
    expect(request).not.toContain("frontend_workspace");
    expect(request).not.toContain("Operational guidance");
    for (const tool of granted) expect(request).not.toContain(tool.name);
    expect(agent.messages.at(-1)?.content).toBe(projectFacts);
  } finally {
    if (prior === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = prior;
    await mock.stop();
  }
});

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
  const question =
    "Busca en Internet información pública sobre los frailecillos";
  const submitted: unknown[] = [];
  const inputs: RunAgentInput[] = [];
  try {
    process.env.OPENAI_BASE_URL = await mock.start();
    let step = 0;
    mock.onMessage(/.*/, () =>
      ++step === 1
        ? { toolCalls: [{ name: "research_public_question", arguments: "{}" }] }
        : { content: "Se revisaron las fuentes." },
    );
    const agents = await buildAgents(
      [
        {
          id: "openduet",
          type: "built_in",
          name: "OpenDuet",
          systemPrompt: "Respond.",
        },
      ],
      { provider: "openai", defaultModel: "gpt-4o-mini" },
      "local-fixture",
      undefined,
      async () => granted,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      async (_id, incoming) => {
        inputs.push(incoming);
        return [
          {
            ...granted[5],
            execute: async (args) => {
              submitted.push(args);
              return "Public fixture result.";
            },
          },
        ];
      },
    );
    const agent = agents.openduet.clone();
    agent.setMessages([
      user("PRIVATE_SYNTHETIC_PREVIOUS_DETAIL"),
      user(`${question}, sin consultar mis cuentas.`),
    ]);
    await agent.runAgent();
    expect(submitted).toEqual([
      {
        objective: question,
        tasks: [
          {
            id: "research",
            role: "researcher",
            objective: question,
            acceptance: [
              "Answer the public question using verifiable public sources.",
            ],
            dependsOn: [],
            requiredTools: ["googleSearch"],
          },
        ],
      },
    ]);
    expect(inputs).toHaveLength(1);
    expect(inputs[0].messages.map((message) => message.content)).toEqual([
      question,
    ]);
    const modelCall = JSON.stringify(mock.getRequests()[0].body);
    expect(modelCall).toContain("research_public_question");
    for (const forbidden of [
      "run_multi_agent_workflow",
      "outlook_list_messages",
      "exa_web_search_exa",
      "AGUISendState",
    ])
      expect(modelCall).not.toContain(forbidden);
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

test("a fresh client verifies a persisted tool receipt only within the current actor and chat", async () => {
  const original = "Comprobación 🌎 ".repeat(1500);
  const received: string[][] = [];
  const resolver = createActorAgentResolver({
    model: { provider: "openai", defaultModel: "fixture" },
    loadAgents: async () => [{ id: "openduet", name: "OpenDuet", type: "built_in", systemPrompt: "Answer." }],
    resolveModelApiKey: async () => null,
    readChatReceiptForActor: actor => async (botId, threadId, callId) => {
      received.push([actor.id, botId, threadId, callId]);
      return actor.id === "fixture-owner" && threadId === "stored" && callId === "receipt" ? original : undefined;
    },
  });
  for (const threadId of ["stored", "another"]) {
    const agent = (await resolver.resolveAgentForActor({ id: "fixture-owner", role: "user" }, "openduet")).clone();
    agent.threadId = threadId;
    agent.setMessages([user("Verifica la integridad SHA-256 de result:receipt.")]);
    await agent.runAgent();
    const content = agent.messages.at(-1)?.content;
    if (threadId === "stored") expect(content).toContain(createHash("sha256").update(original).digest("hex"));
    else expect(content).toContain("No encontré");
    expect(agent.messages.filter(message => message.role === "tool")).toHaveLength(1);
  }
  expect(received).toEqual(["stored", "another"].map(thread => ["fixture-owner", "openduet", thread, "receipt"]));
});
