import { describe, expect, test } from "bun:test";
import { type BaseEvent, EventType, type RunAgentInput } from "@ag-ui/client";
import { PROJECT_INSTRUCTIONS_TOOL } from "@openbot/shared/project-instructions";
import { HeadlessToolsMiddleware } from "@openbot/toolkit/headless-tools";
import { frameTaskBrief, frameTaskInput } from "@openbot/shared/task-brief";
import { lastValueFrom, toArray } from "rxjs";
import { fileCycleAgent, workspaceFileCycle } from "../src/agents/workspace-file-cycle";

const prompt = "En el workspace de OpenDuet, mide cuatro operaciones sobre un archivo temporal llamado ensayo.txt: créalo vacío, escribe «un texto», lee y verifica su contenido y elimínalo. Devuelve el tiempo de cada operación en milisegundos.";
const identity = { agentId: "openduet", description: "OpenDuet" };
const tools = [PROJECT_INSTRUCTIONS_TOOL, "computer_run_command"].map(name => ({
  name, description: name, parameters: { type: "object" },
}));
const input: RunAgentInput = {
  threadId: "test-thread", runId: "test-run", state: {}, context: [],
  messages: [{ id: "ask", role: "user", content: prompt }], tools, forwardedProps: {},
};

function written(events: BaseEvent[]) {
  return events.flatMap(event => event.type === EventType.TEXT_MESSAGE_CONTENT ? [event.delta] : []).join("");
}

describe("workspace file cycle from chat", () => {
  test("targets a new plain-text file and requires the authorized tools and working folder", () => {
    expect(workspaceFileCycle(prompt)).toEqual({ filename: "ensayo.txt", contents: "un texto" });
    for (const invalid of ["../ensayo.txt", ".env", "ensayo.py", "x;rm.txt"]) {
      expect(workspaceFileCycle(prompt.replace("ensayo.txt", invalid))).toBeUndefined();
    }
    expect(workspaceFileCycle(prompt + " Luego modifica el proyecto.")).toBeUndefined();
    expect(fileCycleAgent(identity, input, undefined)).toBeUndefined();
    expect(fileCycleAgent(identity, { ...input, tools: tools.slice(0, 1) }, "prueba")).toBeUndefined();
  });

  test("reads the project instructions, runs once and publishes measured receipt", async () => {
    const called: { name: string; args: unknown }[] = [];
    const middleware = new HeadlessToolsMiddleware(tools.map(definition => ({
      definition,
      execute: async args => {
        called.push({ name: definition.name, args });
        return definition.name === PROJECT_INSTRUCTIONS_TOOL
          ? { ok: true, revision: "a".repeat(64), files: [{ path: "AGENTS.md" }] }
          : {
            ok: true, exitCode: 0, truncated: false,
            stdout: JSON.stringify({ verified: true, bytes: 8, timingsNs: [1_200_000, 2_000_000, 3_000_000, 4_000_000] }),
          };
      },
    })));
    const execution = await lastValueFrom(middleware.run(input, fileCycleAgent(identity, input, "prueba")!).pipe(toArray()));
    expect(called.map(call => call.name)).toEqual([PROJECT_INSTRUCTIONS_TOOL, "computer_run_command"]);
    expect(called[1]?.args).toMatchObject({ projectPaths: ["prueba/ensayo.txt"], instructionsRevision: "a".repeat(64) });
    expect(written(execution)).toContain("10.200 ms");
    expect(written(execution)).toContain("Verifiqué los 8 bytes");
  });

  test("stops before the command when a separate project guide applies", async () => {
    const middleware = new HeadlessToolsMiddleware([{
      definition: tools[0]!,
      execute: async () => ({ ok: true, revision: "b".repeat(64), files: [{ path: "prueba/AGENTS.md" }] }),
    }]);
    const execution = await lastValueFrom(middleware.run(input, fileCycleAgent(identity, input, "prueba")!).pipe(toArray()));
    expect(execution.filter(event => event.type === EventType.TOOL_CALL_START)).toHaveLength(1);
    expect(written(execution)).toContain("No pude confirmar las directivas");
  });

  test("the queue retry keeps the action key and a new accepted reply gets its own key", async () => {
    async function key(runId: string, content: string) {
      const current: RunAgentInput = { ...input, runId, messages: [{ id: runId, role: "user", content }] };
      let key: unknown;
      const middleware = new HeadlessToolsMiddleware(tools.map(definition => ({
        definition,
        execute: async (args: unknown) => {
          if (definition.name === PROJECT_INSTRUCTIONS_TOOL) return { ok: true, revision: "a".repeat(64), files: [] };
          key = (args as { operationKey: string }).operationKey;
          return { ok: false, operationUncertain: true };
        },
      })));
      const events = await lastValueFrom(middleware.run(current, fileCycleAgent(identity, current, "prueba")!).pipe(toArray()));
      expect(written(events)).toContain("para evitar repetirla");
      expect(key).toMatch(/^[a-f0-9]{64}$/);
      return key;
    }
    const first = await key("attempt-one", frameTaskBrief(prompt));
    expect(await key("attempt-two", frameTaskBrief(prompt))).toBe(first);
    const reply = frameTaskInput(prompt, { id: "accepted-reply", text: prompt });
    const next = await key("reply-attempt-one", reply);
    expect(next).not.toBe(first);
    expect(await key("reply-attempt-two", reply)).toBe(next);
  });
});
