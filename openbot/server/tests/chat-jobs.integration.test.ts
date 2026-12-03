import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { pilotExecution } from "@openbot/shared/pilot-execution";
import { locationFailureMessages } from "@openbot/shared/location-permission";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { ThreadLockBusyError } from "@openbot/toolkit/lease";
import type { TurnRunner } from "@openbot/toolkit/run-turn";
import { createApprovalStore } from "../src/approvals/store";
import { createApprovalService, type ApprovalResumeDependencies } from "../src/approvals/service";
import { createAgentProfileStore } from "../src/agents/profile-store";
import { createChannelStore } from "../src/channels/routes";
import { createThreadIdentity } from "../src/channels/thread-identity";
import { createDatabase } from "../src/db/client";
import {
  agents,
  chatJobs,
  channels,
  intelligenceChannelMappings,
  users,
  workItems,
} from "../src/db/schema";
import { createChatJobs } from "../src/openduet/chat-jobs";
import { createTaskStore } from "../src/openduet/task-store";
import { CHAT_JOB_KIND, TASK_RUNS } from "../src/proactive/engine";
import type { ExportedEvent } from "../src/telemetry/otel";
import { testDatabaseUrl } from "./support/database";

const db = createDatabase(testDatabaseUrl(), { max: 6 });
const owner = { id: "chat-jobs-" + randomUUID(), role: "user" as const };
const profiles = createAgentProfileStore(
  db,
  new URL("https://managed.example.test/ag-ui"),
);
const taskStore = createTaskStore(db);
const exported: ExportedEvent[] = [];
const board = createChatJobs(
  db,
  createChannelStore(db, profiles, createThreadIdentity("test")),
  taskStore,
  () => {},
  async () => true,
  event => exported.push(event),
);
let bot: string;
const ask = (text: string) => ({
  bot,
  text,
  key: randomUUID(),
  attachmentIds: [],
  skillIds: [],
});
const rows = () => board.list(owner.id, bot);
const turn = (run: TurnRunner, thread: string) =>
  run({
    ownerUserId: owner.id,
    agentId: bot,
    threadId: thread,
    routineId: "test",
    instruction: "prueba",
  });
beforeAll(async () => {
  await db
    .insert(users)
    .values({ id: owner.id, email: owner.id + "@example.test" });
  bot = (
    await profiles.create(owner, {
      name: "Piloto",
      title: "Piloto",
      roleDescription: "Prueba",
      visibility: "private",
    })
  ).id;
});
afterAll(async () => {
  const mine = await db
    .select({ id: intelligenceChannelMappings.channelId })
    .from(intelligenceChannelMappings)
    .where(eq(intelligenceChannelMappings.userId, owner.id));
  if (mine.length)
    await db.delete(channels).where(
      inArray(
        channels.id,
        mine.map((c) => c.id),
      ),
    );
  await db
    .delete(workItems)
    .where(sql`${workItems.payload}->>'ownerUserId' = ${owner.id}`);
  await db.delete(users).where(eq(users.id, owner.id));
  if (bot) await db.delete(agents).where(eq(agents.id, bot));
  await db.$client.close();
});

test("three jobs enter in parallel, share a model in FIFO order, and enforce the same cap on follow-ups", async () => {
  const archived = await board.create(owner, ask("Anterior"));
  await turn(
    board.wrap(async () => ({ replyText: "Listo" })),
    (await rows())[0]!.thread,
  );
  const submissions = ["A", "B", "C"].map(ask);
  await Promise.all(
    submissions.map((request) => board.create(owner, request)),
  );
  const fourth = await board.create(owner, ask("D"));
  const fifth = await board.create(owner, ask("E"));
  const sixth = await board.create(owner, ask("F"));
  expect((await rows()).filter(j => j.phase === "queued").map(j => [j.id,j.number,j.queuePosition]))
    .toEqual([[fourth,4,1],[fifth,5,2],[sixth,6,3]]);
  const query = await board.manage(owner.id,bot,"¿Qué tareas están en curso y cuáles en cola?",null);
  expect(query.answer).toContain("En cola\nLa tarea 4");
  const prepare = await board.manage(owner.id,bot,"Elimina la tarea 6",null,sixth);
  expect(prepare.confirmId).toBe(sixth);
  expect((await rows()).find(j => j.id === sixth)?.phase).toBe("queued");
  await board.control(owner.id,sixth,"delete");
  await board.control(owner.id,fifth,"pause");
  const live = (await rows()).filter((row) => row.phase === "ready");
  expect(live.map((row) => row.number)).toEqual([1, 2, 3]);
  const first = live[0]!;
  expect(
    await board.create(
      owner,
      submissions.find((request) => request.text === first.prompt)!,
    ),
  ).toBe(first.id);
  const followup = ask("Continuación");
  await board.reply(owner, archived, followup);
  await board.reply(owner, archived, followup);
  expect((await rows()).find(j => j.id === archived)).toMatchObject({phase: "queued", answer: null});

  const gates = live.map(() => Promise.withResolvers<void>());
  const releaseFirst = Promise.withResolvers<void>();
  const entered = live.map(() => Promise.withResolvers<void>());
  const order: number[] = [];
  let simultaneous = 0,
    peak = 0;
  const run = board.wrap(async ({ threadId }) => {
    const i = live.findIndex((row) => row.thread === threadId);
    entered[i]!.resolve();
    await gates[i]!.promise;
    await pilotExecution
      .getStore()!
      .useModel("compartido", undefined, async () => {
        order.push(i);
        peak = Math.max(peak, ++simultaneous);
        if (i === 0) await releaseFirst.promise;
        simultaneous--;
      });
    return { replyText: "Listo" };
  });
  const runs = live.map((job) => turn(run, job.thread));
  try {
    await Promise.all(entered.map((item) => item.promise));
    expect(
      (await rows()).filter((row) => row.phase === "running"),
    ).toHaveLength(3);
    for (const [i, job] of live.entries()) {
      gates[i]!.resolve();
      const kind = i === 0 ? "acquired" : "waiting";
      const deadline = Date.now() + 2500;
      while (
        (await rows()).find((row) => row.id === job.id)?.activity?.kind !== kind
      ) {
        if (Date.now() >= deadline) throw Error("No se registró " + kind);
        await Bun.sleep(10);
      }
    }
  } finally {
    for (const gate of gates) gate.resolve();
    releaseFirst.resolve();
    await Promise.all(runs);
  }
  expect(order).toEqual([0, 1, 2]);
  expect(peak).toBe(1);

  const promoted = (await rows()).filter(row => row.phase === "ready").sort((a,b)=>a.number-b.number);
  expect(promoted.map(row=>row.id)).toEqual([fourth,archived]);
  expect((await rows()).find(j => j.id === fifth)?.phase).toBe("queued");
  await board.control(owner.id,fifth,"resume");
  expect((await rows()).filter((row) => row.phase === "ready")).toHaveLength(3);
  const waiting = await board.create(owner,ask("G"));
  const more = await board.create(owner,ask("H"));
  await board.control(owner.id,fourth,"delete");
  expect((await rows()).find(j=>j.id===waiting)?.phase).toBe("ready");
  expect((await rows()).find(j=>j.id===more)?.phase).toBe("queued");
  await expect(turn(board.wrap(async()=>{throw Error("Ensayo");}),promoted[1]!.thread)).rejects.toThrow("Ensayo");
  expect((await rows()).find(j=>j.id===more)?.phase).toBe("ready");
  expect((await rows()).some(j=>j.id===sixth)).toBe(false);
});

test("previews exactly the requested jobs and commits a stable, atomic selection", async () => {
  const start=await rows();
  // Other fixtures in this owner's board remain part of the numbering.
  const ids=[];
  for (let i=0;i<5;i++) ids.push(await board.create(owner,ask("Ejemplo de eliminación "+i)));
  const snapshot=await rows();
  const [high,low]=[ids[4]!,ids[1]!].map(id=>snapshot.find(j=>j.id===id)!.number);
  const preview=await board.manage(owner.id,bot,"Elimina las tareas "+high+" y "+low,null);
  expect(preview.targets?.map(j=>j.id)).toEqual([ids[4]!,ids[1]!]);
  expect(preview.answer).toContain("de mayor a menor");
  expect((await rows()).length).toBe(snapshot.length);
  await expect(board.deleteSelection(owner.id,bot,[ids[0]!,randomUUID()])).rejects.toThrow("selección cambió");
  expect((await rows()).find(j=>j.id===ids[0])).toBeDefined();
  const all=await board.manage(owner.id,bot,"Elimina todas las tareas",null);
  const fresh=await board.create(owner,ask("Conservar esta nueva"));
  await board.control(owner.id,ids[0]!,"delete");
  const chosen=preview.targets!.map(j=>j.id);
  await Promise.all([board.deleteSelection(owner.id,bot,chosen),board.deleteSelection(owner.id,bot,chosen)]);
  expect((await rows()).filter(j=>chosen.includes(j.id))).toHaveLength(0);
  await board.deleteSelection(owner.id,bot,all.targets!.map(j=>j.id));
  expect((await rows()).find(j=>j.id===fresh)?.number).toBe(1);
  expect((await rows()).filter(j=>j.phase==="completed").length).toBe(start.filter(j=>j.phase==="completed").length);
});

test("exhausted chat jobs release their slots without closing a worker's active claim", async () => {
  const queueBot = (await profiles.create(owner, {
    name: "Recuperación", title: "Recuperación", roleDescription: "Prueba", visibility: "private",
  })).id;
  const send = (text: string) => board.create(owner, { ...ask(text), bot: queueBot });
  const read = () => board.list(owner.id, queueBot);
  const paused = await send("Pausada y eliminada");
  const interrupted = await send("Interrumpida y eliminada");
  const leased = await send("Último intento en ejecución");
  const hello = await send("hola");
  const second = await send("Segunda en espera");
  const third = await send("Tercera en espera");
  await db.update(chatJobs).set({ phase: "paused", intent: "delete" }).where(eq(chatJobs.id, paused));
  await db.update(chatJobs).set({ phase: "running", intent: "delete" }).where(eq(chatJobs.id, interrupted));
  await db.update(chatJobs).set({ phase: "running" }).where(eq(chatJobs.id, leased));
  const ticket = (id: string) => eq(workItems.key, "task:" + id);
  await db.update(workItems).set({ attempts: TASK_RUNS, lastError: "Ensayo" })
    .where(inArray(workItems.key, [paused, interrupted, leased].map(id => "task:" + id)));
  await db.update(workItems).set({ leaseUntil: sql`now() + interval '1 minute'` }).where(ticket(leased));
  expect((await read()).find(job => job.id === hello)?.phase).toBe("queued");

  await Promise.all([board.reconcileAbandoned(), board.reconcileAbandoned()]);
  const recovered = new Map((await read()).map(job => [job.id, job]));
  expect(recovered.has(paused)).toBe(false);
  expect(recovered.has(interrupted)).toBe(false);
  expect(recovered.get(leased)?.phase).toBe("running");
  expect(recovered.get(hello)?.phase).toBe("ready");
  expect(recovered.get(second)?.phase).toBe("ready");
  expect(recovered.get(third)?.phase).toBe("queued");

  await db.update(workItems).set({ leaseUntil: sql`now() - interval '1 second'` }).where(ticket(leased));
  await board.reconcileAbandoned();
  const final = new Map((await read()).map(job => [job.id, job]));
  expect(final.get(leased)).toMatchObject({ phase: "failed", answer: "Se agotaron los intentos de este turno." });
  expect(final.get(third)?.phase).toBe("ready");
  const [promoted] = await db.select().from(workItems).where(ticket(hello));
  expect(promoted).toMatchObject({ kind: CHAT_JOB_KIND, attempts: 0 });
  await board.wrap(async () => ({ replyText: "¡Hola!" }))({
    ownerUserId: owner.id, agentId: queueBot, threadId: final.get(hello)!.thread,
    routineId: "test", instruction: "hola",
  });
  expect((await read()).find(job => job.id === hello)).toMatchObject({ phase: "completed", answer: "¡Hola!" });
  expect(exported.filter(event => event.targetId === leased).map(event => event.eventType))
    .toEqual(["chat_job.promoted", "chat_job.attempts_exhausted", "chat_job.slot_released"]);
  expect(exported.filter(event => event.targetId === hello).map(event => event.eventType))
    .toEqual(["chat_job.promoted", "chat_job.completed"]);
});

test.each(["clean close", "duplicate terminal"])("a saved decision survives a %s and executes once after a busy continuation", async (ending) => {
  const testBot = (await profiles.create(owner, {
    name: "Aprobaciones", title: "Aprobaciones", roleDescription: "Prueba", visibility: "private",
  })).id;
  try {
    const store = createApprovalStore(db);
    const service = createApprovalService(store);
    const job = await board.create(owner, { ...ask("Generación de prueba"), bot: testBot });
    const current = async () => (await board.list(owner.id, testBot)).find(row => row.id === job)!;
    const threadId = (await current()).thread;
    const input = { ownerUserId: owner.id, agentId: testBot, threadId, routineId: "test", instruction: "Generar" };
    const terminalError = "Runner event durability failed: terminal_event_already_received";
    let requestId = "";
    const delegated = board.wrap(async ({ runId }) => {
      if (!runId) throw new Error("Missing run ID");
      const call = { runId, threadId, toolCallId: "submit", toolName: "perform_workflow_action", args: { test: true } };
      const request = await store.open({
        ...call, actorId: owner.id, botId: testBot, effect: "write", toolRef: "fixture/render",
        scope: "avatar", actionDigest: randomUUID(), continuation: {
          ...call, messages: [], state: {}, context: [], forwardedProps: {},
        },
      });
      requestId = request.id;
      // The person already clicked; the transport has still not delivered its interrupt.
      await service.decide(owner.id, requestId, "allow_once");
      if (ending === "duplicate terminal") throw new Error(terminalError);
      return { replyText: "Cerrado prematuramente" };
    });
    await expect(delegated(input)).rejects.toBeInstanceOf(HeadlessToolSuspension);
    expect((await current()).phase).toBe("input");
    let executions = 0, attempts = 0;
    const resumed = board.wrap(async () => {
      if (++attempts === 1) throw new ThreadLockBusyError("another turn");
      return { replyText: "Video listo" };
    });
    const deps: ApprovalResumeDependencies = {
      validate: async action => action,
      execute: async () => ({ job: ++executions }),
      continue: async ({ continuation, messageId, result }) => {
        await resumed({ ...input, routineId: "approval", continuation: { snapshot: continuation, messageId, result } });
      },
    };
    await expect(service.resume(owner.id, requestId, deps)).rejects.toBeInstanceOf(ThreadLockBusyError);
    expect((await current()).phase).toBe("input");
    await service.resume(owner.id, requestId, deps);
    await service.resume(owner.id, requestId, deps);
    expect(executions).toBe(1);
    expect(attempts).toBe(2);
    expect((await store.get(owner.id, requestId)).status).toBe("completed");
    expect(await current()).toMatchObject({ phase: "completed", answer: "Video listo" });

    // Even a terminal-event collision must fail normally without this turn's decision.
    const prior = (await store.get(owner.id, requestId)).action;
    const otherRun = randomUUID();
    await store.open({
      ...prior, runId: otherRun, actionDigest: randomUUID(),
      continuation: { ...prior.continuation!, runId: otherRun },
    });
    await board.reply(owner, job, { ...ask("Otro turno"), bot: testBot });
    const broken = board.wrap(async () => { throw new Error(terminalError); });
    await expect(broken(input)).rejects.toThrow(terminalError);
    expect(await current()).toMatchObject({phase: "failed", answer: null});
    await board.reply(owner, job, { ...ask("Revisar el mismo video"), bot: testBot });
    const failedReview = board.wrap(async () => {
      pilotExecution.getStore()!.recordWorkflowResult!("failed", "Recibí el video, pero no pude verificar todos los movimientos pedidos.");
      return { replyText: "Texto acumulado de dos turnos del transporte" };
    });
    const review = await failedReview({...input, runId: randomUUID()});
    expect(review.replyText).toBe("Recibí el video, pero no pude verificar todos los movimientos pedidos.");
    expect(await current()).toMatchObject({phase: "failed", answer: review.replyText});
    const followUp = { ...ask("Una solicitud nueva"), bot: testBot };
    await board.reply(owner, job, followUp);
    const fresh = board.wrap(async () => ({ replyText: "Respuesta de la nueva solicitud" }));
    await fresh({...input, runId: randomUUID()});
    await board.reply(owner, job, followUp);
    expect(await current()).toMatchObject({phase: "completed", answer: "Respuesta de la nueva solicitud"});
  } finally {
    await db.delete(agents).where(eq(agents.id, testBot));
  }
});

test("a denied location request is visible as a failed task and never reaches a worker", async () => {
  const request = ask("¿Dónde estoy?");
  const id = await board.create(owner, request, "denied");
  expect(await board.create(owner, request, "denied")).toBe(id);
  expect((await rows()).find((job) => job.id === id)).toMatchObject({
    prompt: request.text,
    phase: "failed",
    answer: locationFailureMessages.denied,
  });
  expect(await taskStore.get(owner.id, id)).toMatchObject({
    status: "failed",
    failure: locationFailureMessages.denied,
  });
  const tickets = await db.select({ key: workItems.key }).from(workItems)
    .where(sql`${workItems.payload}->>'taskId' = ${id}`);
  expect(tickets).toEqual([]);
});
