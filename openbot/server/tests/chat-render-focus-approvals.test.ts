import { frameTaskBrief } from "@openbot/shared/task-brief";
import { conversationScope } from "../src/agents/conversation-scope";
import type { RunAgentInput } from "@ag-ui/client";
import { expect, test } from "bun:test";
import type { Task, ToolCall } from "../src/openduet/multiagent/contracts";
import {
  renderPlan,
  renderRequest,
} from "../src/openduet/multiagent/render-request";
import { routeDelegation } from "../src/openduet/multiagent/delegation";
import { assignedBlenderStage } from "../src/openduet/multiagent/motion";
import { focusedObservation } from "../src/openduet/multiagent/window-observation";
import { startApprovalWorkers } from "../src/approvals/resume-workers";

test("a blocked continuation leaves a second worker available, repeated offers stay bounded", async () => {
  const release: Array<() => void> = [];
  const workers = startApprovalWorkers(
    () => new Promise((resolve) => release.push(resolve)),
  );
  try {
    workers.wake();
    workers.wake();
    await Bun.sleep(1);
    expect(release).toHaveLength(2);
    release[1]!();
    await Bun.sleep(1);
    workers.wake();
    await Bun.sleep(1);
    expect(release).toHaveLength(3);
  } finally {
    workers.stop();
    for (const finish of release) finish();
  }
});
test("natural verification selects only the existing MP4 and the render specialist", () => {
  const ref =
    "/api/blender/exports/" +
    crypto.randomUUID() +
    "/" +
    crypto.randomUUID() +
    "/video.mp4";
  const text =
    "¿Puedes comprobar el MP4 " + ref + " sin volver a generar el video?";
  expect(renderRequest(text)).toBe("verify_animation");
  const input = (content: string) =>
    ({ messages: [{ role: "user", content }] }) as RunAgentInput;
  expect(conversationScope(input(frameTaskBrief(text)))).toBeNull();
  expect(
    conversationScope(
      input("Sin usar herramientas, explícame la verificación del MP4"),
    )?.size,
  ).toBe(0);
  const plan = routeDelegation(renderPlan(text, "verify_animation"), text);
  const task = plan.tasks[0]!;
  expect(task.role).toBe("tecnico_render");
  expect(assignedBlenderStage(task.role, task.requiredTools)).toBe(
    "verify_animation",
  );
  expect(task.checks?.[0]).toMatchObject({
    field: "jobId",
    expected: ref.split("/")[5],
  });
  expect(renderRequest("Prueba de render A. Exporta esta escena en MP4")).toBe(
    "render_animation",
  );
  for (const text of [
    "¿Cómo renderizo un MP4?",
    "No exportes el video",
    "Revisa el video en https://example.com/a.mp4",
    "Modela una escena y exporta el video",
  ])
    expect(renderRequest(text)).toBeUndefined();
});
test("a focused readback is scoped to the same window and cannot authorize a later input", () => {
  const task: Task = {
    id: "ficha",
    role: "visual",
    objective: "Lee la ficha de Bloc de notas",
    dependsOn: [],
    acceptance: [],
  };
  const focus: ToolCall = {
    id: "focus",
    name: "mcp__windows-desktop__focus_window",
    args: { windowId: 8 },
    state: "completed",
    result: JSON.stringify({
      window: { id: 8, pid: 100, title: "Ficha", foreground: true },
      snapshotId: "x",
      observedAt: "2026-11-27T20:11:00Z",
      text: "UI Tree:\nwindow Ficha\nlila",
    }),
  };
  const read: ToolCall = {
    id: "read",
    name: "mcp__windows-desktop__snapshot",
    args: { windowId: 8 },
    state: "pending",
  };
  const repeat: ToolCall = {...read,name:focus.name};
  const inventory: ToolCall = {...read,name:"mcp__windows-desktop__list_windows",state:"completed"};
  const replay=focusedObservation(task,[focus,inventory,repeat],repeat);
  expect(replay?.id).toBe(focus.id);
  expect(JSON.parse(replay!.result)).toMatchObject({historicalObservation:true,sourceCallId:focus.id});
  expect(JSON.parse(replay!.result)).not.toHaveProperty("snapshotId");
  for (const result of ['The vendor reported an error: USER_CONTROL', '{"isError":true}', '{"window":{}}']) {
    const refused={...focus,result,resumedFromApprovalWait:true};
    expect(()=>focusedObservation(task,[refused,inventory,repeat],repeat)).toThrow("no se confirmó");
  }
  const calls = [focus, read];
  const out = JSON.parse(focusedObservation(task, calls, read)!.result);
  expect(out.text).toContain("lila");
  expect(out.snapshotId).toBeUndefined();
  expect(out.observedAt).toBe("2026-11-27T20:11:00Z");
  expect(
    focusedObservation(
      { ...task, objective: "Lee otra vez la ficha" },
      calls,
      read,
    ),
  ).toBeUndefined();
  expect(
    focusedObservation(
      task,
      [focus, { ...read, name: "mcp__windows-desktop__click" }, read],
      read,
    ),
  ).toBeUndefined();
  read.args.windowId = 10;
  expect(focusedObservation(task, calls, read)).toBeUndefined();
});
