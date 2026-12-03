import { expect, test } from "bun:test";
import { createMultiAgentRoutes } from "../src/openduet/multiagent/routes";
import type { MultiAgentRuntime } from "../src/openduet/multiagent/runtime";

test("status reads require the signed-in owner's original generation and the acknowledged job", async () => {
  const source = "12345678-1234-4123-8123-123456789012",
    job = "00005678-1234-4123-8123-123456789012";
  let reads = 0;
  const init = {
    id: "art",
    name: "mcp__higgsfield__generate_image",
    result: "Submitted 1 job. Wait.\n- " + job + '  "example"',
  };
  const runtime = {
    store: {
      forOwner: async (owner: string) =>
        owner === "owner"
          ? { botId: "bot", tasks: [{ checkpoint: { calls: [init] } }] }
          : null,
    },
  } as unknown as MultiAgentRuntime;
  const route = createMultiAgentRoutes(
    runtime,
    async (c, next) => {
      c.set("actor", {
        id: c.req.header("x-user") ?? "other",
        role: "user",
      } as typeof c.var.actor);
      await next();
    },
    {
      direct: async (owner, bot, thread, call) =>
        owner === "owner" &&
        bot === "bot" &&
        thread === source &&
        call === "art"
          ? init
          : undefined,
      status: async (owner, bot, id) => {
        expect([owner, bot, id]).toEqual(["owner", "bot", job]);
        reads++;
        return JSON.stringify({
          job_id: id,
          status: "completed",
          result_url: "https://cdn.example/result.png",
        });
      },
    },
  );
  const url = (scope: string, id = job) =>
    "/media-status/" + scope + "/" + source + "/art/" + id + "?bot=bot";
  const owner = { headers: { "x-user": "owner" } };
  expect((await route.request(url("workflow"))).status).toBe(404);
  expect((await route.request(url("chat"))).status).toBe(404);
  expect((await route.request(url("workflow", source), owner)).status).toBe(
    404,
  );
  expect(reads).toBe(0);
  expect(await (await route.request(url("workflow"), owner)).json()).toEqual({
    id: job,
    url: "https://cdn.example/result.png",
  });
  expect((await route.request(url("chat"), owner)).status).toBe(200);
  expect(reads).toBe(1);
});
