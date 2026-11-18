import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { RunAgentInput } from "@ag-ui/client";
import { createActorAgentResolver } from "../src/agents/agent-resolver";
import { createCortexDbPilot } from "../src/memory/cortexdb-pilot";

const binary = process.env.OPENDUET_TEST_CORTEXDB_BIN;

test.skipIf(!binary)(
  "the selected OpenDuet agent recalls its project in fresh sessions over read-only REST",
  async () => {
    const tempRoot = await realpath(tmpdir());
    const directory = await mkdtemp(join(tempRoot, "openduet-cortexdb-"));
    const keyFile = join(directory, "keys.json");
    const collection = "pilot-project";
    const writer = randomUUID();
    const reader = randomUUID();
    const owner = { id: "pilot-owner", role: "user" as const };
    const pilotAgent = "project-pilot";
    const marker = `OD-${randomUUID()}`;
    const requests: RunAgentInput[] = [];
    const responder = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => {
        const input = (await request.json()) as RunAgentInput;
        requests.push(input);
        const { threadId, runId } = input;
        return new Response(
          [
            { type: "RUN_STARTED", threadId, runId },
            { type: "RUN_FINISHED", threadId, runId },
          ]
            .map((event) => `data: ${JSON.stringify(event)}\n\n`)
            .join(""),
          { headers: { "Content-Type": "text/event-stream" } },
        );
      },
    });
    const portProbe = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(),
    });
    const port = portProbe.port;
    await portProbe.stop(true);
    const origin = `http://127.0.0.1:${port}`;
    let server: ReturnType<typeof Bun.spawn> | undefined;
    const start = async () => {
      server = Bun.spawn(
        [
          binary!,
          "-addr",
          "127.0.0.1:0",
          "-http-addr",
          `127.0.0.1:${port}`,
          "-db",
          join(directory, "pilot.db"),
          "-keys",
          keyFile,
        ],
        {
          cwd: directory,
          env: {
            SystemRoot: process.env.SystemRoot,
            TEMP: directory,
            TMP: directory,
          },
          stdout: "ignore",
          stderr: "inherit",
        },
      );
      for (let attempt = 0; attempt < 60; attempt++) {
        if (server.exitCode !== null)
          throw new Error(`CortexDB exited with ${server.exitCode}`);
        const response = await fetch(`${origin}/healthz`, {
          signal: AbortSignal.timeout(500),
        }).catch(() => null);
        if (response?.ok) {
          await response.body?.cancel();
          return;
        }
        await Bun.sleep(100);
      }
      throw new Error("CortexDB REST did not become ready");
    };
    const stop = async () => {
      if (!server) return;
      server.kill();
      await server.exited;
      server = undefined;
    };
    const call = (token: string, tool: string, body: object) =>
      fetch(`${origin}/v1/tools/${tool}`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      });

    try {
      await writeFile(
        keyFile,
        JSON.stringify({
          keys: [
            { id: "fixture-writer", secret: writer, clearance: "read-write" },
            {
              id: "openduet-reader",
              secret: reader,
              clearance: "read-only",
              scope: { collection },
            },
          ],
        }),
      );
      await start();
      for (const [id, target, value] of [
        ["pilot-decision", collection, marker],
        ["other-decision", "other-project", "OUTSIDE-PROJECT"],
      ]) {
        const saved = await call(writer, "knowledge_save", {
          knowledge_id: id,
          collection: target,
          title: "Calibration record",
          content: `The calibration code is ${value}.`,
          source_url: `https://fixtures.example.test/${id}`,
        });
        expect(saved.status).toBe(200);
      }
      const refused = await call(reader, "knowledge_save", {
        knowledge_id: "forbidden-write",
        collection,
        content: "Calibration write attempt",
      });
      expect(refused.status).toBe(403);
      const outside = await call(reader, "knowledge_search", {
        query: "calibration",
        collection: "other-project",
        disable_graph: true,
      });
      expect(await outside.text()).not.toContain("OUTSIDE-PROJECT");

      const load = createCortexDbPilot({
        OPENDUET_CORTEXDB_URL: origin,
        OPENDUET_CORTEXDB_READ_TOKEN: reader,
        OPENDUET_CORTEXDB_OWNER_ID: owner.id,
        OPENDUET_CORTEXDB_AGENT_ID: pilotAgent,
        OPENDUET_CORTEXDB_COLLECTION: collection,
      });
      const resolver = createActorAgentResolver({
        loadAgents: async () =>
          [pilotAgent, "other-agent"].map((id) => ({
            id,
            name: id,
            type: "remote_ag_ui",
            endpoint: responder.url.href,
            standingMessage: {
              id: "standing-role",
              role: "system",
              content: "Read project context.",
            },
          })),
        model: { provider: "openai", defaultModel: "unused" },
        resolveModelApiKey: async () => null,
        loadPersonalMemoryForActor: load,
      });
      const run = async (actor = owner, bot = pilotAgent) => {
        const agent = await resolver.resolveAgentForActor(actor, bot);
        agent.threadId = randomUUID();
        agent.messages = [
          { id: randomUUID(), role: "user", content: "calibration" },
        ];
        await agent.runAgent({ runId: randomUUID() });
      };

      await run();
      await stop();
      await start();
      await run();
      expect(requests[0]?.threadId).not.toBe(requests[1]?.threadId);
      for (const request of requests.slice(0, 2)) {
        const memory = request.messages.find(
          (message) => message.id === "openbot:personal-memory",
        );
        expect(memory?.content).toContain(marker);
        expect(memory?.content).toContain(
          "https://fixtures.example.test/pilot-decision",
        );
        expect(memory?.content).not.toContain("OUTSIDE-PROJECT");
        expect(
          request.messages.filter((message) => message.role === "user"),
        ).toHaveLength(1);
      }
      await run(owner, "other-agent");
      await run({ ...owner, id: "other-user" });
      expect(requests).toHaveLength(4);
      for (const request of requests.slice(2)) {
        expect(
          request.messages.some(
            (message) => message.id === "openbot:personal-memory",
          ),
        ).toBe(false);
      }
    } finally {
      await responder.stop(true);
      await stop();
      const resolved = await realpath(directory);
      if (resolved !== directory || dirname(resolved) !== tempRoot) {
        throw new Error("CortexDB test data escaped its temporary directory");
      }
      await rm(resolved, { recursive: true, force: true });
    }
  },
  20_000,
);
