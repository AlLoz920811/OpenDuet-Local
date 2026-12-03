import { expect, test } from "bun:test";
import { readScheduleFields, readWorkflowWidget } from "@openbot/shared/workflow-widgets";
import { markUntrusted } from "../src/untrusted-content";
import { type Workflow } from "../src/openduet/multiagent/contracts";
import { workflowActivity } from "../src/openduet/multiagent/routes";
import { scoutPublicSearch, verifiedScoutOpportunities } from "../src/openduet/multiagent/scout";
import { GEOSPATIAL_EVALUATION_UNAVAILABLE } from "../src/openduet/orchestration-failover";

const now = "2026-12-02T11:38:56.910Z";
const routeName = "mcp__google-routes__compute_route_with_traffic";
const routeArgs = { origin: "Centro de Querétaro", destination: "Aeropuerto Internacional de Querétaro" };
const route = {
  source: "Azure Maps", queriedAt: now, departureTime: now,
  routes: [{ durationSeconds: 1914, distanceMeters: 36510 }],
  providerAttempts: [{ provider: "Google Routes", status: "403" }],
};
const call = { id: "saved-route", name: routeName, state: "completed" as const, args: routeArgs,
  result: markUntrusted(JSON.stringify(route), "Azure Maps") };

const workflow: Workflow = {
  id: "e7dc86f6-79bc-4472-8455-2f7f2283b6c5", ownerId: "owner",
  botId: "openduet", threadId: "thread", sourceRunId: "test-turn", objective: "Consultar una ruta",
  status: "completed", createdAt: now, updatedAt: now, events: [],
  tasks: [{
    id: "route", role: "geospatial", objective: "Consultar una ruta", acceptance: ["Comprobar el proveedor"],
    dependsOn: [], attempt: 1, status: "completed", verdict: { accepted: true, feedback: "Recibo válido" },
    checkpoint: { input: [], steps: 1, calls: [call] },
  }],
};

test("renders a persisted route with its actual fallback and rejects invalid receipts", () => {
  expect(readWorkflowWidget(routeName, JSON.stringify(call.result), JSON.stringify(routeArgs))).toEqual({
    kind: "route", data: route, input: routeArgs,
  });
  expect(readWorkflowWidget(routeName, { ...route, queriedAt: "ahora" })).toBeUndefined();
  expect(readWorkflowWidget(routeName, "Refused.")).toBeUndefined();
  expect(readWorkflowWidget("unrelated_tool", route)).toBeUndefined();
  expect(workflowActivity(workflow).tasks[0]?.calls[0]?.widget).toMatchObject({ kind: "route", data: route });
  const original = workflow.tasks[0]!;
  const unavailable: Workflow = { ...workflow, status: "failed", tasks: [{ ...original,
    status: "failed", verdict: undefined, reason: GEOSPATIAL_EVALUATION_UNAVAILABLE,
    outcome: { text: "Detalle reservado", evidence: ["referencia interna"], artifacts: [] },
  }] };
  expect(workflowActivity(unavailable).tasks[0]?.calls[0]?.widget).toBeUndefined();
  expect(workflowActivity(unavailable).tasks[0]?.resultSummary).toBeUndefined();
});

test("keeps saved Terraform plan identity and separates the workflow resume from an approval", () => {
  const plan = {
    planId: "a".repeat(64), sha256: "b".repeat(64), cloud: "azure", name: "demo",
    account: "Cuenta de ensayo", region: "centralus", previewOnly: true, applied: false, expiresAt: now,
    changes: [{ address: "azurerm_resource_group.demo", actions: ["create"] }],
  };
  expect(readWorkflowWidget("terraform_plan", plan)).toEqual({ kind: "plan", data: plan });
  expect(readWorkflowWidget("terraform_plan", { ...plan, applied: true })).toBeUndefined();
  const task = { ...workflow.tasks[0]!, status: "waiting" as const };
  const waiting: Workflow = { ...workflow, status: "waiting", tasks: [task] };
  expect(workflowActivity(waiting).canResume).toBe(true);
  const checkpoint = { input: [], steps: 1, calls: [{ ...call, name: "terraform_apply", state: "waiting" as const }] };
  expect(workflowActivity({ ...waiting, tasks: [{ ...task, checkpoint }] }).canResume).toBe(false);
});

test("keeps one creative preview through fallback and local verification", () => {
  const first = { id: "package-submit-0", name: "motion_creative_media", state: "failed" as const, args: {} };
  const active = { ...first, id: "package-submit-1", state: "completed" as const };
  const checking = { ...active, id: "package-video-1", name: "motion_verificar_duracion" };
  const task = {
    ...workflow.tasks[0]!, id: "creative_media", role: "animador" as const,
    status: "running" as const, verdict: undefined,
    creativeMedia: { kind: "video" as const, prompt: "Animación de prueba" },
    checkpoint: { input: [], steps: 2, calls: [first, active] },
  };
  const previews = (value: Workflow["tasks"][number]) =>
    workflowActivity({ ...workflow, tasks: [value] }).tasks[0]!.calls.flatMap(({ id, media }) => media ? [{ id, ...media }] : []);
  expect(previews(task)).toEqual([{ id: first.id, kind: "video", phase: "processing", assets: [] }]);
  const verifying = { ...task, checkpoint: { ...task.checkpoint, calls: [first, active, checking] } };
  const url = "/api/multi-agent/" + workflow.id + "/video/creative_media.mp4";
  const outcome = { text: "Video preparado", evidence: [], artifacts: [url, "https://example.org/referencia.mp4"] };
  expect(previews({ ...verifying, outcome })[0]).toMatchObject({ phase: "verifying", assets: [] });
  expect(previews({ ...verifying, status: "completed", outcome, verdict: { accepted: true, feedback: "Correcto" } }))
    .toEqual([{ id: first.id, kind: "video", phase: "ready", assets: [{ url }] }]);
  expect(previews({ ...task, creativeMedia: { ...task.creativeMedia, quoteOnly: true } })).toEqual([]);
  expect(previews({ ...task, creativeMedia: { ...task.creativeMedia, kind: "image" } })[0]?.kind).toBe("image");
});

test("Scout displays only exact public notices seen in a completed accepted verifier run", () => {
  const observed = "https://comprador.example/aviso";
  const invented = "https://inventado.example/aviso";
  const opportunities = [observed, invented].map(url => ({ url, title: "Automatización", buyer: "Comprador", deadline: "2027-01-20" }));
  const run: Workflow = { ...workflow, tasks: [{
    ...workflow.tasks[0]!, role: "scout_verifier", outcome: { text: JSON.stringify({ opportunities }), evidence: [observed, invented], artifacts: [] },
    checkpoint: { input: [], steps: 1, calls: [{ ...call, name: scoutPublicSearch,
      result: JSON.stringify({ searched: true, sources: [{ url: observed }] }),
    }] },
  }] };
  expect(verifiedScoutOpportunities(run)).toEqual([opportunities[0]!]);
  expect(verifiedScoutOpportunities({ ...run, tasks: [{ ...run.tasks[0]!, verdict: undefined }] })).toBeUndefined();
  expect(readScheduleFields('{"missingScheduleFields":["date","time","date"]}')).toEqual(["date", "time"]);
  expect(readScheduleFields('{"missingScheduleFields":["credentials"]}')).toBeUndefined();
});
