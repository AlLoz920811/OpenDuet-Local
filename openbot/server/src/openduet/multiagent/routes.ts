import { Hono, type MiddlewareHandler } from "hono";
import { z } from "zod";
import { routeMapView } from "@openbot/shared/route-map";
import type { WorkflowActivity } from "@openbot/shared/multiagent-observability";
import { readScheduleFields, readWorkflowWidget } from "@openbot/shared/workflow-widgets";
import { isMediaQuote, mediaForCalls, mediaKind, receiptAssets, type CreativeMedia, type MediaAsset, type MediaCall } from "@openbot/shared/creative-media";
import { type AppVariables, requireAdmin } from "../../auth/guards";
import { creativeMediaTool, waveCreativeAssetUrl } from "../../plugins/creative-media-models";
import {
  specialistModel,
  compactWorkflow,
  publicWorkflow,
  type Workflow,
} from "./contracts";
import { avatarCdn, avatarPath } from "./avatar-video";
import { creativeVideoCheck, creativeVideoPath, creativeVideoUrl, videoDeliveryReceipt } from "./creative-video-delivery";
import { receiptObject } from "./receipt";
import type { MultiAgentRuntime } from "./runtime";
import { verifiedScoutOpportunities } from "./scout";
import { GEOSPATIAL_EVALUATION_UNAVAILABLE } from "../orchestration-failover";
import { googleMapKeyRequired, locateRouteMap, renderRouteMap } from "./route-map-render";

function videoResponse(file: Blob, range: string | undefined) {
  const headers = new Headers({ "Content-Type": "video/mp4", "Cache-Control": "private, no-store", "Accept-Ranges": "bytes" });
  if (!range) return new Response(file, { headers });
  const match = /^bytes=(\d+)-(\d*)$/.exec(range);
  const start = Number(match?.[1]);
  const end = Math.min(match?.[2] ? Number(match[2]) : file.size - 1, file.size - 1);
  if (!match || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end)
    return new Response(null, { status: 416, headers: { "Content-Range": "bytes */" + file.size } });
  headers.set("Content-Range", "bytes " + start + "-" + end + "/" + file.size);
  return new Response(file.slice(start, end + 1), { status: 206, headers });
}

function packagePreview(task: Workflow["tasks"][number], workflowId: string) {
  const request = task.creativeMedia;
  if (!request || request.quoteOnly || request.kind === "audio" || request.kind === "voice") return;
  const calls = task.checkpoint?.calls ?? [];
  const submission = calls.find(call => call.name === creativeMediaTool);
  if (!submission) return;
  const kind = request.kind === "image" || request.kind === "image_edit" ? "image" : "video";
  const assets: MediaAsset[] = [];
  if (task.status === "completed" && task.verdict?.accepted) {
    for (const url of task.outcome?.artifacts ?? []) {
      if ((kind === "image" && /^\/api\/attachments\/[a-f0-9-]{36}$/i.test(url)) ||
          (kind === "video" && url === creativeVideoUrl(workflowId, task.id))) {
        assets.push({ url });
        continue;
      }
      try {
        assets.push({ url: waveCreativeAssetUrl(url) });
      } catch {
        if (kind === "video") {
          try { assets.push({ url: avatarCdn(url) }); } catch { /* No verified media URL. */ }
        }
      }
    }
  }
  const phase: CreativeMedia["phase"] =
    assets.length ? "ready" :
    task.status === "cancelled" ? "cancelled" :
    task.status === "failed" ? "failed" :
    task.status === "waiting" || task.status === "completed" ? "waiting" :
    task.status === "reviewing" || calls.some(call => call.name === creativeVideoCheck ||
      call.name === "motion_verificar_medio" || call.name === "save_generated_image") ? "verifying" :
    "processing";
  return { callId: submission.id, media: { kind, assets, phase } satisfies CreativeMedia };
}

export function workflowActivity(run: Workflow): WorkflowActivity {
  const cards = mediaForCalls(run.tasks.flatMap(task => task.checkpoint?.calls ?? []));
  return {
    id: run.id,
    status: run.status,
    canResume: run.status === "waiting" && run.tasks.some(task => task.status === "waiting") &&
      !run.tasks.some(task => task.checkpoint?.calls.some(call => call.state === "waiting" || call.state === "uncertain")),
    scout: verifiedScoutOpportunities(run),
    scheduleFields: run.status === "completed" ? run.tasks.flatMap(task =>
      task.role === "productivity" && task.verdict?.accepted && task.outcome &&
        !task.checkpoint?.calls.some(call => call.name.endsWith("__create_routine"))
        ? readScheduleFields(task.outcome.text) ?? [] : [],
    ) : undefined,
    tasks: run.tasks.map((task) => {
      const preview = packagePreview(task, run.id);
      return {
        id: task.id,
        role: task.role,
        model: specialistModel(task).model,
        objective: task.objective,
        requiredTools: task.requiredTools ?? [],
        dependsOn: task.dependsOn,
        status: task.status,
        ...(task.outcome?.text.trim() && task.reason !== GEOSPATIAL_EVALUATION_UNAVAILABLE
          ? { resultSummary: task.outcome.text.trim().slice(0, 600) }
          : {}),
        started:
          task.attempt > 0 ||
          run.events.some(
            (event) => event.taskId === task.id && event.type === "agent.started",
          ),
        ...(task.verdict
          ? { evaluation: task.verdict.accepted ? "accepted" : "rejected" }
          : {}),
        ...(task.outcome && task.reason !== GEOSPATIAL_EVALUATION_UNAVAILABLE
          ? { evidenceCount: task.outcome.evidence.length }
          : {}),
        ...(task.role === "testing" ? {
          tests: (task.checkpoint?.calls ?? [])
            .filter(call => call.name === "computer_run_command" && !call.reusedFromCallId)
            .map(call => {
              const observed = receiptObject(call, { allowTruncated: true });
              return {
                id: call.id,
                ...(typeof observed?.exitCode === "number" ? { exitCode: observed.exitCode } : {}),
                ...(observed?.timedOut === true ? { timedOut: true } : {}),
            };
          }),
      } : {}),
      calls: (task.checkpoint?.calls ?? []).map(
        ({ id, name, state, result, args, reusedFromCallId }) => ({
          id,
          name,
          media: preview?.callId === id ? preview.media : cards.get(id),
          ...(mediaKind(name) && isMediaQuote(args,result) ? {quote:true} : {}),
          ...(state === "completed" && task.reason !== GEOSPATIAL_EVALUATION_UNAVAILABLE &&
            (task.role !== "geospatial" || task.verdict?.accepted) ? {
              widget: readWorkflowWidget(name, result, args),
            } : {}),
          state: reusedFromCallId
            ? "reused"
            : state === "completed" &&
                /^(?:refused\.|error\b|failed\b)/i.test(result?.trim() ?? "")
              ? "failed"
              : state,
        }),
      ),
      };
    }),
  };
}

export type DirectMediaReceipt = (owner: string, bot: string, thread: string, callId: string) => Promise<MediaCall | undefined>;
export function createMultiAgentRoutes(
  runtime: MultiAgentRuntime,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
  media?: {
    direct?: DirectMediaReceipt;
    status: (owner: string, bot: string, job: string) => Promise<string>;
  },
  googleMapKey?: (actorId: string, botId: string) => Promise<string | undefined>,
) {
  const app = new Hono<{ Variables: AppVariables }>();
  app.use("*", requireUser);
  const mapLocations = new Map<string, { expiresAt: number; value: Promise<Awaited<ReturnType<typeof locateRouteMap>>> }>();
  app.get("/route-map/:workflow/:call", async c => {
    const { workflow, call } = c.req.param();
    if (!z.uuid().safeParse(workflow).success || call.length > 200) return c.notFound();
    const owner = c.var.actor.id;
    const run = await runtime.store.forOwner(owner, workflow);
    const receipt = run?.tasks
      .filter(task => task.role === "geospatial" && task.verdict?.accepted)
      .flatMap(task => task.checkpoint?.calls ?? [])
      .find(item => item.id === call && item.state === "completed");
    const widget = receipt && readWorkflowWidget(receipt.name, receipt.result, receipt.args);
    if (!run || widget?.kind !== "route") return c.notFound();
    let view: z.infer<typeof routeMapView> | undefined;
    if (c.req.query("zoom") !== undefined) {
      const parsed = routeMapView.safeParse({
        lon: Number(c.req.query("lon")), lat: Number(c.req.query("lat")), zoom: Number(c.req.query("zoom")),
      });
      if (!parsed.success) return c.json({ error: "Vista del mapa inválida." }, 400);
      view = parsed.data;
    }
    try {
      const key = googleMapKeyRequired(widget.data.source)
        ? process.env.OPENDUET_GOOGLE_STATIC_MAPS_KEY?.trim() || await googleMapKey?.(owner, run.botId)
        : undefined;
      const cacheKey = JSON.stringify([owner, workflow, call]);
      let entry = mapLocations.get(cacheKey);
      if (!entry || entry.expiresAt < Date.now()) {
        if (mapLocations.size >= 128) mapLocations.delete(mapLocations.keys().next().value!);
        entry = { expiresAt: Date.now() + 300_000, value: locateRouteMap(widget, key) };
        mapLocations.set(cacheKey, entry);
      }
      const location = await entry.value;
      if (location) {
        const image = await renderRouteMap(widget, location, view, key);
        if (image) return image;
      } else mapLocations.delete(cacheKey);
    } catch {
      mapLocations.delete(JSON.stringify([owner, workflow, call]));
    }
    return c.json({ error: "El mapa de este proveedor no está disponible." }, 503);
  });
  // A browser may read only a job acknowledged by the original owner's generation call.
  const cache = new Map<string,{until:number; value:Promise<MediaAsset>}>();
  app.get("/media-status/:scope/:source/:call/:job", async c => {
    const {scope,source,call,job} = c.req.param();
    if (!media || call.length > 200 || !/^[a-f\d-]{36}$/i.test(source) || !/^[a-f\d-]{36}$/i.test(job)) return c.notFound();
    const owner = c.var.actor.id;
    let receipt: MediaCall | undefined;
    let bot = c.req.query("bot") ?? "openduet";
    if (scope === "workflow") {
      const workflow = await runtime.store.forOwner(owner,source);
      if (!workflow) return c.notFound();
      bot = workflow.botId;
      receipt = workflow.tasks.flatMap(t => t.checkpoint?.calls ?? []).find(item => item.id === call);
    } else if (scope === "chat" && bot.length <= 200) {
      receipt = await media.direct?.(owner,bot,source,call);
    }
    if (!receipt || !receipt.name.startsWith("mcp__higgsfield__") || !mediaKind(receipt.name) ||
        !mediaForCalls([receipt]).get(call)?.assets.some(a => a.id === job)) return c.notFound();
    const key = JSON.stringify([owner,bot,job]);
    let hit = cache.get(key);
    if (!hit || Date.now() >= hit.until) {
      if (cache.size >= 256) cache.delete(cache.keys().next().value!);
      hit = {until:Date.now()+12000, value:media.status(owner,bot,job).then(raw => receiptAssets(raw).find(a=>a.id===job) ?? {id:job})};
      cache.set(key,hit);
    }
    c.header("Cache-Control","private, no-store");
    try { return c.json(await hit.value); } catch { return c.json({error:"Estado temporalmente no disponible"},503); }
  });
  app.get("/", async (c) =>
    c.json({
      runs: (await runtime.store.list(c.var.actor.id)).map(compactWorkflow),
    }),
  );
  app.get("/models", async (c) =>
    c.json({
      agents: runtime.models,
      skillAssignments: await runtime.skillAssignments(c.var.actor.id),
      profiles: await runtime.profileAssignments(c.var.actor.id),
      models: runtime.readiness.get(),
      checking: runtime.readiness.running(),
    }),
  );
  app.post("/models/check", async (c) => {
    const denied = requireAdmin(c);
    if (denied) return denied;
    // Provider checks can exceed the HTTP idle timeout; keep one shared background check.
    void runtime.readiness.check().catch(() => undefined);
    return c.json(
      {
        models: runtime.readiness.get(),
        checking: runtime.readiness.running(),
      },
      202,
    );
  });
  app.get("/activity/by-call/:toolCallId", async (c) => {
    const toolCallId = c.req.param("toolCallId");
    if (toolCallId.length > 200)
      return c.json({ error: "Invalid tool call ID." }, 400);
    const run = await runtime.store.forToolCall(c.var.actor.id, toolCallId);
    return c.json({ activity: run ? workflowActivity(run) : null });
  });
  app.get("/activity/:id", async (c) => {
    const run = await runtime.store.forOwner(c.var.actor.id, c.req.param("id"));
    return c.json({ activity: run ? workflowActivity(run) : null });
  });
  app.get("/:id/avatar.mp4", async c=>{
    const id=c.req.param("id");
    if (!/^[a-f0-9-]{36}$/i.test(id)) return c.notFound();
    const run=await runtime.store.forOwner(c.var.actor.id,id);
    if (!run || !run.tasks.some(t=>t.role==="animador" && t.checkpoint?.calls.some(v=>v.id==="verify" && v.name==="avatar_verify_video" && v.state==="completed"))) return c.notFound();
    const task=run.tasks.find(t=>t.id==="avatar" && t.role==="animador");
    const published=task?.avatarReviews?.filter(r=>r.status==="completed") ?? [];
    const requested=c.req.query("revision");
    const original=task?.checkpoint?.calls.find(c=>c.id==="verify" && c.state==="completed")?.verificationRevisions?.at(-1);
    if (requested!==undefined && (!/^[1-9]\d{0,8}$/.test(requested) || Number(requested)!==original && !published.some(r=>r.revision===Number(requested)))) return c.notFound();
    const revision=requested===undefined ? published.at(-1)?.revision : Number(requested)===original ? undefined : Number(requested);
    const file=Bun.file(avatarPath(run,id,revision));
    if (!await file.exists()) return c.notFound();
    return videoResponse(file, c.req.header("Range"));
  });
  app.get("/:id/video/:file", async c => {
    const id = c.req.param("id");
    const taskId = /^([a-z][a-z0-9_-]{0,39})\.mp4$/.exec(c.req.param("file"))?.[1];
    if (!/^[a-f0-9-]{36}$/i.test(id) || !taskId) return c.notFound();
    const run = await runtime.store.forOwner(c.var.actor.id, id);
    const task = run?.tasks.find(candidate => candidate.id === taskId);
    if (!run || !task?.verdict?.accepted || task.status !== "completed" ||
        !task.outcome?.artifacts.includes(creativeVideoUrl(id, taskId)) ||
        !task.checkpoint?.calls.some(call => call.name === creativeVideoCheck &&
          videoDeliveryReceipt.safeParse(receiptObject(call)).success))
      return c.notFound();
    const file = Bun.file(creativeVideoPath(run, id, taskId));
    if (!await file.exists()) return c.notFound();
    return videoResponse(file, c.req.header("Range"));
  });
  app.get("/:id", async (c) => {
    const run = await runtime.store.forOwner(c.var.actor.id, c.req.param("id"));
    return run
      ? c.json(publicWorkflow(run))
      : c.json({ error: "Workflow not found." }, 404);
  });
  app.post("/:id/cancel", async (c) => {
    const run = await runtime.store.forOwner(c.var.actor.id, c.req.param("id"));
    if (!run) return c.json({ error: "Workflow not found." }, 404);
    return c.json(publicWorkflow(await runtime.engine.cancel(run, run.id)));
  });
  return app;
}
