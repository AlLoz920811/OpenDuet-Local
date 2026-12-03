import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { and, asc, desc, eq, inArray, isNull, ne, notInArray, sql } from "drizzle-orm";
import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import {
  pilotExecution,
  type PilotExecution,
} from "@openbot/shared/pilot-execution";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { ThreadLockBusyError } from "@openbot/toolkit/lease";
import type { TurnRunner } from "@openbot/toolkit/run-turn";
import type { AppVariables } from "../auth/guards";
import type { AgentActor } from "../agents/profile-types";
import type { ChannelStore } from "../channels/routes";
import type { Database } from "../db/client";
import type { EventExporter } from "../telemetry/otel";
import {
  chatJobs as jobs,
  chatJobEvents as events,
  attachments,
  approvalRequests,
  multiAgentRuns,
  openduetTasks,
  workItems,
} from "../db/schema";
import { CHAT_JOB_KIND, TASK_RUNS } from "../proactive/engine";
import { managementIntent, managementSkillSlug, deletionCandidates, deletionQuestion, progressAnswer, progressSelection } from "@openbot/shared/chat-job-management";
import { taskCaption } from "@openbot/shared/chat-job-title";
import { type LocationFailure, locationFailureMessages } from "@openbot/shared/location-permission";
import type { TaskStore } from "./task-store";
import { legacyJoinedWorkflowId, recoverJoinedWorkflowAnswer } from "./multiagent/progress-result";
import { knownFailureCause } from "./failure-summary";

const terminal = ["completed", "failed", "deleted"];
const maxOpenJobs = 3;
const queuedKind = CHAT_JOB_KIND + ".queued";
const abandonedJob = sql`
  j.phase in ('ready', 'running', 'paused')
  and exists (
    select 1 from work_items w
    where w.kind = ${CHAT_JOB_KIND} and w.payload->>'taskId' = j.id
      and w.finished_at is null and w.attempts >= ${TASK_RUNS}
      and (w.lease_until is null or w.lease_until <= statement_timestamp())
  )
  and not exists (
    select 1 from work_items w
    where w.payload->>'taskId' = j.id and w.finished_at is null
      and (w.lease_until > statement_timestamp()
        or (w.kind in (${CHAT_JOB_KIND}, ${queuedKind}) and w.attempts < ${TASK_RUNS}))
  )`;
type JobTransaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
class JobConflict extends Error {}
const ask = z.object({
  bot: z.string().min(1).max(200),
  key: z.string().uuid(),
  text: z.string().trim().max(16000),
  attachmentIds: z.array(z.string().uuid()).max(8).default([]),
  skillIds: z.array(z.string().min(1).max(150)).max(16).default([]),
});
type Ask = z.infer<typeof ask>;

/** FIFO for real calls to the same model in this local pilot. Other models and users advance independently. */
export function createChatJobs(
  db: Database,
  channels: Pick<ChannelStore, "create" | "direct" | "get">,
  tasks: Pick<TaskStore, "create" | "pendingQuestions">,
  wake: () => void,
  hasManagementSkill: (bot: string) => Promise<boolean> = async () => false,
  exportEvent?: EventExporter["emit"],
) {
  const tails = new Map<string, Promise<void>>();
  function emitQueueEvent(eventType: string, id: string, payload: Record<string, string | number> = {}) {
    exportEvent?.({
      eventType,
      targetType: "chat_job",
      targetId: id,
      initiatorKind: "system",
      surface: "bot",
      payload,
    });
  }
  const scope = (owner: string, bot: string) =>
    and(eq(jobs.owner, owner), eq(jobs.bot, bot));
  // Admission, slot release and promotion share a transaction across server instances.
  // Only promoted tickets have the kind consumed by the worker, including after a restart.
  async function change<T>(owner: string, write: (tx: JobTransaction) => Promise<[T, string | null]>) {
    const result = await db.transaction(async tx => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${owner}),hashtext('chat-jobs'))`);
      const [value, bot] = await write(tx);
      if (!bot) return { value, exhausted: [], promoted: [] };
      // A worker can spend its final claim before reaching wrap(), leaving no turn to close the slot.
      const exhausted = await tx.execute<{ id: string; phase: string }>(sql`
        update openduet_chat_jobs j set
          phase = case when j.intent = 'delete' then 'deleted' else 'failed' end,
          answer = case when j.intent = 'delete' then j.answer
            else coalesce(j.answer, 'Se agotaron los intentos de este turno.') end
        where j.owner = ${owner} and j.bot = ${bot} and ${abandonedJob}
        returning j.id, j.phase
      `);
      const promoted = await tx.execute<{ id: string }>(sql`
        with next_jobs as (
          select j.id, w.key from openduet_chat_jobs j
          join work_items w on w.kind = ${queuedKind} and w.payload->>'taskId' = j.id and w.finished_at is null
          where j.owner = ${owner} and j.bot = ${bot} and j.phase = 'queued' and j.intent = 'run'
          order by w.created_at, w.key
          limit (select greatest(0, ${maxOpenJobs} - count(*)) from openduet_chat_jobs
                 where owner = ${owner} and bot = ${bot} and phase not in ('queued','completed','failed','deleted'))
        ), tickets as (
          update work_items w set kind = ${CHAT_JOB_KIND}, run_at = clock_timestamp()
          from next_jobs n where w.kind = ${queuedKind} and w.key = n.key returning n.id
        )
        update openduet_chat_jobs j set phase = 'ready' from tickets t where j.id = t.id returning j.id
      `);
      return { value, exhausted, promoted };
    });
    for (const { id, phase } of result.exhausted) {
      if (phase !== "failed") continue;
      emitQueueEvent("chat_job.attempts_exhausted", id, { max_attempts: TASK_RUNS });
      emitQueueEvent("chat_job.slot_released", id, { reason: "attempts_exhausted" });
    }
    for (const { id } of result.promoted) {
      emitQueueEvent("chat_job.promoted", id, { from_phase: "queued", to_phase: "ready" });
      wake();
    }
    return result.value;
  }
  async function reconcileAbandoned() {
    const affected = await db.execute<{ owner: string; bot: string }>(sql`
      select distinct j.owner, j.bot from openduet_chat_jobs j where ${abandonedJob}
    `);
    for (const { owner, bot } of affected) {
      await change(owner, async () => [undefined, bot]);
    }
  }
  async function append(job: string, kind: string, resource: string) {
    await db
      .insert(events)
      .values({ id: randomUUID(), job, kind, resource, at: new Date() });
  }
  async function home(actor: AgentActor, bot: string) {
    const [first] = await db
      .select({ parent: openduetTasks.fromChannelId })
      .from(jobs)
      .innerJoin(openduetTasks, eq(jobs.id, openduetTasks.id))
      .where(scope(actor.id, bot))
      .orderBy(asc(jobs.created))
      .limit(1);
    return (
      (first?.parent ? await channels.get(actor, first.parent) : null) ??
      channels.direct(actor, bot)
    );
  }
  async function create(actor: AgentActor, input: Ask, locationFailure?: LocationFailure) {
    if (!input.text && !input.attachmentIds.length)
      throw new JobConflict("Escribe un mensaje o adjunta un archivo.");
    const main = await home(actor, input.bot);
    return change<string>(actor.id, async (tx) => {
      const [old] = await tx
        .select()
        .from(jobs)
        .where(and(eq(jobs.owner, actor.id), eq(jobs.clientKey, input.key)));
      if (old) {
        if (old.prompt !== input.text || old.bot !== input.bot)
          throw new JobConflict("Este envío ya pertenece a otro trabajo.");
        return [old.id, null];
      }
      const live = await tx
        .select({ cohort: jobs.cohort })
        .from(jobs)
        .where(
          and(
            scope(actor.id, input.bot),
            sql`${jobs.phase} not in ('completed','failed','deleted')`,
          ),
        )
        .orderBy(asc(jobs.created)).limit(1);
      const channel = await channels.create(actor, [input.bot], tx);
      const title = taskCaption(input.text);
      const task = await tasks.create(
        {
          ownerUserId: actor.id,
          botId: input.bot,
          channelId: channel.id,
          title,
          why: null,
          origin: "asked",
          suggestionId: null,
          sourceApp: null,
          sourceLink: null,
          fromChannelId: main.id,
        },
        tx,
      );
      const cohort = live[0]?.cohort ?? task.id;
      if (live.length)
        await tx
          .update(jobs)
          .set({ labeled: true })
          .where(and(scope(actor.id, input.bot), eq(jobs.cohort, cohort)));
      await tx
        .insert(jobs)
        .values({
          id: task.id,
          owner: actor.id,
          bot: input.bot,
          thread: channel.threadId,
          clientKey: input.key,
          cohort,
          labeled: live.length > 0,
          prompt: input.text,
          phase: locationFailure ? "failed" : "queued",
          ...(locationFailure ? { answer: locationFailureMessages[locationFailure] } : {}),
          created: sql`clock_timestamp()`,
        });
      // A refused location request is a terminal response, so it has no worker ticket.
      if (locationFailure) return [task.id, null];
      if (input.attachmentIds.length) {
        const moved = await tx
          .update(attachments)
          .set({ channelId: channel.id, attachedAt: new Date() })
          .where(
            and(
              eq(attachments.channelId, main.id),
              eq(attachments.uploadedBy, actor.id),
              isNull(attachments.attachedAt),
              inArray(attachments.id, input.attachmentIds),
            ),
          )
          .returning({ id: attachments.id });
        if (moved.length !== input.attachmentIds.length)
          throw new JobConflict("Vuelve a adjuntar el archivo en el chat.");
      }
      await tx
        .insert(workItems)
        .values({
          kind: queuedKind,
          createdAt: sql`clock_timestamp()`,
          key: "task:" + task.id,
          payload: {
            ownerUserId: actor.id,
            taskId: task.id,
            text: input.text || "Revisa los archivos adjuntos.",
            attachmentIds: input.attachmentIds,
            skillIds: input.skillIds,
          },
        });
      return [task.id, input.bot];
    });
  }
  async function recoveredAnswers(owner: string, bot: string, rows: {thread:string; answer:string | null; phase:string}[]) {
    const candidates = rows.filter(row => row.phase === "completed" && legacyJoinedWorkflowId(row.answer));
    const answers = new Map<string,string>();
    if (!candidates.length) return answers;
    const runIds = candidates.map(row => legacyJoinedWorkflowId(row.answer)!);
    const stored = await db.select({thread:multiAgentRuns.threadId, document:multiAgentRuns.document})
      .from(multiAgentRuns).where(and(eq(multiAgentRuns.ownerId, owner), eq(multiAgentRuns.botId, bot), inArray(multiAgentRuns.id, runIds)));
    const byThread = new Map(candidates.map(row => [row.thread,row.answer]));
    for (const run of stored) {
      const original = byThread.get(run.thread);
      if (!original) continue;
      const recovered = recoverJoinedWorkflowAnswer(original,run.document);
      if (recovered && recovered !== original) answers.set(run.thread,recovered);
    }
    return answers;
  }
  async function list(owner: string, bot: string, openOnly = false) {
    const visible = and(scope(owner, bot), openOnly
      ? sql`${jobs.phase} not in ('completed','failed','deleted')` : ne(jobs.phase, "deleted"));
    const rows = await db
      .select({
        id: jobs.id,
        cohort: jobs.cohort,
        labeled: jobs.labeled,
        title: openduetTasks.title,
        channel: openduetTasks.channelId,
        thread: jobs.thread,
        prompt: jobs.prompt,
        intent: jobs.intent,
        phase: jobs.phase,
        answer: jobs.answer,
        created: jobs.created,
        admission: sql<string>`extract(epoch from coalesce((select max(e.at) from openduet_chat_job_events e
          where e.job = ${jobs.id} and e.kind = 'submitted'), ${jobs.created}))`,
      })
      .from(jobs)
      .innerJoin(openduetTasks, eq(jobs.id, openduetTasks.id))
      .where(visible)
      .orderBy(asc(jobs.created), asc(jobs.id));
    const recovered = await recoveredAnswers(owner, bot, rows);
    const numbers = new Map<string, number>();
    const openRows = rows.filter(j => !terminal.includes(j.phase) && j.intent !== "delete")
      .sort((a,b) => Number(a.phase === "queued") - Number(b.phase === "queued") ||
        Number(a.phase === "queued" && a.intent === "pause") - Number(b.phase === "queued" && b.intent === "pause") ||
        Number(a.admission) - Number(b.admission) || a.id.localeCompare(b.id));
    const positions = new Map(openRows.map((row, i) => [row.id, i + 1]));
    const queued = new Map(openRows.filter(j => j.phase === "queued").map((row, i) => [row.id, i + 1]));
    const recent = rows.length
      ? await db
          .selectDistinctOn([events.job], {job: events.job, kind: events.kind, resource: events.resource})
          .from(events)
          .innerJoin(jobs, eq(jobs.id, events.job))
          .where(visible)
          .orderBy(events.job, desc(events.at), desc(events.id))
      : [];
    const last = new Map(recent.map((e) => [e.job, e]));
    return rows.map((row) => {
      const number = 1 + (numbers.get(row.cohort) ?? 0);
      numbers.set(row.cohort, number);
      const ev = last.get(row.id);
      return {
        ...row,
        answer: recovered.get(row.thread) ?? row.answer,
        title: row.title === row.prompt.replace(/\s+/g, " ").slice(0,76) ? taskCaption(row.prompt) : row.title,
        number: positions.get(row.id) ?? number,
        queuePosition: queued.get(row.id) ?? null,
        activity: ev ? { kind: ev.kind, resource: ev.resource } : null,
      };
    });
  }
  async function applyControl(tx: JobTransaction, j: typeof jobs.$inferSelect, action: "pause" | "resume" | "delete") {
      if (
        j.phase === "deleted" ||
        (j.intent === "delete" && action === "delete")
      )
        return;
      if (
        j.intent === "delete" ||
        (action !== "delete" && terminal.includes(j.phase))
      )
        throw new JobConflict("El trabajo ya terminó.");
      const intent = action === "resume" ? "run" : action;
      const inactive = ["queued", "ready", "input", ...terminal].includes(j.phase);
      const phase =
        action === "delete" && inactive
          ? "deleted"
          : action === "pause" && j.phase === "ready"
            ? "paused"
            : j.phase;
      await tx.update(jobs).set({ intent, phase }).where(eq(jobs.id, j.id));
      if (phase === "deleted" && j.phase === "queued") {
        await tx.update(workItems).set({ finishedAt: new Date() }).where(and(
          eq(workItems.kind, queuedKind), sql`${workItems.payload}->>'taskId' = ${j.id}`, isNull(workItems.finishedAt)));
      }
  }
  async function deleteSelection(owner: string, bot: string, ids: string[], historyOnly = false) {
    return change<boolean>(owner, async tx => {
      const selected = await tx.select().from(jobs).where(and(scope(owner,bot),inArray(jobs.id,ids))).for("update");
      const byId = new Map(selected.map(j => [j.id,j]));
      if (byId.size !== ids.length || selected.some(j => j.phase !== "deleted" && j.intent !== "delete" && terminal.includes(j.phase) !== historyOnly))
        throw new JobConflict("La selección cambió desde que te pregunté. Revisa las tareas actuales y vuelve a elegir.");
      for (const id of ids) await applyControl(tx,byId.get(id)!,"delete");
      return [true,bot];
    });
  }
  async function control(
    owner: string,
    id: string,
    action: "pause" | "resume" | "delete",
  ) {
    return change<boolean>(owner, async (tx) => {
      const [j] = await tx
        .select()
        .from(jobs)
        .where(and(eq(jobs.id, id), eq(jobs.owner, owner)))
        .for("update");
      if (!j) return [false, null];
      await applyControl(tx,j,action);
      return [true, j.bot];
    });
  }
  async function reply(actor: AgentActor, id: string, input: Ask) {
    const questions = await tasks.pendingQuestions(actor.id, id);
    const resumeInput = await change<boolean>(actor.id, async (tx) => {
      const [job] = await tx
        .select()
        .from(jobs)
        .where(and(eq(jobs.owner, actor.id), eq(jobs.id, id)))
        .for("update");
      if (!job || job.bot !== input.bot || job.intent === "delete")
        throw new JobConflict("El trabajo ya no está disponible.");
      const key = "task:" + id + ":reply:" + input.key;
      const [seen] = await tx
        .select({ key: workItems.key })
        .from(workItems)
        .where(and(inArray(workItems.kind, [CHAT_JOB_KIND, queuedKind]), eq(workItems.key, key)));
      if (seen) return [false, null];
      if (!["input", "completed", "failed"].includes(job.phase))
        throw new JobConflict(
          "Espera a que termine el paso actual para responder a este trabajo.",
        );
      const others = await tx
        .select({ id: jobs.id, cohort: jobs.cohort })
        .from(jobs)
        .where(
          and(
            scope(actor.id, input.bot),
            ne(jobs.id, id),
            sql`${jobs.phase} not in ('completed','failed','deleted')`,
          ),
        );
      if (others.length)
        await tx
          .update(jobs)
          .set({ labeled: true })
          .where(eq(jobs.id, others[0].id));
      const [task] = await tx
        .select()
        .from(openduetTasks)
        .where(eq(openduetTasks.id, id));
      if (input.attachmentIds.length) {
        const moved = await tx
          .update(attachments)
          .set({ channelId: task.channelId, attachedAt: new Date() })
          .where(
            and(
              eq(attachments.channelId, task.fromChannelId!),
              eq(attachments.uploadedBy, actor.id),
              isNull(attachments.attachedAt),
              inArray(attachments.id, input.attachmentIds),
            ),
          )
          .returning({ id: attachments.id });
        if (moved.length !== input.attachmentIds.length)
          throw new JobConflict("Vuelve a adjuntar el archivo.");
      }
      if (job.phase !== "input" && input.text) await tx.update(openduetTasks).set({title:taskCaption(input.text)}).where(eq(openduetTasks.id,id));
      if (job.phase !== "input") await tx.insert(events).values({
        id: randomUUID(), job: id, kind: "submitted", resource: "board", at: sql`clock_timestamp()`,
      });
      await tx
        .update(jobs)
        .set({
          phase: job.phase === "input" ? "ready" : "queued",
          ...(job.phase === "input" ? {} : { answer: null }),
          intent: "run",
          cohort: others[0]?.cohort ?? job.cohort,
          labeled: others.length ? true : job.labeled,
        })
        .where(eq(jobs.id, id));
      await tx
        .insert(workItems)
        .values({
          kind: job.phase === "input" ? CHAT_JOB_KIND : queuedKind,
          createdAt: sql`clock_timestamp()`,
          key,
          payload: {
            ownerUserId: actor.id,
            taskId: id,
            text: input.text,
            reply: input.text || "Archivos adjuntos",
            inputId: input.key,
            messageId: input.key,
            followup: true,
            questionIds: questions,
            attachmentIds: input.attachmentIds,
            skillIds: input.skillIds,
          },
        });
      return [job.phase === "input", input.bot];
    });
    // An input continuation already owns a slot and therefore needed no promotion.
    // The worker claims by durable key, even when two wake-ups coincide.
    if (resumeInput) wake();
  }
  function wrap(run: TurnRunner): TurnRunner {
    return async (input) => {
      const [job] = await db
        .select()
        .from(jobs)
        .where(
          and(
            eq(jobs.thread, input.threadId),
            eq(jobs.owner, input.ownerUserId),
          ),
        );
      if (!job) return run(input);
      const where = eq(jobs.id, job.id);
      if (job.phase === "queued") throw new ThreadLockBusyError("En cola");
      const finish = async (phase: string, answer?: string) => {
        const committed = await change(job.owner, async tx => {
          const [updated] = await tx.update(jobs).set({
            phase: sql`case when ${jobs.intent} = 'delete' then 'deleted' else ${phase} end`,
            ...(answer === undefined ? {} : { answer }),
          }).where(and(where, notInArray(jobs.phase, terminal))).returning({ phase: jobs.phase });
          return [updated?.phase, job.bot];
        });
        if (committed === "completed") emitQueueEvent("chat_job.completed", job.id);
      };
      if (job.intent === "delete" || job.phase === "deleted") {
        await finish("deleted");
        return { replyText: "" };
      }
      if (job.phase === "completed") {
        const recovered = await recoveredAnswers(job.owner, job.bot, [job]);
        return { replyText: recovered.get(job.thread) ?? job.answer ?? "" };
      }
      if (job.phase === "failed") throw new JobConflict("El trabajo ya terminó.");
      const runId = input.runId ?? randomUUID();
      // A terminal stream event may race the interrupt after the gate committed it.
      // Only a decision from this exact turn can keep this work item open.
      const pendingDecision = async () => {
        const [request] = await db.select({ id: approvalRequests.id }).from(approvalRequests)
          .where(and(
            eq(approvalRequests.ownerUserId, job.owner),
            eq(approvalRequests.runId, runId),
            ne(approvalRequests.status, "completed"),
            sql`${approvalRequests.action}->>'botId' = ${job.bot}`,
            sql`${approvalRequests.action}->>'threadId' = ${job.thread}`,
          )).orderBy(asc(approvalRequests.createdAt), asc(approvalRequests.id)).limit(1);
        if (request) return new HeadlessToolSuspension("La acción tiene una aprobación registrada.", {
          kind: "approval", approvalId: request.id, requestId: request.id,
        });
      };
      const update = async (phase: string, answer?: string) => {
        await db
          .update(jobs)
          .set({ phase, ...(answer === undefined ? {} : { answer }) })
          .where(and(where, notInArray(jobs.phase, terminal)));
      };
      const intent = async () =>
        (await db.select({ value: jobs.intent }).from(jobs).where(where))[0]
          ?.value;
      const checkpoint = async (signal?: AbortSignal) => {
        let state = await intent();
        if (state === "pause") await update("paused");
        while (state === "pause") {
          await sleep(250, undefined, { signal: signal ?? input.signal });
          state = await intent();
        }
        if (state !== "run") throw new Error("Trabajo eliminado.");
        (signal ?? input.signal)?.throwIfAborted();
        await db
          .update(jobs)
          .set({ phase: "running" })
          .where(and(where, inArray(jobs.phase, ["ready", "paused", "input"])));
      };
      const delivery: { phase: "completed" | "failed"; text?: string } = { phase: "completed" };
      const context: PilotExecution = {
        checkpoint,
        recordWorkflowResult(phase, text) { delivery.phase = phase; delivery.text = text; },
        async useModel(model, signal, op) {
          const resource = "model:" + model;
          const key = job.owner + ":" + resource;
          for (;;) {
            await checkpoint(signal);
            const previous = tails.get(key);
            let release!: () => void;
            const next = new Promise<void>((resolve) => {
              release = resolve;
            });
            tails.set(key, next);
            try {
              if (previous) {
                await append(job.id, "waiting", resource);
                await previous;
              }
              if ((await intent()) !== "run") continue;
              signal?.throwIfAborted();
              await append(job.id, "acquired", resource);
              try {
                return await op();
              } finally {
                await append(job.id, "released", resource);
              }
            } finally {
              release();
              if (tails.get(key) === next) tails.delete(key);
            }
          }
        },
      };
      try {
        await checkpoint(input.signal);
        await update("running");
        const result = await pilotExecution.run(context, () => run({ ...input, runId }));
        await checkpoint(input.signal);
        const waiting = await pendingDecision();
        if (waiting) throw waiting;
        const replyText = delivery.text ?? result.replyText;
        await finish(delivery.phase, replyText);
        return { ...result, replyText };
      } catch (error) {
        if ((await intent()) === "delete") {
          await finish("deleted");
          return { replyText: "" };
        }
        if (error instanceof Error && error.message.includes("terminal_event_already_received")) {
          const waiting = await pendingDecision();
          if (waiting) {
            await update("input");
            throw waiting;
          }
        }
        if (error instanceof HeadlessToolSuspension) await update("input");
        else if (error instanceof ThreadLockBusyError) await update(input.continuation ? "input" : "ready");
        else {
          const cause = job.bot === "openduet" && !input.signal?.aborted
            ? knownFailureCause(error) ?? "La ejecución se interrumpió sin una causa específica registrada."
            : undefined;
          await finish("failed", delivery.phase === "failed" ? delivery.text :
            cause ? "El turno terminó con un fallo. " + cause : undefined);
        }
        throw error;
      }
    };
  }
  async function manage(owner: string, bot: string, text: string, selected: string | null, expected?: string | string[], references: string[] = []) {
    if (!await hasManagementSkill(bot)) throw new JobConflict("La habilidad de gestión de tareas no está asignada a este orquestador.");
    const intent = managementIntent(text);
    if (!intent || intent.action === "help") return { answer: "Puedes preguntarme qué tareas están en curso o en cola. Para quitarlas, dime, por ejemplo, «elimina la tarea 4 y 2» o «elimina todas las tareas»." };
    const openOnly = intent.action === "delete" || ["all", "queued", "running"].includes(String(intent.target));
    const board = await list(owner, bot, openOnly);
    if (intent.action === "delete") {
      const candidates = deletionCandidates(intent.target,board,selected,references);
      const preview = typeof expected === "string" ? [expected] : expected;
      if (!candidates.length) {
        if (!board.some(j => j.intent !== "delete")) return {answer:"Ahora no hay tareas en curso ni en cola para eliminar."};
        return {answer:"No pude identificar todas las tareas que pediste. ¿Qué números quieres eliminar?"};
      }
      if (preview && (candidates.length !== preview.length || candidates.some((j,i) => j.id !== preview[i])))
        return {answer:"El tablero cambió mientras leía tu mensaje. Revisa los números actuales y vuelve a elegir."};
      const targets = candidates.map(({id,number,title}) => ({id,number,title}));
      return {targets, ...(targets.length === 1 ? {confirmId:targets[0]!.id,title:targets[0]!.title} : {}),
        answer:deletionQuestion(targets, "all" in intent.target)};
    }
    const snapshot = board.map(({id, thread, cohort, number, title, intent, phase, activity, queuePosition}) =>
      ({id, thread, cohort, number, title, intent, phase, activity, queuePosition}));
    const reference = progressSelection(intent.target,snapshot,selected);
    return { jobs: snapshot, references:reference.notices.length ? [] : reference.found.map(j=>j.id), answer: progressAnswer(intent.target, snapshot, selected) };
  }
  return { home, create, list, control, deleteSelection, wrap, reply, manage, reconcileAbandoned };
}
export type ChatJobs = ReturnType<typeof createChatJobs>;
export function chatJobRoutes(
  service: ChatJobs,
  auth: MiddlewareHandler<{ Variables: AppVariables }>,
) {
  const app = new Hono<{ Variables: AppVariables }>();
  app.use("*", auth, bodyLimit({ maxSize: 80_000 }));
  app.onError((e, c) =>
    e instanceof JobConflict
      ? c.json({ error: e.message }, 409)
      : c.json({ error: "No se pudo actualizar el trabajo." }, 503),
  );
  app.get("/home", async (c) =>
    c.json({
      channel: await service.home(
        c.var.actor,
        c.req.query("bot") ?? "openduet",
      ),
    }),
  );
  app.get("/", async (c) =>
    c.json({
      jobs: await service.list(
        c.var.actor.id,
        c.req.query("bot") ?? "openduet",
      ),
    }),
  );
  app.post("/", async (c) => {
    const data = ask.safeParse(await c.req.json().catch(() => null));
    if (!data.success)
      return c.json({ error: "Escribe una instrucción válida." }, 400);
    return c.json({ id: await service.create(c.var.actor, data.data) }, 201);
  });
  app.post("/location-failure", async (c) => {
    const data = ask.pick({ bot: true, key: true }).extend({
      text: ask.shape.text.min(1),
      failure: z.enum(["denied", "unavailable"]),
    }).safeParse(await c.req.json().catch(() => null));
    if (!data.success)
      return c.json({ error: "No se pudo registrar el resultado del permiso de ubicación." }, 400);
    const { failure, ...request } = data.data;
    const id = await service.create(c.var.actor, { ...request, attachmentIds: [], skillIds: [] }, failure);
    return c.json({ id }, 201);
  });
  app.post("/skills/" + managementSkillSlug, async c => {
    const parsed = z.object({ bot: ask.shape.bot, text: z.string().max(4000), selected: z.string().nullable().optional(), expected: z.union([z.string(),z.array(z.string())]).optional(), references:z.array(z.string().uuid()).optional() })
      .safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({error:"Consulta inválida."},400);
    const {bot,text,selected,expected,references} = parsed.data;
    return c.json({result: await service.manage(c.var.actor.id,bot,text,selected ?? null,expected,references)});
  });
  app.post("/delete-selection", async c => {
    const input = z.object({bot:ask.shape.bot,historyOnly:z.boolean().optional(),ids:z.array(z.string().uuid()).nonempty().refine(ids => new Set(ids).size === ids.length)});
    const parsed = input.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({error:"Elige las tareas que quieres eliminar."},400);
    return c.json({ok:await service.deleteSelection(c.var.actor.id,parsed.data.bot,parsed.data.ids,parsed.data.historyOnly)});
  });
  app.post("/:id/reply", async (c) => {
    const data = ask.safeParse(await c.req.json().catch(() => null));
    if (!data.success) return c.json({ error: "Mensaje inválido." }, 400);
    await service.reply(c.var.actor, c.req.param("id"), data.data);
    return c.json({ ok: true });
  });
  app.post("/:id/:action", async (c) => {
    const act = z
      .enum(["pause", "resume", "delete"])
      .safeParse(c.req.param("action"));
    if (!act.success) return c.notFound();
    return (await service.control(c.var.actor.id, c.req.param("id"), act.data))
      ? c.json({ ok: true })
      : c.notFound();
  });
  return app;
}
