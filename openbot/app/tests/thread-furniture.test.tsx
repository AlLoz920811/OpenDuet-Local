import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import type { Message } from "@ag-ui/core";
import { frameTaskInput, frameTaskReply } from "@openbot/shared/task-brief";
import { SERVICE_PAYMENT_NOTICE } from "@openbot/shared/service-payment";
import { CopilotKitContext } from "@copilotkit/react-core/v2/context";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { MessageScroller, MessageScrollerContent, MessageScrollerProvider, MessageScrollerViewport } from "@/components/ui/message-scroller";
import { PersonalBoard, usePersonalBoard } from "@/components/shell/personal-board";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { ChatTaskNumber } from "@/components/channels/chat-task-label";
import { ConversationTimeline, JobTimeline, PersonalTimeline, TimelineOutlet } from "@/components/channels/conversation-timeline";
import { AgentProgressBubble } from "@/components/channels/agent-work-progress";
import { AgentReply } from "@/components/channels/agent-reply";
import { ConversationProvider } from "@/lib/copilot/conversation";
import { ToolRenderBoundary } from "@/components/channels/tool-boundary";
import { ToolLine } from "@/components/channels/tool-line";
import { ToolInvocation, type InvocationState } from "@/components/channels/tool-invocation";
import { withoutWorkflowReferences } from "@/components/channels/workflow-display";
import { chatServiceLanguage, chatToolAction, chatToolPlan } from "@/lib/plugins/chat-activity";
import { settleReactWork } from "./settle-react-work";

/**
 * No "is AI and can make mistakes" line under the thread: OpenDuet leaves it
 * out on purpose.
 */

let realFetch: typeof fetch;
beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  realFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    Response.json({ enabled: true, requests: [], questions: [] })) as never;
});
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = realFetch;
  GlobalRegistrator.unregister();
});

const noRenderers = {
  copilotkit: { renderToolCalls: [], subscribe: () => ({ unsubscribe() {} }) },
  executingToolCallIds: new Set<string>(),
} as never;

function draw(messages: Message[], busy = false) {
  const client = new QueryClient();
  return render(<ChatTranscript busy={busy} messages={messages} />, {
    wrapper: ({ children }) => (
      <CopilotKitContext.Provider value={noRenderers}>
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      </CopilotKitContext.Provider>
    ),
  });
}

const asked: Message = {
  id: "u1",
  role: "user",
  content: "Anything from Priya?",
};

test("parallel transcripts append in arrival order, update streamed replies in place and restore their order", async () => {
  const cacheKey = "test:interleaved-dialogue";
  localStorage.removeItem(cacheKey);
  const client = new QueryClient();
  let timeline = new ConversationTimeline(cacheKey);
  const jobs: { id: string; created: number; messages: Message[] }[] = [];
  const add = (id: string) => jobs.push({ id, created: Date.now(),
    messages: [{ id: id + "-question", role: "user", content: "Pregunta " + id }] });
  const reply = (id: string, text: string) => jobs.find(job => job.id === id)!.messages.push({
    id: id + "-answer", role: "assistant", content: text,
  });
  function drawBoard() {
    return <CopilotKitContext.Provider value={noRenderers}><QueryClientProvider client={client}>
      <MessageScrollerProvider><MessageScroller><MessageScrollerViewport><MessageScrollerContent>
        <PersonalTimeline.Provider value={timeline}>
          <div hidden>{jobs.map((job, index) => <JobTimeline.Provider key={job.id} value={{ ...job, live: true, title: job.id }}>
            <ChatTaskNumber.Provider value={jobs.length > 1 ? index + 1 : null}>
              <ChatTranscript embedded busy messages={job.messages} />
            </ChatTaskNumber.Provider>
          </JobTimeline.Provider>)}</div>
          <TimelineOutlet timeline={timeline} scrollTarget="" clear={() => {}} />
        </PersonalTimeline.Provider>
      </MessageScrollerContent></MessageScrollerViewport></MessageScroller></MessageScrollerProvider>
    </QueryClientProvider></CopilotKitContext.Provider>;
  }
  add("A");
  const view = render(drawBoard());
  const order = () => [...view.container.querySelectorAll<HTMLElement>("[data-timeline-job]")]
    .filter(row => row.querySelector('[aria-label="Tu mensaje"], [data-chat-agent]') && /Pregunta|Respuesta/.test(row.textContent ?? ""))
    .map(row => row.dataset.timelineJob);
  expect(order()).toEqual(["A"]);
  add("B"); view.rerender(drawBoard());
  reply("B", "Respuesta inicial B"); view.rerender(drawBoard());
  const partial = view.getByText("Respuesta inicial B").closest("[data-timeline-job]");
  add("C"); view.rerender(drawBoard());
  reply("A", "Respuesta A"); view.rerender(drawBoard());
  reply("C", "Respuesta C"); view.rerender(drawBoard());
  jobs[1].messages[1] = { id: "B-answer", role: "assistant", content: "Respuesta completa B" };
  view.rerender(drawBoard());
  expect(order()).toEqual(["A", "B", "B", "C", "A", "C"]);
  expect(view.getByText("Respuesta completa B").closest("[data-timeline-job]")).toBe(partial);
  expect(partial?.textContent).toContain("#Tarea 2");
  await Promise.resolve();
  timeline = new ConversationTimeline(cacheKey);
  view.rerender(drawBoard());
  expect(order()).toEqual(["A", "B", "B", "C", "A", "C"]);
  jobs.splice(1, 1); view.rerender(drawBoard());
  expect(order()).toEqual(["A", "C", "A", "C"]);

  // One workflow keeps running while a different job answers. The specialist's
  // result belongs at the end even though its delegation card appeared earlier.
  const workflowId = "a1cb6155-a5af-4e80-9e8e-f59761853572";
  const activityKey = ["conversation-workflow-activity", "workflow", workflowId];
  const task = { id: "script", role: "guionista", started: true, objective: "", requiredTools: [],
    status: "running", calls: [{ id: "read1", name: "computer_read_file", state: "executing" }] };
  client.setQueryData(activityKey, { id: workflowId, status: "running", tasks: [task] });
  jobs[0].messages.push({ id: "delegate-A", role: "assistant", toolCalls: [{ id: "call-A", type: "function",
    function: { name: "run_multi_agent_workflow", arguments: JSON.stringify({ workflowId }) } }] });
  view.rerender(drawBoard());
  const plan = await view.findByText("Voy a preparar el guion.");
  const tool = view.container.querySelector('[data-timeline-job="A"] [data-tool-actor="guionista"]');
  expect(tool).not.toBeNull();
  jobs[1].messages.push({ id: "c-second", role: "assistant", content: "Segunda respuesta C" });
  view.rerender(drawBoard());
  const second = view.getByText("Segunda respuesta C");
  client.setQueryData(activityKey, { id: workflowId, status: "completed", tasks: [{ ...task,
    status: "completed", evaluation: "accepted", calls: [{ ...task.calls[0], state: "completed" }] }] });
  const done = await view.findByText("Entregué mi parte para que el orquestador pueda revisarla.");
  expect(plan.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(second.compareDocumentPosition(done) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(view.container.querySelector('[data-timeline-job="A"] [data-tool-actor="guionista"]')).toBe(tool);
  expect(done.closest("[data-timeline-job]")?.getAttribute("data-timeline-job")).toBe("A");

  const attachment = "/api/attachments/6271a231-774f-8b77-8958-066f9bf1e8f8";
  const mediaJob = {
    id: "creative_image", role: "artista", started: true, objective: "", requiredTools: [],
    status: "running",
    calls: [{ id: "submit", name: "mcp__higgsfield__generate_image", state: "executing", media: { kind: "image", assets: [] } }],
  };
  client.setQueryData(activityKey, { id: workflowId, status: "running", tasks: [mediaJob] });
  const generating = await view.findByText("Generando imagen");
  const preview = generating.closest("figure")!;
  const renderCall = view.container.querySelector('[data-timeline-job="A"] [data-tool-actor="artista"]')!;
  jobs[1].messages.push({ id: "c-third", role: "assistant", content: "Otra respuesta C" });
  view.rerender(drawBoard());
  const unrelated = view.getByText("Otra respuesta C");
  expect(preview.compareDocumentPosition(unrelated) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  const verifyCall = { id: "attachment", name: "save_generated_image", state: "executing" };
  const checking = { ...mediaJob, calls: [...mediaJob.calls, verifyCall] };
  client.setQueryData(activityKey, { id: workflowId, status: "running", tasks: [checking] });
  const checkingLabel = await view.findByText("Comprobando la imagen");
  expect(checkingLabel.closest("figure")).toBe(preview);
  expect(unrelated.compareDocumentPosition(checkingLabel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

  jobs[0].messages.push({
    id: "image-answer-A", role: "assistant",
    content: "Terminé la imagen.\n\n![Imagen generada](" + attachment + ")\n\n[Abrir imagen](" + attachment + ")",
  });
  view.rerender(drawBoard());
  client.setQueryData(activityKey, { id: workflowId, status: "completed", tasks: [{ ...checking,
    status: "completed", evaluation: "accepted", resultSummary: "Terminé la imagen. [Ver imagen](" + attachment + ")",
  }] });
  const ready = await view.findByText("Generación terminada");
  const evaluator = view.getByText("Comprobé el resultado y lo devolví al orquestador.");
  const conclusion = view.getByText("Terminé la imagen.");
  expect(evaluator.compareDocumentPosition(conclusion) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(conclusion.compareDocumentPosition(ready) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(ready.closest("figure")).toBe(preview);
  expect(view.container.querySelector('[data-timeline-job="A"] [data-tool-actor="artista"]')).toBe(renderCall);
  expect(view.container.querySelectorAll('[data-timeline-job="A"] img')).toHaveLength(1);
  expect(conclusion.closest("[data-timeline-job]")?.querySelectorAll("a")).toHaveLength(1);
});

test("chat identifies specialists above their bubbles and reuses the role color for direct replies", () => {
  const view = render(<ConversationProvider ask={() => {}} authorRole="disenador" authorName="Diseñador">
    <AgentProgressBubble role="guionista">Preparo una frase.</AgentProgressBubble>
    <AgentReply text="Elijo dos colores." />
  </ConversationProvider>);
  const bubbles = [...view.container.querySelectorAll<HTMLElement>("[data-chat-agent]")];
  expect(bubbles.map(bubble => bubble.dataset.chatAgent)).toEqual(["guionista", "disenador"]);
  expect(bubbles.map(bubble => bubble.firstElementChild?.textContent)).toEqual(["Guionista", "Diseñador"]);
  for (const bubble of bubbles) {
    expect(bubble.firstElementChild?.nextElementSibling?.getAttribute("data-slot")).toBe("bubble-content");
    expect(bubble.querySelector("[data-agent-color]")).toBeNull();
  }
  for (const prop of ["--agent-color", "--agent-color-dark"]) {
    const colors = bubbles.map(bubble => bubble.style.getPropertyValue(prop));
    expect(colors.every(Boolean)).toBe(true);
    expect(new Set(colors).size).toBe(2);
  }
});

test("user and orchestrator bubbles omit the visible speaker heading", () => {
  const entry = draw([asked]).getByRole("group", {name: "Tu mensaje"});
  expect(entry.querySelector('[data-slot="chat-speaker"]')).toBeNull();
  expect(entry.textContent).toContain(asked.content as string);
  const view = render(<ConversationProvider ask={() => {}} authorRole="orchestrator" authorName="Orquestador">
    <AgentProgressBubble>Reviso los datos.</AgentProgressBubble>
    <AgentReply text="Terminé la revisión." />
  </ConversationProvider>);
  expect(view.container.querySelectorAll('[data-chat-agent="orchestrator"]')).toHaveLength(2);
  expect(view.container.querySelector('[data-slot="chat-speaker"]')).toBeNull();
});
test("overlapping jobs label each bubble and tool with the current task number", () => {
  const row = (number: number | null) => (
    <ChatTaskNumber.Provider value={number}>
      <AgentProgressBubble>Reviso el encargo.</AgentProgressBubble>
      <AgentProgressBubble role="guionista">Preparo el texto.</AgentProgressBubble>
      <ToolInvocation name="computer_read_file" state="completed" role="guionista" />
    </ChatTaskNumber.Provider>
  );
  const view = render(row(2));
  expect(view.container.querySelector('[data-slot="bubble-content"] [data-slot="chat-speaker"]')?.textContent).toBe("#Tarea 2");
  expect(view.getAllByText("@Tarea 2 · Guionista")).toHaveLength(2);
  expect(view.container.querySelector("[data-tool-actor]")?.textContent).toContain("@Tarea 2 · Guionista");
  view.rerender(row(1));
  expect(view.container.textContent).not.toContain("Tarea 2");
  expect(view.getByText("#Tarea 1")).toBeDefined();
  view.rerender(row(null));
  expect(view.container.textContent).not.toMatch(/[#@]Tarea/);
  expect(view.getAllByText("Guionista", { exact: true })).toHaveLength(2);
});

test("the banner follows concurrent open jobs, including a confirmed deletion still draining", () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  const key = ["personal-board", "openduet"];
  const first = { id: "a", title: "Primer trabajo", prompt: "Primero", phase: "running", intent: "run", number: 1 };
  const second = { ...first, id: "b", title: "Segundo trabajo", number: 2 };
  const history = { ...first, id: "old", phase: "completed", labeled: true };
  function Banner() { return <>{usePersonalBoard()?.banner}</>; }
  client.setQueryData(key, [history, first]);
  const board = () => <QueryClientProvider client={client}>
    <PersonalBoard bot="openduet" channelId="prueba"><Banner /></PersonalBoard>
  </QueryClientProvider>;
  const view = render(board());
  const banner = () => view.queryByLabelText("Trabajos en curso");
  expect(banner()).toBeNull();
  const third = { ...second, id: "c", title: "Tercer trabajo", number: 3 };
  client.setQueryData(key, [history, first, second, third]);
  view.rerender(board());
  expect(view.getAllByRole("button", { name: /^Mostrar tarea/ })).toHaveLength(3);
  expect(view.getAllByRole("button", { name: /^Pausar tarea/ })).toHaveLength(1);
  fireEvent.click(view.getByRole("button", { name: /^Mostrar tarea 3/ }));
  expect(view.getByRole("button", { name: "Eliminar tarea 3" })).toBeDefined();
  for (const end of [{phase: "completed"}, {phase: "failed"}, {intent: "delete"}, {phase: "deleted"}]) {
    client.setQueryData(key, [history, first, second]);
    view.rerender(board());
    expect(banner()).not.toBeNull();
    expect(view.getAllByRole("button", { name: /^Mostrar tarea/ })).toHaveLength(2);
    client.setQueryData(key, [history, first, { ...second, ...end }]);
    view.rerender(board());
    expect(banner()).toBeNull();
  }
  view.unmount();
  client.clear();
});

test("the main chat suggests a follow-up only for a submitted turn with a final answer", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  const key = ["personal-board", "openduet"];
  const previous = {
    id: "older", title: "Revisar correos", prompt: "Revisa mis correos.", answer: "Listo.",
    created: "2026-12-01T00:00:00Z", admission: "100", thread: "previous",
    phase: "completed", intent: "run", number: 1,
  };
  const latest = {
    ...previous, id: "latest", title: "Calcular", prompt: "Calcula 37 × 12.", answer: null,
    created: "2026-12-02T00:00:00Z", admission: "200", thread: "latest",
  };
  function Suggestion() {
    return <output aria-label="Sugerencia contextual">{usePersonalBoard()?.suggestion}</output>;
  }
  const tree = () => <QueryClientProvider client={client}>
    <PersonalBoard channelId="test-suggestion-home" bot="openduet"><Suggestion /></PersonalBoard>
  </QueryClientProvider>;
  client.setQueryData(key, []);
  const view = render(tree());
  const read = () => view.getByLabelText("Sugerencia contextual").textContent;
  const set = async (rows: object[], expected: string) => {
    client.setQueryData(key, rows);
    view.rerender(tree());
    await waitFor(() => expect(read()).toBe(expected));
  };
  try {
    expect(read()).toBe("");
    for (const phase of ["queued", "running", "paused", "input"]) {
      await set([previous, { ...latest, phase, answer: "Texto parcial de la tarea." }], "");
    }
    await set([previous, latest], "");
    await set([previous, { ...latest, answer: "37 × 12 = 444." }],
      "¿Cómo puedo comprobar por otro método que 37 × 12 da 444?");
    // A follow-up on an older chat is newer than a previously created, answered chat.
    await set([{ ...previous, admission: "300", phase: "running" }, { ...latest, answer: "37 × 12 = 444." }], "");
    await set([{ ...previous, admission: "300" }, { ...latest, answer: "37 × 12 = 444." }],
      "¿Qué correos necesitan respuesta primero y qué borrador me propones para el más urgente?");
  } finally {
    view.unmount();
    client.clear();
  }
});

test("a failed job shows the persisted payment notice as one orchestrator reply", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  const thread = "payment-test-thread";
  const history = ["personal-job-history", thread, "failed"];
  client.setQueryData(["personal-board", "openduet"], [{
    id: "payment-test-job", title: "Probar conversación", prompt: "Hola", channel: "payment-test-channel",
    thread, phase: "failed", intent: "run", number: 1, created: "2026-12-01T00:00:00Z",
    answer: SERVICE_PAYMENT_NOTICE,
  }]);
  client.setQueryData(history, []);
  function Transcript() {
    const board = usePersonalBoard();
    return <MessageScrollerProvider autoScroll>
      <MessageScroller><MessageScrollerViewport>
        <MessageScrollerContent>{board?.transcripts}</MessageScrollerContent>
      </MessageScrollerViewport></MessageScroller>
    </MessageScrollerProvider>;
  }
  const tree = () => <CopilotKitContext.Provider value={noRenderers}>
    <QueryClientProvider client={client}>
      <PersonalBoard channelId="payment-test-home" bot="openduet"><Transcript /></PersonalBoard>
    </QueryClientProvider>
  </CopilotKitContext.Provider>;
  const view = render(tree());
  try {
    const message = await view.findByText(SERVICE_PAYMENT_NOTICE);
    expect(message.closest('[data-chat-agent="orchestrator"][data-agent-final]')).not.toBeNull();
    expect(view.queryByText("No pudo terminar")).toBeNull();
    client.setQueryData(history, [{ id: "saved-answer", role: "assistant", content: SERVICE_PAYMENT_NOTICE }]);
    view.rerender(tree());
    expect(view.getAllByText(SERVICE_PAYMENT_NOTICE)).toHaveLength(1);
  } finally {
    view.unmount();
    client.clear();
  }
});

test("submitting from earlier in the main chat reveals the end including its composer clearance", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false } } });
  client.setQueryData(["personal-board", "scroll-test"], []);
  function Thread() {
    const board = usePersonalBoard()!;
    return <>
      <MessageScrollerProvider autoScroll>
        <MessageScroller><MessageScrollerViewport>
          <MessageScrollerContent>{board.transcripts}</MessageScrollerContent>
        </MessageScrollerViewport></MessageScroller>
      </MessageScrollerProvider>
      <button onClick={() => void board.send({ text: "/estado", agentId: null, commandIds: [], attachments: [], isEmpty: false })}>Consultar</button>
    </>;
  }
  const fetchBefore = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({ result: { answer: "Sin tareas activas." } })) as unknown as typeof fetch;
  const view = render(<QueryClientProvider client={client}>
    <PersonalBoard channelId="scroll-test" bot="scroll-test"><Thread /></PersonalBoard>
  </QueryClientProvider>);
  try {
    const viewport = view.getByRole("region", { name: "Mensajes" });
    Object.defineProperties(viewport, { scrollHeight: { value: 2400 }, clientHeight: { value: 600 } });
    viewport.scrollTop = 200;
    fireEvent.click(view.getByText("Consultar"));
    await view.findByText("Sin tareas activas.");
    await waitFor(() => expect(viewport.scrollTop).toBe(1800));
  } finally {
    view.unmount();
    globalThis.fetch = fetchBefore;
    client.clear();
  }
});

test("replacing a job in the main timeline cannot reanchor a historical question", () => {
  const client = new QueryClient();
  const timeline = (job: string) => (
    <CopilotKitContext.Provider value={noRenderers}>
      <QueryClientProvider client={client}>
        <ChatTranscript messages={[asked]} tail={<div key={job}>{job}</div>} />
      </QueryClientProvider>
    </CopilotKitContext.Provider>
  );
  const view = render(timeline("Anterior"));
  view.rerender(timeline("Reciente"));
  expect(view.getByText("Reciente")).toBeDefined();
  expect(view.container.querySelector('[data-scroll-anchor="true"]')).toBeNull();
  view.unmount();
  client.clear();
});

test("a delegated tool keeps its caller's palette as its status changes", () => {
  const activity = (state: InvocationState) => (
    <ConversationProvider ask={() => {}} authorRole="operator">
      <ToolInvocation name="computer_project_instructions" state={state} role="developer" />
      <ToolInvocation name="computer_run_command" state="completed" />
      <ToolLine label="Ejecutar un comando" />
    </ConversationProvider>
  );
  const view = render(activity("executing"));
  const entries = [...view.container.querySelectorAll<HTMLElement>("[data-tool-actor]")];
  expect(entries.map(row => row.dataset.toolActor)).toEqual(["developer", "operator", "operator"]);
  expect(entries[0]?.dataset.chatAgent).toBe("developer");
  expect(entries[0]?.textContent).toContain("Ok, voy a usar la herramienta «Lector de instrucciones del proyecto».");
  for (const variable of ["--agent-color", "--agent-color-dark"]) {
    const [delegated, direct, receipt] = entries.map(row => row.style.getPropertyValue(variable));
    expect(delegated).toBeTruthy();
    expect(direct).not.toBe(delegated);
    expect(receipt).toBe(direct);
  }
  view.rerender(activity("completed"));
  expect(view.container.querySelector('[data-tool-actor="developer"]')).toBe(entries[0]!);
  expect(entries[0]?.textContent).toContain("¡Listo! Terminé de usar la herramienta «Lector de instrucciones del proyecto».");
  view.rerender(activity("failed"));
  const failed = view.container.querySelector('[data-tool-state="failed"]');
  expect(failed).toBe(entries[0]!);
  expect(failed?.getAttribute("data-tool-actor")).toBe("developer");
});

const searching: Message = {
  id: "a1",
  role: "assistant",
  content: "",
  toolCalls: [
    {
      id: "t1",
      type: "function",
      function: {
        name: "mcp__google-workspace__gmail_search_messages",
        arguments: "{}",
      },
    },
  ],
};
const answer: Message = {
  id: "a2",
  role: "assistant",
  content: "Yes. She needs your VAT sign-off by Thursday.",
};

test("interleaves the assistant's progress and tool activity before the final answer", async () => {
  const note = "Voy a revisar el correo.";
  const view = draw([asked, { ...searching, content: "Gmail API will be used with detailed steps." }, answer]);
  fireEvent.click(view.getByRole("button", { name: "Actividad del turno" }));
  const progress = (await view.findByText(note)).closest(
    '[data-slot="agent-progress"]',
  );
  expect(view.getByText(/Aún no puedo confirmar el resultado/)).toBeDefined();
  expect(view.container.textContent).not.toContain("Gmail");
  const reply = view.getByText(answer.content as string).closest(
    '[data-slot="agent-reply"]',
  );
  if (!progress || !reply) throw new Error("Expected progress and a final reply");
  expect(
    Boolean(progress.compareDocumentPosition(reply) & Node.DOCUMENT_POSITION_FOLLOWING),
  ).toBe(true);
});

test("chat activity uses Spanish actions instead of providers or raw tool names", () => {
  expect(chatToolPlan(["mcp__google-maps__search_places", "mcp__higgsfield__generate_video"])).toBe(
    "Voy a consultar el servicio de mapas y generar videos.",
  );
  const examples = [
    ["mcp__google-workspace__calendar_create_event", "actualizar el calendario"],
    ["mcp__google-drive__update_document", "editar un documento"],
    ["mcp__microsoft-teams__send_chat_message", "enviar un mensaje"],
    ["mcp__excel-live__read_range", "consultar una hoja de cálculo"],
    ["mcp__windows-desktop__press_key", "usar el teclado"],
    ["mcp__brand_unknown__private_method", "ejecutar la acción necesaria"],
  ];
  for (const [name, label] of examples) expect(chatToolAction(name!)).toBe(label);
});

test("shows one contextual plan and one wrench row per tool across restored batches", async () => {
  const request: Message = { ...asked, content: "Crea una calculadora en HTML" };
  if (searching.role !== "assistant") throw Error("Expected an assistant fixture");
  const steps = ["load_tools", "computer_write_file", "computer_run_command"].flatMap(
    (name, index): Message[] => {
      const id = `calculator-${index}`;
      return [
        {
          id: `note-${id}`,
          role: "assistant",
          content: "I will use the API again.",
          toolCalls: [{ id, type: "function", function: { name, arguments: "{}" } }],
        },
        { id: `result-${id}`, role: "tool", toolCallId: id, content: index === 2 ? '{"ok":false,"error":"failure"}' : '{"ok":true}' },
      ];
    },
  );
  const view = draw([request, ...steps, answer]);
  fireEvent.click(view.getByRole("button", { name: "Actividad del turno" }));
  await view.findByText("Voy a preparar la calculadora y probar sus operaciones.");
  expect(view.container.querySelectorAll("[data-agent-progress]").length).toBe(1);
  expect(view.container.querySelectorAll("[data-tool-state]").length).toBe(3);
  expect(view.container.querySelectorAll(".tool-line, .text-duet-green").length).toBe(0);
  expect(view.getByText("Tuve un problema al usar la herramienta «Terminal de comandos».")).toBeTruthy();
  expect(view.queryByText(/use the API/)).toBeNull();
});

test("chat prose uses generic names and preserves source destinations and code", () => {
  const code = "`google_maps`";
  const url = "https://maps.google.com/example";
  const text = "Usaré Google Maps y Higgsfield. [Gmail](" + url + "). " + code;
  expect(chatServiceLanguage(text)).toEqual(
    "Usaré el servicio de mapas y el servicio de generación multimedia. [el servicio de correo](" + url + "). " + code,
  );
});

test("generic phrasing does not replace the Spanish verb veo", () => {
  expect(chatServiceLanguage("No veo la conversación anterior.")).toBe("No veo la conversación anterior.");
  expect(chatServiceLanguage("Usé Veo 3 para generar el video.")).toBe("Usé el servicio de generación multimedia para generar el video.");
});

test("render links and artifact paths retain their literal destinations", () => {
  const video = "/api/blender/exports/scene/job/video.mp4";
  expect(chatServiceLanguage(`Abrir Blender: [video](${video})`)).toBe(`Abrir el editor de escenas 3D: [video](${video})`);
  expect(chatServiceLanguage(`Seguimiento: ${video}`)).toBe(`Seguimiento: ${video}`);
  const local = "C:\\OpenDuet\\motion-blender\\animacion.mp4";
  expect(chatServiceLanguage(local)).toBe(local);
});

test("specialized tool renderers hide outcome receipts and keep interactive content", () => {
  const view = render(
    <ToolRenderBoundary name="run_multi_agent_workflow">
      <ToolLine label="Historial de actividad completada" />
      <ToolLine failed label="Resultado anterior" />
      <button type="button">Ver resultado</button>
    </ToolRenderBoundary>,
  );
  expect(view.queryByText("Historial de actividad completada")).toBeNull();
  expect(view.queryByText(/Resultado anterior/)).toBeNull();
  expect(view.getByRole("button", { name: "Ver resultado" })).toBeTruthy();
});

test("workflow metadata stays out of stored and streaming replies", async () => {
  const workflowId = "cfba9761-051b-4e30-8148-b140fda9c4af";
  const routineId = "d6427e71-8e51-47f9-b087-aee88acce254";
  const view = draw([
    asked,
    {
      ...answer,
      content: `Respuesta visible.\n\n**Flujo:** \`${workflowId}\`.\nID de la rutina: ${routineId}`,
    },
  ]);
  expect(await view.findByText(/Respuesta visible/)).toBeTruthy();
  expect(view.container.textContent).not.toContain(workflowId);
  expect(view.container.textContent).toContain(routineId);
  expect(withoutWorkflowReferences("Respuesta.\nFlujo: \`cfba9761-", true)).toBe("Respuesta.");
  expect(withoutWorkflowReferences(`Respuesta.\nWorkflow ID: ${workflowId}`)).toBe("Respuesta.");
});

describe("under the thread", () => {
  test("no line says the Bot is AI and can make mistakes", async () => {
    const view = draw([asked, answer]);
    await view.findByText(/She needs your VAT sign-off/);
    expect(view.queryByText(/can make mistakes/)).toBeNull();
  });
});

describe("user messages", () => {
  test("task retries keep execution outcomes without another person submission", () => {
    const words = "Friday";
    const messages: Message[] = [];
    const counts: number[] = [];
    const outcomes = [
      "Outcome A",
      "Outcome automatic",
      "Outcome retry",
      "Outcome B",
    ];
    const runs = ["accepted-a", "automatic-a", "try-again-a", "accepted-b"];
    for (const [index, run] of runs.entries()) {
      messages.push({
        id: run,
        role: "user",
        content: frameTaskInput(frameTaskReply("Move the kiln", words), {
          id: index === 3 ? "input-b" : "input-a",
          text: words,
        }),
      });
      const view = draw(messages, true);
      counts.push(view.getAllByText(words).length);
      expect(counts).toEqual([1, 1, 1, 2].slice(0, index + 1));
      expect(
        Array.from(
          view.container.querySelectorAll('[data-scroll-anchor="true"]'),
          (row) => row.getAttribute("data-message-id"),
        ),
      ).toEqual(index === 3 ? ["accepted-a", "accepted-b"] : ["accepted-a"]);
      cleanup();
      messages.push({
        id: `outcome-${run}`,
        role: "assistant",
        content: outcomes[index],
      });
    }
    expect(counts).toEqual([1, 1, 1, 2]);
    const view = draw(messages);
    expect(
      view.getAllByText(/^Outcome /).map((node) => node.textContent),
    ).toEqual(outcomes);
    expect(view.getAllByText(words)).toHaveLength(2);
  });

  test("new, answered and restored messages keep their controls without read indicators", () => {
    const assertMessage = (view: ReturnType<typeof render>) => {
      expect(view.getByRole("button", { name: "Copiar mensaje" })).toBeDefined();
      expect(view.getByRole("button", { name: "Editar mensaje" })).toBeDefined();
      expect(view.queryByText("Visto")).toBeNull();
      expect(view.container.querySelector('[data-slot="message-receipt"], .tabler-icon-checks, [title="Enviado"]')).toBeNull();
    };
    const chat = draw([asked], true);
    assertMessage(chat);
    chat.rerender(<ChatTranscript messages={[asked, answer]} />);
    assertMessage(chat);
    chat.unmount();
    assertMessage(draw([asked, answer]));
  });
});

describe("the Bot's words", () => {
  test("the user and agent share the conversation text size", async () => {
    const view = draw([asked, answer]);
    const reply = (
      await view.findByText(/She needs your VAT sign-off/)
    ).closest('[data-slot="bubble-content"]') as HTMLElement;
    const userMessage = (await view.findByText("Anything from Priya?")).closest(
      '[data-slot="bubble-content"]',
    ) as HTMLElement;
    expect(
      reply.closest('[data-slot="bubble"]')?.hasAttribute("data-reply-enter"),
    ).toBe(false);
    for (const message of [reply, userMessage]) {
      expect(message.closest("[data-chat-enter]")).toBeNull();
      expect(message.className).toContain("type-message");
      expect(message.className).not.toMatch(/\btext-sm\b|\bleading-relaxed\b/);
    }
  });

  test("a streaming reply grows in place inside a single assistant bubble", async () => {
    const first: Message = {
      id: "a3",
      role: "assistant",
      content: "Sí, Priya escribió.",
    };
    const view = draw([asked], true);
    expect(view.getByText("Anything from Priya?").closest("[data-chat-enter]")).not.toBeNull();
    view.rerender(<ChatTranscript busy messages={[asked, first]} />);
    const reply = (await view.findByText("Sí, Priya escribió.")).closest(
      '[data-slot="agent-reply"]',
    );
    expect(reply?.getAttribute("aria-busy")).toBe("true");
    const bubble = reply?.closest('[data-slot="bubble"]');
    expect(bubble?.getAttribute("data-align")).toBe("start");
    expect(bubble?.getAttribute("data-reply-enter")).toBe("true");
    expect(view.queryByText("Quiere tu firma.")).toBeNull();
    view.rerender(
      <ChatTranscript
        busy
        messages={[
          asked,
          { ...first, content: `${first.content}\n\nQuiere tu firma.` },
        ]}
      />,
    );
    expect(
      (await view.findByText("Quiere tu firma.")).closest(
        '[data-slot="agent-reply"]',
      ),
    ).toBe(reply);
    expect(reply?.querySelectorAll("p")).toHaveLength(2);
    expect(
      view.container.querySelectorAll('[data-slot="bubble"]'),
    ).toHaveLength(2);
    expect(reply?.closest('[data-slot="bubble"]')).toBe(bubble);
    expect(bubble?.getAttribute("data-reply-enter")).toBe("true");
    view.rerender(
      <ChatTranscript
        messages={[
          asked,
          { ...first, content: `${first.content}\n\nQuiere tu firma.` },
        ]}
      />,
    );
    expect(reply?.getAttribute("aria-busy")).toBeNull();
    expect(bubble?.getAttribute("data-reply-enter")).toBe("true");
  });
});
