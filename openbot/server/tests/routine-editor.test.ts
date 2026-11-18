import { describe, expect, test } from "bun:test";
import { Hono, type MiddlewareHandler } from "hono";
import type { AppVariables } from "../src/auth/guards";
import { createRoutineDrafter } from "../src/routines/draft";
import { createRoutineRoutes } from "../src/routines/routes";
import { RoutineNotFoundError, type RoutineStore } from "../src/routines/store";

const actor = {
  id: "owner",
  email: "owner@example.test",
  role: "user",
} as const;
const auth: MiddlewareHandler<{ Variables: AppVariables }> = async (
  c,
  next,
) => {
  c.set("actor", actor);
  await next();
};
const fields = {
  instruction: "Responde prueba",
  cron: "0 9 * * 1-5",
  timezone: "America/Mexico_City",
  channelId: "channel",
  enabled: false,
};
function app(
  store: Partial<RoutineStore>,
  draft?: ReturnType<typeof createRoutineDrafter>,
  middleware = auth,
) {
  return new Hono<{ Variables: AppVariables }>().route(
    "/",
    createRoutineRoutes(store as RoutineStore, middleware, { draft }),
  );
}
const send = (
  target: ReturnType<typeof app>,
  path: string,
  body: unknown,
  method = "POST",
) =>
  target.request(path, {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("scheduled task editor", () => {
  test("accepts an absolute date instead of cron and rejects ambiguous dates or schedules", async () => {
    const writes: unknown[] = [];
    const target = app({
      create: async (input) => {
        writes.push(input);
        return { id: "r1", ...input } as never;
      },
    });
    const { cron, ...base } = fields;
    const body = {
      ...base,
      agentId: "openduet",
      runAt: "2030-07-18T09:30:00-06:00",
    };
    expect((await send(target, "/", body)).status).toBe(201);
    for (const invalid of [
      { ...body, cron },
      { ...body, runAt: "2030-07-18T09:30:00" },
      { ...body, runAt: "2030-02-30T09:30:00Z" },
    ])
      expect((await send(target, "/", invalid)).status).toBe(400);
    expect(writes).toEqual([{ ...body, ownerUserId: actor.id }]);
    expect(
      (await send(target, "/r1", { runAt: body.runAt, cron }, "PATCH")).status,
    ).toBe(400);
  });
  test("creation is owner-scoped and can start paused", async () => {
    let received: unknown;
    const response = await send(
      app({
        create: async (input) => {
          received = input;
          return { id: "r1", ...input } as never;
        },
      }),
      "/",
      { ...fields, agentId: "openduet" },
    );
    expect(response.status).toBe(201);
    expect(received).toEqual({
      ...fields,
      agentId: "openduet",
      ownerUserId: "owner",
    });
  });
  test("rejects injected owner, missing schedule and invalid flags before writing", async () => {
    let writes = 0;
    const target = app({
      create: async () => {
        writes++;
        throw Error("should not write");
      },
    });
    for (const body of [
      { ...fields, agentId: "openduet", ownerUserId: "other" },
      { ...fields, agentId: "openduet", cron: "" },
      { ...fields, agentId: "openduet", enabled: "true" },
    ])
      expect((await send(target, "/", body)).status).toBe(400);
    expect(writes).toBe(0);
  });
  test("edit preserves ownership and cannot change bot or inject an owner", async () => {
    const calls: unknown[] = [];
    const target = app({
      update: async (...args) => {
        calls.push(args);
        return { id: "r1" } as never;
      },
    });
    expect(
      (
        await send(
          target,
          "/r1",
          { instruction: "Nuevo texto", enabled: false },
          "PATCH",
        )
      ).status,
    ).toBe(200);
    expect(calls).toEqual([
      ["owner", "r1", { instruction: "Nuevo texto", enabled: false }],
    ]);
    expect(
      (await send(target, "/r1", { agentId: "other" }, "PATCH")).status,
    ).toBe(400);
    expect((await send(target, "/r1", {}, "PATCH")).status).toBe(400);
  });
  test("foreign routine is not found and unauthenticated edits never reach the store", async () => {
    const target = app({
      update: async () => {
        throw new RoutineNotFoundError();
      },
    });
    expect(
      (await send(target, "/foreign", { enabled: false }, "PATCH")).status,
    ).toBe(404);
    const denied: MiddlewareHandler<{ Variables: AppVariables }> = (c) =>
      Promise.resolve(c.json({ error: "sign in" }, 401));
    expect(
      (
        await send(app({}, undefined, denied), "/", {
          ...fields,
          agentId: "openduet",
        })
      ).status,
    ).toBe(401);
  });
  test("natural-language preview makes no writes", async () => {
    let writes = 0;
    const draft = createRoutineDrafter(async () =>
      JSON.stringify({
        instruction: fields.instruction,
        cron: fields.cron,
        timezone: fields.timezone,
      }),
    );
    const target = app(
      {
        create: async () => {
          writes++;
          throw Error("should not write");
        },
      },
      draft,
    );
    const response = await send(target, "/preview", {
      request: "Cada lunes a viernes a las 9 responde prueba",
      timezone: fields.timezone,
    });
    expect(response.status).toBe(200);
    expect((await response.json()).draft.cron).toBe(fields.cron);
    expect(writes).toBe(0);
  });
  test("ambiguous descriptions return a question, never a default schedule", async () => {
    const draft = createRoutineDrafter(async () =>
      JSON.stringify({ clarification: "¿A qué hora debe repetirse?" }),
    );
    const response = await send(app({}, draft), "/preview", {
      request: "Revisa mi calendario seguido",
      timezone: fields.timezone,
    });
    expect((await response.json()).draft).toEqual({
      clarification: "¿A qué hora debe repetirse?",
    });
  });
  test("invalid model schedules and invalid zones are refused", async () => {
    let calls = 0;
    const draft = createRoutineDrafter(async () => {
      calls++;
      return JSON.stringify({
        instruction: "Prueba",
        cron: "* * * * *",
        timezone: fields.timezone,
      });
    });
    const target = app({}, draft);
    expect(
      (
        await send(target, "/preview", {
          request: "Cada minuto prueba",
          timezone: fields.timezone,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await send(target, "/preview", {
          request: "Cada día a las 9 prueba",
          timezone: "not/a-zone",
        })
      ).status,
    ).toBe(400);
    expect(calls).toBe(1);
  });
  test("provider failure gives an actionable error without leaking provider details", async () => {
    const draft = createRoutineDrafter(async () => {
      throw Error("secret provider details");
    });
    const response = await send(app({}, draft), "/preview", {
      request: "Cada día a las 9 prueba",
      timezone: fields.timezone,
    });
    expect(response.status).toBe(503);
    expect(await response.text()).not.toContain("secret");
  });
});
