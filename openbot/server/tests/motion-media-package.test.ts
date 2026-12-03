import { expect, test } from "bun:test";
import { EventType, type BaseEvent } from "@ag-ui/client";
import { firstValueFrom, from, toArray } from "rxjs";
import {
  creativeMediaNotice, creativeMediaRequest, creativeMediaTool, creativeModelOrders, creativeRoles, waveCreativeAssetUrl,
  type CreativeMediaRequest,
} from "../src/plugins/creative-media-models";
import { McpServerError } from "../src/plugins/mcp";
import type { AgentInput } from "../src/openduet/multiagent/engine";
import { planSchema, type TaskState, WorkflowWaiting } from "../src/openduet/multiagent/contracts";
import { motionMediaPlan, boundCreativeRequest } from "../src/openduet/multiagent/motion-media-plan";
import { motionPackageTool, runMotionPackage, type CreativePackageServices } from "../src/openduet/multiagent/motion-media-package";
import { workflowProgressResult } from "../src/openduet/multiagent/progress-result";
import { replyToTurnFailure } from "../src/openduet/turn-failure-reply";
import { newWorkflow } from "../src/openduet/multiagent/store";

const scope = { ownerId: "owner", botId: "openduet", threadId: "chat" };
const granted = new Set(["wavespeed/run_model", "wavespeed/api_quote", "wavespeed/api_result",
  "elevenlabs-cli/list_models", "elevenlabs-cli/text_to_dialogue"]);
const ok = (value: unknown) => ({ text: JSON.stringify(value), isError: false });
const file = "https://d2h7xmz5gqybh9.cloudfront.net/output/synthetic.mp4";

function state(order: CreativeMediaRequest) {
  const objective = [order.prompt, order.image, order.video, order.audio].filter(Boolean).join(" ");
  const plan = planSchema.parse({ objective, tasks: [{
    id: "creative_media", role: creativeRoles[order.kind], objective,
    dependsOn: [], acceptance: ["Retener formato y referencias."],
    requiredTools: [creativeMediaTool], creativeMedia: order,
  }] });
  const run = newWorkflow(scope, "fixture", plan);
  const task = run.tasks[0]!;
  const input: AgentInput = {
    workflowId: run.id, workflowObjective: objective, task, dependencies: [],
    signal: new AbortController().signal, checkpoint: async checkpoint => { task.checkpoint = checkpoint; },
  };
  return { input, task, run };
}

async function approve(task: TaskState, order: CreativeMediaRequest, service: CreativePackageServices) {
  const next = task.checkpoint?.calls.find(call => call.state === "waiting")!;
  expect(next.name).toBe(creativeMediaTool);
  next.result = String(await motionPackageTool(service, task, order, false).execute(next.args, {
    signal: new AbortController().signal, toolCallId: next.id,
  }));
  next.state = "completed";
}

test("the package keeps defaults, compatible alternatives and media requirements across models", () => {
  const video = "https://example.com/input.mp4";
  const image = "https://example.com/input.png";
  const audio = "https://example.com/input.mp3";
  expect(creativeMediaRequest.safeParse({ kind: "motion", prompt: "Sintético", image, video }).success).toBe(true);
  for (const [kind, sources] of [
    ["image", {}], ["image_edit", { image }], ["video", {}],
    ["avatar", { image, audio }], ["voice", { voiceId: "voice-test123" }],
    ["audio", {}], ["motion", { image, video }], ["video_edit", { video }], ["video_extend", { video }],
  ] as const) {
    expect(creativeModelOrders({ kind, prompt: "Sintético", ...sources }).length).toBeGreaterThan(1);
  }
  const detailed = creativeModelOrders({ kind: "image", prompt: "Sintético", resolution: "4k", ratio: "9:16", detailed: true });
  expect(detailed[0]?.model).toContain("2.6-sunburst");
  expect(detailed.every(choice => choice.input.resolution === "4k" && choice.input.aspect_ratio === "9:16")).toBe(true);
  const voice = creativeModelOrders({ kind: "voice", prompt: "Texto", voiceId: "voice-test123" });
  expect(voice.map(choice => choice.ref)).toEqual(["elevenlabs-cli/text_to_dialogue", "wavespeed/run_model"]);
  expect(voice[1]?.input.voice_id).toBe("voice-test123");
  expect(creativeModelOrders({ kind: "avatar", prompt: "Texto", image, audio, seconds: 7 })).toEqual([]);
});

test("rotates after insufficient funds or explicit rejection, commits a new approval and polls only its saved receipt", async () => {
  const order: CreativeMediaRequest = { kind: "video", prompt: "Clip de prueba", seconds: 5, ratio: "9:16" };
  const models = creativeModelOrders(order).map(entry => entry.model);
  const { input, task } = state(order);
  const posts: string[] = [];
  const polled: string[] = [];
  const prepared: string[] = [];
  const service: CreativePackageServices = { granted, pollMs: 1, prepareVideo: async (workflow, taskId, source, target) => {
    expect(workflow).toBe(input.workflowId);
    expect(taskId).toBe(task.id);
    expect(source).toEqual({ jobId: "accepted", provider: "wavespeed", url: file });
    expect(target).toEqual({ seconds: 5, ratio: "9:16" });
    prepared.push(source.jobId);
    return { jobId: source.jobId, seconds: target.seconds, sourceSeconds: 5.042,
      width: 756, height: 1344, adjusted: true, sha256: "d".repeat(64) };
  }, send: async (ref, args, question) => {
    if (ref === "wavespeed/api_quote")
      return ok({ data: { price: 0.42, currency: "USD" }, available_balance: args.model === models[0] ? 0.1 : 1 });
    if (ref === "wavespeed/run_model") {
      expect(question).toBe("¿Autorizas usar el servicio de animación por un importe estimado de USD 0.42?");
      expect(args.input).toMatchObject({ duration: 5, aspect_ratio: "9:16" });
      posts.push(String(args.model));
      if (args.model === models[1]) throw new McpServerError("Insufficient balance", 402);
      return ok({ data: { id: "accepted", model: args.model, status: "created", outputs: [] } });
    }
    expect(args).toEqual({ id: "accepted" });
    polled.push(String(args.id));
    return ok({ data: { id: "accepted", model: models[2], status: "completed", outputs: [file] } });
  } };
  await expect(runMotionPackage(input, order, service)).rejects.toBeInstanceOf(WorkflowWaiting);
  expect(posts).toHaveLength(0);
  await approve(task, order, service);
  await expect(runMotionPackage(input, order, service)).rejects.toBeInstanceOf(WorkflowWaiting);
  await approve(task, order, service);
  const done = await runMotionPackage(input, order, service);
  expect(done.artifacts).toEqual(["/api/multi-agent/" + input.workflowId + "/video/" + task.id + ".mp4"]);
  expect(done.text).toContain("MP4 verificado de 5 segundos");
  await expect(runMotionPackage(input, order, service)).resolves.toEqual(done);
  expect(prepared).toEqual(["accepted"]);
  expect(posts).toEqual([models[1], models[2]]);
  expect(polled).toEqual(["accepted"]);
});

test("a quote-only chat turn queries price and never submits", async () => {
  const plan = motionMediaPlan("Cotiza un video de 5 segundos de un robot sin generar nada", false)!;
  const order = plan.tasks[0]!.creativeMedia!;
  expect(order.quoteOnly).toBe(true);
  expect(boundCreativeRequest({ kind: "video", prompt: "Texto" }, "Usa hasta 0,75 USD").maxUsd).toBe(.75);
  const { input } = state(order);
  const calls: string[] = [];
  const outcome = await runMotionPackage(input, order, { granted, send: async (ref) => {
    calls.push(ref);
    return ok({ data: { price: 0.32, currency: "USD" }, available_balance: 0 });
  } });
  expect(calls).toEqual(["wavespeed/api_quote"]);
  expect(outcome.text).toContain("USD 0.32");
});

test("unknown submission is not replayed; exhausted animation emits the category notice once", async () => {
  const order: CreativeMediaRequest = { kind: "video", prompt: "Clip de prueba" };
  const { input, task, run } = state(order);
  const service: CreativePackageServices = { granted, send: async ref => ref === "wavespeed/api_quote"
    ? ok({ price: 0.42 }) : { isError: true, text: "connection lost" } };
  await expect(runMotionPackage(input, order, service)).rejects.toBeInstanceOf(WorkflowWaiting);
  await approve(task, order, service);
  await expect(runMotionPackage(input, order, service)).rejects.toThrow("no confirmó el envío");
  expect(task.checkpoint?.calls.filter(call => call.id.startsWith("package-submit-"))).toHaveLength(1);
  const exhausted = state(order);
  const notice = creativeMediaNotice("video");
  await expect(runMotionPackage(exhausted.input, order, { granted: new Set(), send: async () => {
    throw new Error("Ungraded outbound call");
  } })).rejects.toThrow(notice);
  task.status = run.status = "failed";
  task.reason = notice;
  const turn = { threadId: "chat", runId: "run" };
  const events: BaseEvent[] = [
    { type: EventType.RUN_STARTED, ...turn },
    { type: EventType.TOOL_CALL_START, toolCallName: "run_multi_agent_workflow", toolCallId: "tools" },
    { type: EventType.TOOL_CALL_RESULT, toolCallId: "tools", messageId: "receipt", content: JSON.stringify(workflowProgressResult(run)) },
    { type: EventType.RUN_FINISHED, ...turn },
  ];
  const streamed = await firstValueFrom(replyToTurnFailure(from(events), turn).pipe(toArray()));
  expect(streamed.filter(event => event.type === EventType.TEXT_MESSAGE_CONTENT).map(event => event.delta))
    .toEqual([notice]);
});


test("when an entire provider is unable to quote, the video uses another account and its compatible configuration", async () => {
  const order: CreativeMediaRequest = { kind: "video", prompt: "Animación sintética", seconds: 8, resolution: "1080p", ratio: "9:16" };
  const { input, task } = state(order);
  const calls: string[] = [];
  const id = "31249d30-a53b-4cdd-8c34-98eb3c63a164";
  const service: CreativePackageServices = { granted: new Set([...granted, "higgsfield/generate_video", "higgsfield/job_status"]), pollMs: 1,
    send: async (ref, args, question) => {
      calls.push(ref);
      if (ref === "wavespeed/api_quote") throw new McpServerError("Servicio suspendido", 402);
      if (ref === "higgsfield/generate_video" && !question) {
        expect(JSON.parse(String(args.params))).toMatchObject({
          model: "seedance_2_5", mode: "t2v", count: 1, get_cost: true, duration: 8,
          resolution: "1080p", aspect_ratio: "9:16",
        });
        return { text: "Cost preflight for seedance_2_5: 38 credits (38 exact). No job submitted.\nquote_ref quote:approved-video:", isError: false };
      }
      if (ref === "higgsfield/generate_video") {
        expect(question).toBe("¿Autorizas usar el servicio de animación por 38 créditos?");
        expect(JSON.parse(String(args.params))).toEqual({ model: "seedance_2_5", ref: "quote:approved-video" });
        return ok({ job_id: id, status: "queued" });
      }
      expect(args).toMatchObject({ jobId: id });
      return ok({ job_id: id, status: "completed", result_url: "https://d8j0ntlcm91z4.cloudfront.net/synthetic.mp4" });
    },
  };
  await expect(runMotionPackage(input, order, service)).rejects.toBeInstanceOf(WorkflowWaiting);
  await approve(task, order, service);
  expect((await runMotionPackage(input, order, service)).artifacts).toEqual(["https://d8j0ntlcm91z4.cloudfront.net/synthetic.mp4"]);
  expect(calls.filter(ref => ref === "higgsfield/generate_video")).toHaveLength(2);
  expect(calls).not.toContain("wavespeed/run_model");
});


test("accepts the observed WaveSpeed distribution only for its output files", () => {
  expect(waveCreativeAssetUrl(file)).toBe(file);
  expect(waveCreativeAssetUrl("https://cdn.wavespeed.ai/outputs/synthetic.mp4"))
    .toBe("https://cdn.wavespeed.ai/outputs/synthetic.mp4");
  expect(() => waveCreativeAssetUrl(file.replace("/output/", "/other/"))).toThrow();
  expect(() => waveCreativeAssetUrl("https://another.cloudfront.net/output/synthetic.mp4")).toThrow();
});
