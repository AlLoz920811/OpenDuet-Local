/** Local synthetic UI fixture. Never starts an engine, model or tool. Remove only its own row. */
import { and, eq } from "drizzle-orm";
import { createDatabase } from "../src/db/client";
import { multiAgentRuns } from "../src/db/schema";
import { createWorkflowStore } from "../src/openduet/multiagent/store";
import { agentModels } from "../src/openduet/multiagent/contracts";

const db = createDatabase(process.env.DATABASE_URL!);
const store = createWorkflowStore(db);
const ownerId = "dev-local-user";
const requestKey = "ui-observability-synthetic-20261109";
const action = process.argv[2];
const own = and(
  eq(multiAgentRuns.ownerId, ownerId),
  eq(multiAgentRuns.requestKey, requestKey),
);
try {
  const [existing] = await db.select().from(multiAgentRuns).where(own);
  if (action === "create") {
    if (existing)
      throw new Error(
        "Fixture already exists; use its next stage or remove it.",
      );
    const [base] = await store.list(ownerId);
    if (!base)
      throw new Error("No local workflow to identify the authorized bot.");
    const scope = { ownerId, botId: base.botId, threadId: requestKey };
    const run = await store.create(scope, requestKey, requestKey, {
      objective: "Prueba de observabilidad · datos sintéticos",
      tasks: [
        {
          id: "plan",
          role: "architect",
          objective: "Definir el plan de una aplicación de prueba",
          acceptance: ["Plan revisado"],
          dependsOn: [],
        },
        {
          id: "build",
          role: "developer",
          objective: "Implementar la aplicación de prueba",
          acceptance: ["Resultado verificado"],
          dependsOn: ["plan"],
        },
      ],
    });
    await store.update(scope, run.id, (doc) => {
      doc.status = "running";
      doc.tasks[0]!.status = "completed";
      doc.tasks[0]!.attempt = 1;
      doc.tasks[0]!.outcome = {
        text: "Plan sintético para comprobar la interfaz.",
        evidence: ["Criterio de prueba satisfecho"],
        artifacts: [],
      };
      doc.tasks[0]!.verdict = {
        accepted: true,
        feedback: "Verificación sintética",
      };
      doc.tasks[1]!.status = "running";
      doc.tasks[1]!.attempt = 1;
      doc.events.push({
        at: new Date().toISOString(),
        taskId: "build",
        type: "agent.started",
        model: agentModels.developer.model,
      });
    });
    console.log(JSON.stringify({ fixtureId: run.id, status: "running" }));
  } else {
    if (!existing || existing.document.sourceRunId !== requestKey)
      throw new Error("Exact synthetic fixture not found.");
    if (action === "remove") {
      await db
        .delete(multiAgentRuns)
        .where(and(own, eq(multiAgentRuns.id, existing.id)));
      console.log(JSON.stringify({ removed: existing.id }));
    } else {
      const scope = {
        ownerId,
        botId: existing.botId,
        threadId: existing.threadId,
      };
      const run = await store.update(scope, existing.id, (doc) => {
        const task = doc.tasks[1]!;
        if (action === "wait") {
          doc.status = "waiting";
          task.status = "waiting";
          task.checkpoint = {
            input: [],
            steps: 1,
            calls: [
              {
                id: "synthetic-call",
                name: "run_command",
                args: {},
                state: "waiting",
              },
            ],
          };
          task.reason =
            "Permiso de prueba pendiente; no se ejecutará ningún comando.";
        } else if (action === "review") {
          doc.status = "running";
          task.status = "reviewing";
          delete task.checkpoint;
          delete task.reason;
          task.outcome = {
            text: "Aplicación de ejemplo simulada; no se crearon archivos.",
            evidence: ["Datos de prueba de interfaz"],
            artifacts: [],
          };
        } else if (action === "complete") {
          doc.status = "completed";
          task.status = "completed";
          task.verdict = {
            accepted: true,
            feedback: "Criterio sintético satisfecho",
          };
          doc.events.push({
            at: new Date().toISOString(),
            taskId: task.id,
            type: "evaluation.accepted",
            model: agentModels.evaluator.model,
          });
        } else throw new Error("Unknown fixture action.");
      });
      console.log(
        JSON.stringify({
          fixtureId: run.id,
          status: run.status,
          task: run.tasks[1]!.status,
        }),
      );
    }
  }
} finally {
  await db.$client.close();
}
