import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type {
  AgentModelsReport,
  WorkflowDetail,
  WorkflowSummary,
} from "@openbot/shared/multiagent-observability";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { AgentsPage } from "@/components/agents/agents-page";
import {
  ActivityList,
  AgentCatalog,
  WorkflowInspection,
} from "@/components/agents/agents-panel";
import {
  agentModelsQuery,
  agentRunQuery,
  agentRunsQuery,
} from "@/lib/agents/observability-queries";
import { Route } from "@/routes/_authed/_app/agents/index";

beforeAll(() => GlobalRegistrator.register({ url: "http://localhost/" }));
afterEach(cleanup);
afterAll(() => GlobalRegistrator.unregister());

const runs: WorkflowSummary[] = [
  {
    id: "synthetic-flow",
    botId: "synthetic-bot",
    objective: "Prueba de observabilidad",
    status: "running",
    createdAt: "2026-11-09T12:00:00Z",
    updatedAt: "2026-11-09T12:01:00Z",
    tasks: [
      {
        id: "design",
        role: "architect",
        objective: "Diseñar",
        status: "running",
        attempt: 1,
        dependsOn: [],
        model: "actual-test-model",
      },
      {
        id: "build",
        role: "developer",
        objective: "Implementar",
        status: "pending",
        attempt: 0,
        dependsOn: ["design"],
      },
    ],
  },
];
const report: AgentModelsReport = {
  agents: Object.fromEntries(
    [
      "orchestrator",
      "architect",
      "developer",
      "researcher",
      "geospatial",
      "azure",
      "operator",
      "visual",
      "memory",
      "productivity",
      "evaluator",
    ].map((role) => [role, { model: `configured-${role}`, effort: "medium" }]),
  ) as AgentModelsReport["agents"],
  models: [
    {
      model: "configured-architect",
      status: "ready",
      checkedAt: "2026-11-09T12:00:00Z",
    },
  ],
  checking: false,
};

test("filters and expanded workflow survive refresh; blockers precede running and history", () => {
  const blocked = {
    ...runs[0]!,
    id: "blocked",
    objective: "Requiere aprobación",
    status: "waiting" as const,
  };
  const history = {
    ...runs[0]!,
    id: "history",
    objective: "Trabajo anterior",
    status: "completed" as const,
  };
  const items = [history, ...runs, blocked];
  const view = render(
    <ActivityList
      runs={items}
      renderDetail={(run) => <p>Detalle {run.id}</p>}
    />,
  );
  expect(
    view.getAllByRole("article").map((item) => item.getAttribute("aria-label")),
  ).toEqual([
    "Requiere aprobación",
    "Prueba de observabilidad",
    "Trabajo anterior",
  ]);
  fireEvent.click(view.getByRole("button", { name: "En curso 2" }));
  fireEvent.click(
    within(
      view.getByRole("article", { name: "Prueba de observabilidad" }),
    ).getByRole("button"),
  );
  view.rerender(
    <ActivityList
      runs={items.map((run) => ({ ...run, updatedAt: "2026-11-09T12:02:00Z" }))}
      renderDetail={(run) => <p>Detalle {run.id}</p>}
    />,
  );
  expect(
    view
      .getByRole("button", { name: "En curso 2" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(view.getByText("Detalle synthetic-flow")).toBeTruthy();
  expect(view.queryByRole("article", { name: "Trabajo anterior" })).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Requieren atención 1" }));
  expect(view.getAllByRole("article")).toHaveLength(1);
});

test("catalog renders all eleven agent roles and separates activity from historical readiness", () => {
  const view = render(
    <AgentCatalog
      report={report}
      runs={runs}
      stale={false}
      activityUnknown={false}
    />,
  );
  expect(view.getAllByRole("heading", { level: 3 })).toHaveLength(11);
  expect(view.getByRole("heading", { name: "Azure", level: 3 })).toBeTruthy();
  expect(view.getByText("configured-memory")).toBeTruthy();
  expect(view.getByText("configured-geospatial")).toBeTruthy();
  expect(view.getByRole("heading", { name: "Geoespacial" })).toBeTruthy();
  expect(view.getByText("1 en ejecución")).toBeTruthy();
  expect(view.getByText("Verificado en la última comprobación.")).toBeTruthy();
  view.rerender(
    <AgentCatalog
      report={report}
      runs={runs}
      stale={true}
      activityUnknown={true}
    />,
  );
  expect(view.queryByText("1 en ejecución")).toBeNull();
  expect(view.getAllByText("Actividad sin datos actuales")).toHaveLength(11);
});

test("Motion Creative API roles render their models, effort, skills and gated tools", () => {
  const motion = [
    "director",
    "guionista",
    "artista",
    "modelador",
    "animador",
    "optimizador",
    "programador",
    "disenador",
    "auditor",
    "publicador",
    "auxiliar",
  ] as const;
  const current: AgentModelsReport = {
    ...report,
    agents: {
      ...report.agents,
      ...Object.fromEntries(
        motion.map((role) => [
          role,
          {
            model: `model-${role}`,
            effort: role === "programador" ? "xhigh" : "high",
          },
        ]),
      ),
    },
    skillAssignments: {
      guionista: [
        { slug: "cinematic-storyboard", title: "Guion cinematográfico" },
      ],
    },
    profiles: [
      {
        role: "modelador",
        displayName: "Modelador",
        model: "model-modelador",
        effort: "high",
        purpose: "Build a scene",
        skills: [
          { slug: "blender-motion-graphics", title: "Blender Motion Graphics" },
        ],
        missingSkills: ["missing-fixture"],
        tools: [
          { name: "computer_run_command" },
          {
            name: "mcp__blender-local__create_scene",
            ref: "blender-local/create_scene",
          },
        ],
        toolStatus: "grant_snapshot_execution_still_gated",
        limitations: [],
        requiredCapabilities: [
          {
            capability: "blender",
            nativeConnector: "granted_requires_status_check",
            alternative: "Check installation",
          },
        ],
      },
    ],
  };
  const view = render(
    <AgentCatalog
      report={current}
      runs={[]}
      stale={false}
      activityUnknown={false}
    />,
  );
  expect(view.getAllByRole("heading", { level: 3 })).toHaveLength(22);
  expect(view.getByRole("heading", { name: "Diseñador" })).toBeTruthy();
  expect(view.getByRole("heading", { name: "Auxiliar" })).toBeTruthy();
  expect(view.getByText("model-programador")).toBeTruthy();
  expect(view.getByText(/Razonamiento: extra alto/)).toBeTruthy();
  const modelador = view
    .getByRole("heading", { name: "Modelador" })
    .closest("[data-agent-role]")!;
  const configuration = within(modelador as HTMLElement)
    .getByText("Configuración y verificación")
    .closest("details")!;
  configuration.open = true;
  const tools = within(modelador as HTMLElement)
    .getByText("2 herramientas del perfil")
    .closest("details")!;
  tools.open = true;
  expect(
    within(tools).getByRole("list", { name: "Herramientas de Modelador" }),
  ).toBeTruthy();
  expect(within(tools).getByText("blender-local/create_scene")).toBeTruthy();
  expect(
    within(tools).getByText(/la ejecución requiere permisos y disponibilidad/),
  ).toBeTruthy();
  expect(view.getByText("Guion cinematográfico")).toBeTruthy();
  expect(
    view.getByText(/Skills pendientes de asignar: missing-fixture/),
  ).toBeTruthy();
  expect(
    view.getByText(/Blender: concedido; falta comprobar disponibilidad/),
  ).toBeTruthy();
  expect(view.queryByText("undefined")).toBeNull();
});

test("Motion Creative workflow dependencies and future role labels never crash inspection", () => {
  const run: WorkflowSummary = {
    ...runs[0]!,
    id: "motion-fixture",
    tasks: [
      {
        id: "model",
        role: "modelador",
        objective: "Escena",
        status: "running",
        dependsOn: [],
        attempt: 1,
      },
      {
        id: "animate",
        role: "animador",
        objective: "Transición",
        status: "pending",
        dependsOn: ["model"],
        attempt: 0,
      },
      {
        id: "future",
        role: "future-motion" as TaskRole,
        objective: "Perfil nuevo",
        status: "pending",
        dependsOn: ["animate"],
        attempt: 0,
      },
    ],
  };
  const cache = new QueryClient();
  cache.setQueryDefaults(["agent-observability"], { enabled: false });
  const view = render(
    <QueryClientProvider client={cache}>
      <WorkflowInspection run={run} report={report} now={Date.now()} />
    </QueryClientProvider>,
  );
  expect(view.getByRole("heading", { name: "Modelador" })).toBeTruthy();
  expect(view.getByRole("heading", { name: "Animador" })).toBeTruthy();
  expect(view.getByText("Espera a: Modelador.")).toBeTruthy();
  expect(view.getByRole("heading", { name: "future-motion" })).toBeTruthy();
  cache.clear();
});
type TaskRole = WorkflowSummary["tasks"][number]["role"];

test("detail shows real model, dependency, approval and evaluated result; disclosure persists", () => {
  const run = structuredClone(runs[0]!);
  run.tasks[0]!.status = "waiting";
  run.tasks[0]!.pendingAction = [{ callId: "call-test", tool: "run_command" }];
  const detail: WorkflowDetail = {
    ...run,
    tasks: run.tasks.map((task) => ({
      ...task,
      acceptance: ["Prueba verificable"],
      outcome: {
        text: "Resultado sintético",
        evidence: ["Prueba aprobada"],
        artifacts: [],
      },
      verdict: { accepted: true, feedback: "Criterio satisfecho" },
    })),
    events: [],
  };
  const cache = new QueryClient();
  cache.setQueryDefaults(["agent-observability"], { enabled: false });
  cache.setQueryData(agentRunQuery(run.id).queryKey, detail);
  const view = render(
    <QueryClientProvider client={cache}>
      <WorkflowInspection run={run} report={report} now={Date.now()} />
    </QueryClientProvider>,
  );
  expect(view.getByText("actual-test-model")).toBeTruthy();
  expect(view.getByText("Espera a: Arquitectura.")).toBeTruthy();
  expect(
    view.getAllByText(/Aprobación pendiente: run_command/).length,
  ).toBeGreaterThan(0);
  expect(view.getAllByText("Resultado provisional").length).toBeGreaterThan(0);
  const disclosure = view
    .getAllByText("Ver resultado y criterios")[0]!
    .closest("details")!;
  disclosure.open = true;
  view.rerender(
    <QueryClientProvider client={cache}>
      <WorkflowInspection
        run={{ ...run, updatedAt: "2026-11-09T12:02:00Z" }}
        report={report}
        now={Date.now()}
      />
    </QueryClientProvider>,
  );
  expect(
    view.getAllByText("Ver resultado y criterios")[0]!.closest("details")!.open,
  ).toBe(true);
  cache.clear();
});

test("empty state does not invent tasks", () => {
  const view = render(<ActivityList runs={[]} renderDetail={() => null} />);
  expect(view.getByText("Aún no hay tareas delegadas.")).toBeTruthy();
  expect(view.queryByRole("article")).toBeNull();
});

test("the reason for an approval block is visible before opening the workflow", () => {
  const run = structuredClone(runs[0]!);
  run.status = "waiting";
  run.tasks[1]!.status = "waiting";
  run.tasks[1]!.pendingAction = [{ callId: "test", tool: "run_command" }];
  const view = render(
    <ActivityList runs={[run]} renderDetail={() => <p>Detalle abierto</p>} />,
  );
  const summary = within(view.getByRole("article")).getByRole("button");
  expect(summary.getAttribute("aria-expanded")).toBe("false");
  expect(summary.textContent).toContain("Aprobación pendiente: run_command");
  expect(view.queryByText("Detalle abierto")).toBeNull();
});

test("a failed refresh keeps the previous activity but marks it stale and offers retry", async () => {
  const cache = new QueryClient();
  cache.setQueryDefaults(["agent-observability"], {
    enabled: false,
    retry: false,
  });
  cache.setQueryData(
    agentRunsQuery().queryKey,
    runs.map((run) => ({
      ...run,
      events: [],
      tasks: run.tasks.map((task) => ({
        ...task,
        acceptance: ["Prueba sintética"],
      })),
    })),
  );
  cache.setQueryData(agentModelsQuery().queryKey, report);
  await cache
    .fetchQuery({
      queryKey: agentRunsQuery().queryKey,
      queryFn: () => Promise.reject(new Error("Synthetic offline")),
      staleTime: 0,
      retry: false,
    })
    .catch(() => undefined);
  const view = render(
    <QueryClientProvider client={cache}>
      <AgentsPage />
    </QueryClientProvider>,
  );
  expect(view.getByRole("alert").textContent).toContain(
    "No se pudo actualizar la actividad",
  );
  expect(view.getByText("Actividad sin actualizar")).toBeTruthy();
  expect(
    view.getByRole("article", { name: "Prueba de observabilidad" }),
  ).toBeTruthy();
  expect(view.getAllByText("Actividad sin datos actuales")).toHaveLength(11);
  expect(view.getByRole("button", { name: "Actualizar" })).toBeTruthy();
  expect(view.queryByText("Conectado · Actualiza cada 2 s")).toBeNull();
  cache.clear();
});

test("plain agents route is observability while old deep links still redirect", () => {
  const beforeLoad = Route.options.beforeLoad as (context: {
    search: { new?: boolean; agent?: string };
  }) => unknown;
  expect(beforeLoad({ search: {} })).toBeUndefined();
  expect(() => beforeLoad({ search: { agent: "saved-bot" } })).toThrow();
  expect(() => beforeLoad({ search: { new: true } })).toThrow();
});

test("queries only read the authenticated API; running model comes from the event, never evaluator event", async () => {
  const oldFetch = globalThis.fetch;
  const paths: string[] = [];
  globalThis.fetch = (async (
    input: string | URL | Request,
    init?: RequestInit,
  ) => {
    const path = String(input);
    paths.push(path);
    expect(init?.method ?? "GET").toBe("GET");
    return Response.json(
      path.endsWith("models")
        ? report
        : {
            runs: [
              {
                ...runs[0],
                events: [
                  {
                    type: "agent.started",
                    taskId: "design",
                    model: "actual-model",
                    at: "now",
                  },
                  {
                    type: "evaluation.accepted",
                    taskId: "design",
                    model: "evaluator-model",
                    at: "later",
                  },
                ],
              },
            ],
          },
    );
  }) as typeof fetch;
  const cache = new QueryClient();
  try {
    const query = agentRunsQuery();
    const raw = await cache.fetchQuery(query);
    expect(query.select!(raw).at(0)?.tasks[0]?.model).toBe("actual-model");
    await cache.fetchQuery(agentModelsQuery());
    expect(paths).toEqual(["/api/multi-agent", "/api/multi-agent/models"]);
  } finally {
    globalThis.fetch = oldFetch;
    cache.clear();
  }
});
