import { expect, test } from "bun:test";
import { EventType, type BaseEvent } from "@ag-ui/client";
import { firstValueFrom, from, toArray } from "rxjs";
import { estimateTokens } from "@openbot/shared/model-budget";
import { pilotExecution } from "@openbot/shared/pilot-execution";
import { z } from "zod";
import { restrictModelTools } from "../src/agents/efficient-model";
import { workflowChatTools } from "../src/openduet/multiagent/chat-continuation";
import type { Workflow } from "../src/openduet/multiagent/contracts";
import { publicWorkflow } from "../src/openduet/multiagent/contracts";
import { creativeImageAttachmentId, creativeImageAttachmentUrl } from "../src/openduet/multiagent/creative-image-storage";
import { recoverJoinedWorkflowAnswer, workflowProgressResult } from "../src/openduet/multiagent/progress-result";
import { createOrchestrationCall } from "../src/openduet/multiagent/orchestration-call";
import { replyToTurnFailure } from "../src/openduet/turn-failure-reply";

function fixture(): Workflow {
  const outcome = {
    text: "Observed and verified. ".repeat(150),
    evidence: ["Exact evidence retained. ".repeat(80)],
    artifacts: ["https://example.invalid/synthetic-file"],
  };
  return {
    id: "synthetic-workflow",
    ownerId: "synthetic-owner",
    botId: "openduet",
    threadId: "synthetic-thread",
    sourceRunId: "synthetic-run",
    objective: "Synthetic plan. ".repeat(200),
    status: "waiting",
    createdAt: "2026-11-11T00:00:00.000Z",
    updatedAt: "2026-11-11T00:01:00.000Z",
    events: [{ at: "2026-11-11T00:01:00.000Z", type: "evaluation.accepted" }],
    tasks: ["docs", "sheets", "slides", "comments"].map((id, index) => ({
      id,
      role: "productivity",
      objective: "Synthetic task instructions. ".repeat(100),
      acceptance: ["Retain prior data and verify the requested change."],
      dependsOn: index ? [["docs", "sheets", "slides"][index - 1]] : [],
      status: index < 2 ? "completed" : index === 2 ? "waiting" : "pending",
      attempt: index < 3 ? 1 : 0,
      ...(index < 2
        ? {
            outcome,
            verdict: {
              accepted: true,
              feedback: "Accepted evidence. ".repeat(60),
            },
          }
        : {}),
      ...(index === 2
        ? {
            reason: "Approval required.",
            checkpoint: {
              input: [],
              steps: 2,
              calls: [
                {
                  id: "pending-slide-call",
                  name: "mcp__google-drive__batch_update_presentation",
                  args: {
                    fileId: "synthetic-presentation",
                    requests: '[{"insertText":{"text":"synthetic"}}]',
                  },
                  state: "waiting" as const,
                },
              ],
            },
          }
        : {}),
    })),
  };
}

test("exhausted specialist models deliver exactly the role-specific notice in chat", async () => {
  const cases = [
    ["geospatial", "Inteligencia Geoespacial fuera de servicio, favor de contactar a soporte tecnico."],
    ["evaluator", "El servicio de evaluacion fallo favor de contactar a soporte tecnico."],
    ["animador", "El equipo creativo no está disponible. Favor de contactar a soporte técnico."],
  ] as const;
  for (const [role, notice] of cases) {
    const attempts: string[] = [];
    const fail = async (model: string) => {
      attempts.push(model);
      throw Error("404 from model provider");
    };
    const failBedrock = (model: string): never => {
      attempts.push(model);
      throw Error("Access denied");
    };
    const call = createOrchestrationCall(fail, fail, {
      geospatialBedrock: failBedrock, motionBedrock: failBedrock,
    });
    const run = fixture();
    const task = run.tasks[0]!;
    run.id = crypto.randomUUID();
    run.tasks = [task];
    run.status = task.status = "failed";
    task.role = role === "animador" ? role : "geospatial";
    delete task.verdict;
    await call("gemini-4-hydrogen", "low", { input: [] }, new AbortController().signal, role,
      { validate() {} }).then(() => { throw Error("Expected model exhaustion"); }, error => {
        task.reason = error.message;
      });
    expect(attempts).toEqual(role === "evaluator"
      ? ["gemini-4-hydrogen", "gpt-6.2-astra", "anthropic.claude-opus-5-5"]
      : ["gemini-4-hydrogen", "gpt-6.2-sol", "anthropic.claude-sonnet-5-5"]);
    const progress = workflowProgressResult(run);
    expect(progress.delivery).toEqual({ phase: "failed", text: notice });
    if (role === "evaluator") expect(progress.tasks[0]?.outcome).toBeUndefined();
    const toolName = role === "evaluator" ? "resume_multi_agent_workflow" : "run_multi_agent_workflow";
    const path = workflowChatTools([{ ref: "bot/" + toolName, name: toolName, description: toolName,
      parameters: z.object({}), execute: async () => JSON.stringify(progress),
    }], role === "evaluator" ? run.id : undefined);
    await path.tools[0]!.execute(role === "evaluator" ? { workflowId: run.id } : {});
    expect(path.coordination.finalReply()).toBe(notice);

    const turn = { threadId: "synthetic-thread", runId: "synthetic-turn" };
    const toolCallId = "synthetic-call";
    const stream: BaseEvent[] = [
      { type: EventType.RUN_STARTED, ...turn },
      { type: EventType.TOOL_CALL_START, toolCallId, toolCallName: toolName },
      { type: EventType.TOOL_CALL_RESULT, toolCallId, messageId: "receipt", content: JSON.stringify(progress) },
      { type: EventType.RUN_FINISHED, ...turn },
    ];
    const events = await firstValueFrom(replyToTurnFailure(from(stream), turn).pipe(toArray()));
    expect(events.filter(event => event.type === EventType.TEXT_MESSAGE_CONTENT).map(event => event.delta)).toEqual([notice]);
    expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
    expect(events).toContainEqual(stream[2]!);
  }
});

test("chat streams the whole avatar delivery and board verdict from the terminal receipt without another model call", async () => {
  const run = fixture();
  run.id = crypto.randomUUID();
  const task = run.tasks[0]!;
  run.tasks = [task];
  task.id = "avatar";
  task.role = "animador";
  task.checkpoint = { input: [], steps: 1, calls: [
    { id: "result", name: "mcp__higgsfield__job_status", args: {}, state: "completed", result: "cdn receipt" },
    { id: "verify", name: "avatar_verify_video", args: {}, state: "pending" },
  ] };
  const url = "/api/multi-agent/" + run.id + "/avatar.mp4";
  const messageIds = new Set<string>();
  let failedText = "";
  for (const phase of ["failed", "completed"] as const) {
    run.status = task.status = phase;
    if (phase === "completed") {
      task.checkpoint.calls[1]!.state = "completed";
      task.verdict = { accepted: true, feedback: "Aceptado" };
      task.outcome = { text: "Verifiqué los movimientos del avatar. [Ver video](" + url + ")", artifacts: [url], evidence: [] };
    }
    const end = workflowProgressResult(run);
    const name = "resume_multi_agent_workflow";
    const path = workflowChatTools([{ ref: "bot/"+name, name, description:name, parameters:z.object({}),
      execute:async () => JSON.stringify(end) }],run.id,undefined,false,true);
    const phases: string[] = [];
    await pilotExecution.run({ checkpoint:async()=>{}, useModel:(_m,_s,op)=>op(), recordWorkflowResult:(v,text)=>{phases.push(v); expect(text).toBe(end.delivery!.text);} },
      () => path.tools[0]!.execute({}));
    expect(phases).toEqual([phase]);
    const unused = async (): Promise<never> => { throw Error("Unexpected model request"); };
    const model = restrictModelTools({specificationVersion:"v3", provider:"test",modelId:"test", supportedUrls:{},
      doGenerate:unused, doStream:unused}, new Set(), path.coordination);
    const { stream } = await model.doStream({ prompt: [] });
    let text = "";
    const reader = stream.getReader();
    for (;;) {
      const {value,done} = await reader.read();
      if (done) break;
      if (value.type === "text-start") { expect(messageIds.has(value.id)).toBe(false); messageIds.add(value.id); }
      if (value.type === "text-delta") { expect(messageIds.has(value.id)).toBe(true); text += value.delta; }
    }
    expect(text).toBe(end.delivery!.text);
    expect((await model.doGenerate({ prompt: [] })).content).toEqual([{type:"text",text}]);
    if (phase === "failed") { failedText = text; expect(text).toContain("no pude verificar"); expect(text).not.toContain(url); }
    else {
      expect(text).toContain(url);
      expect(recoverJoinedWorkflowAnswer(failedText + text,run)).toBe(text);
      expect(recoverJoinedWorkflowAnswer("Otra respuesta. " + text,run)).toBe("Otra respuesta. " + text);
      expect(recoverJoinedWorkflowAnswer(failedText + text,{...run,id:crypto.randomUUID()})).toBe(failedText + text);
    }
  }
  task.checkpoint.calls.pop();
  expect(workflowProgressResult(run).delivery?.phase).toBe("failed");
});

test("the chat delivers the Artist's own image and carries that reference into the completed animation", () => {
  const run = fixture();
  const [image,video] = run.tasks;
  const png = creativeImageAttachmentUrl(creativeImageAttachmentId(run,run.id));
  Object.assign(image!,{id:"creative_image",role:"artista",outcome:{text:"Imagen lista",artifacts:[png],evidence:[]}});
  run.tasks=[image!];
  run.status="completed";
  expect(workflowProgressResult(run).delivery?.text).toContain("![Imagen generada]("+png+")");
  const url="/api/multi-agent/"+run.id+"/avatar.mp4";
  Object.assign(video!,{id:"avatar",role:"animador",dependsOn:["creative_image"],outcome:{text:"[Ver video]("+url+")",artifacts:[url],evidence:[]},
    checkpoint:{input:[],steps:2,calls:[
      {id:"result",name:"mcp__higgsfield__job_status",state:"completed",args:{}},
      {id:"verify",name:"avatar_verify_video",state:"completed",args:{}}
    ]}});
  run.tasks.push(video!);
  expect(workflowProgressResult(run).delivery?.text).toContain(url);
  expect(workflowProgressResult(run).delivery?.text).toContain(png);
  run.status="failed";
  expect(workflowProgressResult(run).delivery?.text).toContain(png);
  expect(workflowProgressResult(run).delivery?.text).not.toContain(url);
});

test("approval progress fits without repeating the plan or completed evidence and preserves action identities", () => {
  const run = fixture();
  const before = structuredClone(run);
  const result = workflowProgressResult(run);
  expect(JSON.stringify(result).length).toBeLessThan(
    JSON.stringify(publicWorkflow(run)).length / 4,
  );
  // A four-stage office DAG after two approvals used to resend both large outcomes
  // plus every objective; the orchestrator only needs the next exact action now.
  expect(estimateTokens(publicWorkflow(run))).toBeGreaterThan(6000);
  expect(estimateTokens(result)).toBeLessThan(1000);
  expect(estimateTokens(result)).toBeLessThan(
    estimateTokens(publicWorkflow(run)) / 4,
  );
  expect(result.tasks[0].status).toBe("completed");
  expect(result.tasks[0].verdict).toEqual({ accepted: true });
  expect(result.tasks[0]).not.toHaveProperty("outcome");
  expect(result.tasks[2].pendingAction).toEqual([
    {
      callId: "pending-slide-call",
      tool: "mcp__google-drive__batch_update_presentation",
    },
  ]);
  expect(result.resultsDeferred).toContain("get_multi_agent_workflow");
  expect(run).toEqual(before);
  expect(publicWorkflow(run).tasks[0].outcome).toEqual(before.tasks[0].outcome);
});

test("uncertain actions and failed reasons remain visible and cannot be mistaken for approval waits", () => {
  const run = fixture();
  run.tasks[2].checkpoint!.calls[0].state = "uncertain";
  run.tasks[2].reason = "The effect is unknown; reconcile before proceeding.";
  const result = workflowProgressResult(run);
  expect(result.tasks[2].pendingAction).toEqual([]);
  expect(result.tasks[2].uncertainActions).toEqual(["pending-slide-call"]);
  expect(result.tasks[2].reason).toBe(run.tasks[2].reason);
  expect(result.delivery?.phase).toBe("failed");
  expect(result.delivery?.text).toContain("Quedó sin confirmar");
  expect(result.delivery?.text).toContain("El flujo quedó en espera.");
});

test("a failed delegated workflow closes chat with all observed causes and saved progress", async () => {
  const run = fixture();
  run.id = crypto.randomUUID();
  run.status = "failed";
  const [done, failedTool, failedAgent, blocked] = run.tasks;
  failedTool!.status = "failed";
  failedTool!.role = "operator";
  failedTool!.checkpoint = { input: [], steps: 1, calls: [{
    id: "failed-call", name: "computer_read_file", state: "completed", args: {},
    result: JSON.stringify({ ok: false, error: "Access denied: synthetic-secret" }),
  }] };
  failedAgent!.status = "failed";
  failedAgent!.role = "developer";
  failedAgent!.reason = "Especialista: Vertex model response was incomplete (MAX_TOKENS).";
  delete failedAgent!.checkpoint;
  const receipt = workflowProgressResult(run);
  expect(done!.status).toBe("completed");
  expect(blocked!.status).toBe("pending");
  expect(receipt.delivery?.phase).toBe("failed");
  expect(receipt.delivery?.text).toContain("Se conservó 1 tarea completada.");
  expect(receipt.delivery?.text).toContain("1 tarea quedó pendiente por dependencias.");
  expect(receipt.delivery?.text).toContain("límite de tokens de salida");
  expect(receipt.delivery?.text).toContain("computer_read_file");
  expect(receipt.delivery?.text).not.toContain("synthetic-secret");
  const turn = { threadId: "chat", runId: "turn" };
  const events: BaseEvent[] = [
    { type: EventType.RUN_STARTED, ...turn },
    { type: EventType.TOOL_CALL_START, toolCallId: "workflow-call", toolCallName: "run_multi_agent_workflow" },
    { type: EventType.TOOL_CALL_RESULT, toolCallId: "workflow-call", messageId: "receipt", content: JSON.stringify(receipt) },
    { type: EventType.TEXT_MESSAGE_CONTENT, messageId: "unexpected", delta: "The model was called again." },
  ];
  const closed = await firstValueFrom(replyToTurnFailure(from(events), turn).pipe(toArray()));
  expect(closed.filter(event => event.type === EventType.TEXT_MESSAGE_CONTENT).map(event => event.delta))
    .toEqual([receipt.delivery?.text]);
  expect(closed.at(-1)?.type).toBe(EventType.RUN_FINISHED);
});

test("terminal progress returns exact accepted evidence, artifacts and evaluations for final reporting", () => {
  for (const status of ["completed", "failed", "cancelled"] as const) {
    const run = fixture();
    run.status = status;
    const result = workflowProgressResult(run);
    expect(result.tasks[0].outcome).toEqual(run.tasks[0].outcome);
    expect(result.tasks[0].verdict).toEqual(run.tasks[0].verdict);
    expect(result).not.toHaveProperty("resultsDeferred");
    expect(result).not.toHaveProperty("objective");
    expect(result).not.toHaveProperty("events");
  }
});
