import { Hono, type MiddlewareHandler } from "hono";
import { type AppVariables, requireAdmin } from "../../auth/guards";
import { compactWorkflow, publicWorkflow } from "./contracts";
import type { MultiAgentRuntime } from "./runtime";

export function createMultiAgentRoutes(
  runtime: MultiAgentRuntime,
  requireUser: MiddlewareHandler<{ Variables: AppVariables }>,
) {
  const app = new Hono<{ Variables: AppVariables }>();
  app.use("*", requireUser);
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
