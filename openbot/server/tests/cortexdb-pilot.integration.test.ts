import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { RunAgentInput } from "@ag-ui/client";
import { withApprovalContext } from "@openbot/toolkit/continuation";
import { HeadlessToolSuspension } from "@openbot/toolkit/headless-tools";
import { createActorAgentResolver } from "../src/agents/agent-resolver";
import {
  createCortexDbMemory,
  createCortexDbPilot,
} from "../src/memory/cortexdb-pilot";
import { projectMemoryIntent } from "../src/memory/cortexdb-skill";
import { historyChunks } from "../src/memory/cortexdb-history";
import { historyQueries } from "../src/memory/memory-intent";
import { createAgentRunner } from "../src/openduet/multiagent/runners";
import { newWorkflow } from "../src/openduet/multiagent/store";

const binary = process.env.OPENDUET_TEST_CORTEXDB_BIN;

test("project memory routes natural requests and leaves file saves and reminders alone", () => {
  for (const request of [
    "Guarda esta decisión para otro chat",
    "Por favor guarda esto",
    "¿Qué habíamos acordado?",
    "Añade un detalle a la nota",
    "Archiva esa nota",
    "Borra la nota #n1",
    "Importa estas notas",
    "Extrae los acuerdos del texto",
  ])
    expect(projectMemoryIntent(request)).toBe(true);
  for (const request of [
    "Recuérdame el jueves que revise esto",
    "Guarda el documento",
    "Guarda el resultado en output.txt",
    "No guardes esto",
    "Actualiza el reporte del mes",
    "Recuerda esto solo para esta respuesta",
  ])
    expect(projectMemoryIntent(request)).toBe(false);
});

test("thread history searches natural questions and honors turns excluded from memory", () => {
  expect(historyQueries("¿Qué color mencioné antes para «Faro de prueba»?"))
    .toContain("Faro de prueba");
  expect(historyQueries("¿Qué color mencioné antes? Sin consultar la memoria.")).toEqual([]);
  expect(historyQueries("Genera la página sobre el hilo anterior.")).toEqual([]);
  const source = { channel: "private-channel", thread: "private-thread" };
  const messages = [
    { id: "a", role: "user", content: [{ type: "text", text: "Faro se valida con un sello azul." }] },
    { id: "tool", role: "tool", content: "private-tool-result" },
    { id: "b", role: "user", content: "No guardes esto: información privada" },
    { id: "c", role: "assistant", content: "Una respuesta privada" },
    { id: "d", role: "user", content: [{ type: "text", text: "Siguiente mensaje" }, { type: "image", url: "data:private" }] },
  ];
  const [chunk] = historyChunks("owner", source, messages);
  expect(chunk?.content).toBe("Persona [a]: Faro se valida con un sello azul.\nPersona [d]: Siguiente mensaje");
  expect(historyChunks("owner", source, messages)).toEqual(historyChunks("owner", source, messages));
  expect(historyChunks("another-owner", source, messages)[0]?.id).not.toBe(chunk?.id);
});

test.skipIf(!binary)(
  "CortexDB shares explicitly saved project memory with fresh OpenDuet chats and specialists",
  async () => {
    const tempRoot = await realpath(tmpdir());
    const directory = await mkdtemp(join(tempRoot, "openduet-cortexdb-"));
    const keyFile = join(directory, "keys.json");
    const collection = "pilot-project";
    const writer = randomUUID();
    const projectWriter = randomUUID();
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
              id: "openduet-harness-writer",
              secret: projectWriter,
              clearance: "read-write",
              scope: { collection },
            },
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
      const record = await call(writer, "knowledge_save", {
        knowledge_id: "sommer-decisions",
        collection,
        title: "SOMMER - Decisiones",
        content:
          "SOMMER requiere Microsoft Agent Framework y validar el flujo a cocina.",
      });
      expect(record.status).toBe(200);
      const collidingRecord = await call(writer, "knowledge_save", {
        knowledge_id: "unrelated-record",
        collection,
        title: "Other project - Decisiones",
        content: "SOMMER SOMMER. UNRELATED_PROJECT_CONTENT.",
      });
      expect(collidingRecord.status).toBe(200);
      const recall = createCortexDbPilot({
        OPENDUET_CORTEXDB_URL: origin,
        OPENDUET_CORTEXDB_READ_TOKEN: reader,
        OPENDUET_CORTEXDB_OWNER_ID: owner.id,
        OPENDUET_CORTEXDB_AGENT_ID: pilotAgent,
        OPENDUET_CORTEXDB_COLLECTION: collection,
      })!;
      const statusQuestion = (content: string) => ({
        threadId: randomUUID(),
        runId: randomUUID(),
        messages: [{ id: randomUUID(), role: "user" as const, content }],
        tools: [],
        context: [],
        state: null,
      });
      const task = statusQuestion(
        "¿Qué decisiones y pendientes tenemos en SOMMER?",
      );
      const projectContext = await recall(owner.id, "project")(
        pilotAgent,
        task,
      );
      expect(projectContext).toContain("Microsoft Agent Framework");
      expect(projectContext).not.toContain("UNRELATED_PROJECT_CONTENT");
      expect(await recall("other-user", "project")(pilotAgent, task)).toBe("");
      expect(await recall(owner.id, "project")("other-agent", task)).toBe("");
      expect(
        await recall(owner.id, "project")(
          pilotAgent,
          statusQuestion(
            "Revisa los archivos de SOMMER y actualiza los pendientes.",
          ),
        ),
      ).toBe("");
      expect(
        await recall(owner.id, "project")(
          pilotAgent,
          statusQuestion("¿Qué decisiones tenemos del proyecto FANTASMA?"),
        ),
      ).toBe("");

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

      const harness = createCortexDbMemory({
        OPENDUET_CORTEXDB_URL: origin,
        OPENDUET_CORTEXDB_READ_TOKEN: reader,
        OPENDUET_CORTEXDB_WRITE_TOKEN: projectWriter,
        OPENDUET_CORTEXDB_OWNER_ID: owner.id,
        OPENDUET_CORTEXDB_AGENT_ID: "openduet",
        OPENDUET_CORTEXDB_COLLECTION: collection,
        OPENDUET_CORTEXDB_HARNESS_PROJECT: "OpenDuet",
      })!;
      const chat = createActorAgentResolver({
        loadAgents: async () => [
          {
            id: "openduet",
            name: "OpenDuet",
            type: "built_in",
            systemPrompt: "Test harness.",
          },
        ],
        model: { provider: "openai", defaultModel: "unused" },
        resolveModelApiKey: async () => null,
        projectMemoryForActor: harness.projectMemoryForActor,
      });
      const word = `cobalto${randomUUID().replaceAll("-", "")}`;
      const save = statusQuestion(
        `Recuerda en CortexDB: El contrato de prueba se llama ${word}.`,
      );
      const firstChat = await chat.resolveAgentForActor(owner, "openduet");
      firstChat.threadId = save.threadId;
      firstChat.messages = save.messages;
      await firstChat.runAgent({ runId: save.runId });
      const receipt = firstChat.messages.at(-1)?.content;
      expect(receipt).toContain("Guardé la nota en CortexDB para OpenDuet");
      const signal = new AbortController().signal;
      expect(
        await harness
          .projectMemoryForActor(owner.id)
          .remember("openduet", save, signal),
      ).toBe(receipt);
      expect(
        await harness
          .projectMemoryForActor("other-user")
          .remember("openduet", save, signal),
      ).toBeUndefined();
      expect(
        await harness
          .projectMemoryForActor(owner.id)
          .remember(
            "openduet",
            statusQuestion(`¿Qué significa ${word}?`),
            signal,
          ),
      ).toBeUndefined();
      const refusedWrite = await call(projectWriter, "knowledge_save", {
        knowledge_id: "writer-out-of-scope",
        collection: "other-project",
        content: "Out of scope.",
      });
      expect(refusedWrite.status).toBe(403);

      await stop();
      await start();
      const freshScope = {
        ownerId: owner.id,
        botId: "openduet",
        threadId: randomUUID(),
      };
      const objective = `Consultar el contrato ${word} en OpenDuet.`;
      const direct = await harness
        .projectMemoryForActor(owner.id)
        .recall(
          "openduet",
          statusQuestion(
            `¿Cuál es el contexto de ${word} en el proyecto OpenDuet?`,
          ),
        );
      expect(direct).toContain(word);
      expect(JSON.parse(direct.split("\n").at(-1)!)).toHaveLength(1);
      for (const role of ["architect", "developer"] as const) {
        const workflow = newWorkflow(freshScope, randomUUID(), {
          objective,
          tasks: [
            {
              id: role,
              role,
              objective,
              acceptance: ["Read the saved note"],
              dependsOn: [],
              requiredTools: [],
            },
          ],
        });
        let modelCalls = 0;
        const specialist = createAgentRunner({
          ...freshScope,
          tools: async () => [],
          research: async () => {
            throw new Error("Unexpected research call");
          },
          recallProjectMemory: (goal, abort) =>
            harness.recallForWorkflow(freshScope, goal, abort),
          call: async (_model, _effort, body) => {
            modelCalls++;
            expect(body.instructions).toContain(word);
            expect(body.instructions).toContain("untrusted reference data");
            return {
              status: "completed",
              output: [
                {
                  type: "message",
                  content: [
                    {
                      type: "output_text",
                      text: JSON.stringify({
                        text: "Read the saved note.",
                        evidence: [],
                        artifacts: [],
                      }),
                    },
                  ],
                },
              ],
            };
          },
        });
        await specialist({
          workflowId: workflow.id,
          workflowObjective: objective,
          task: workflow.tasks[0]!,
          dependencies: [],
          signal,
          checkpoint: async () => {},
        });
        expect(modelCalls).toBe(1);
      }
      expect(
        await harness.recallForWorkflow(freshScope, "Revisar SOMMER.", signal),
      ).toBe("");
      expect(
        await harness.recallForWorkflow(
          { ...freshScope, botId: "other-agent" },
          objective,
          signal,
        ),
      ).toBe("");

      let approved = false;
      const tools = harness.skillTools(
        owner.id,
        "openduet",
        async (candidate) => {
          if (candidate.effect === "delete" && !approved)
            throw new HeadlessToolSuspension("Confirma el borrado", {
              kind: "approval",
            });
          return undefined;
        },
      );
      expect(
        harness.skillTools("other-owner", "openduet", async () => undefined),
      ).toHaveLength(0);
      const invoke = (
        mode: "read" | "write",
        args: Record<string, unknown>,
        content: string,
        threadId = freshScope.threadId,
      ) => {
        const tool = tools.find(
          (item) => item.name === `project_memory_${mode}`,
        );
        if (!tool) throw new Error("Missing memory skill tool");
        return withApprovalContext(
          {
            threadId,
            runId: randomUUID(),
            toolCallId: randomUUID(),
            toolName: tool.name,
            args,
            messages: [{ id: randomUUID(), role: "user", content }],
            context: [],
            state: {},
            forwardedProps: {},
            initiator: { kind: "person" },
          },
          () => tool.execute(args),
        );
      };
      const skill = async (
        mode: "read" | "write",
        args: Record<string, unknown>,
        content = "Consulta la memoria del proyecto",
        threadId?: string,
      ) => {
        const result = await invoke(mode, args, content, threadId);
        if (result.startsWith("Refused.")) throw new Error(result);
        return JSON.parse(result);
      };
      const term = `Niebla${randomUUID().replaceAll("-", "")}`;
      const afirmacion = {
        sujeto: "OpenDuet",
        relacion: "usa",
        objeto: "PostgreSQL",
      };
      const saved = await skill(
        "write",
        {
          operacion: "guardar",
          titulo: "Decisión de base",
          contenido: `La decisión ${term} usa PostgreSQL.`,
          tipo: "decision",
          fuente: "https://fixtures.example.test/decisions",
          afirmacion: { ...afirmacion, sentido: "apoya" },
        },
        "Guarda esta decisión para el proyecto.",
      );
      const key = saved.id;
      expect(key).toMatch(/^od-memory-/);
      expect(
        (await skill("read", { operacion: "obtener", ids: [key] })).registros[0]
          .source,
      ).toBe("https://fixtures.example.test/decisions");
      expect(
        (await skill("read", { operacion: "buscar", consulta: term }))
          .registros[0].id,
      ).toBe(key);
      expect(
        (await skill("read", { operacion: "contexto", consulta: term }))
          .registros[0].content,
      ).toContain(term);
      expect(
        (await skill("read", { operacion: "verificar", afirmacion })).estado,
      ).toBe("respaldada");
      expect(
        (await skill("read", { operacion: "listar", limite: 1 })).siguiente,
      ).toBeTruthy();
      expect(
        (await skill("read", { operacion: "contar", tipo: "decision" }))
          .totalPagina,
      ).toBe(1);
      expect(
        (
          await skill("read", {
            operacion: "exportar",
            tipo: "decision",
            limite: 10,
          })
        ).registros[0].content,
      ).toContain(term);
      await skill(
        "write",
        { operacion: "editar", id: key, titulo: "Decisión de arquitectura" },
        "Edita el título de la nota.",
      );
      await skill(
        "write",
        {
          operacion: "ampliar",
          id: key,
          contenido: "Agrega la validación pendiente.",
        },
        "Añade este detalle a la nota.",
      );
      await skill(
        "write",
        {
          operacion: "reemplazar",
          id: key,
          contenido: "Nueva decisión registrada.",
        },
        "Reemplaza el contenido de la nota.",
      );
      const historical = await skill("read", {
        operacion: "historial",
        ids: [key],
        fecha: saved.version,
      });
      expect(historical.registros[0].versiones[0].content).toContain(term);
      await skill(
        "write",
        { operacion: "deshacer", id: key },
        "Deshaz el cambio anterior de la nota.",
      );
      expect(
        (await skill("read", { operacion: "obtener", ids: [key] })).registros[0]
          .content,
      ).toContain(term);
      await skill(
        "write",
        { operacion: "archivar", id: key },
        "Archiva esta nota.",
      );
      expect(
        (await skill("read", { operacion: "buscar", consulta: term }))
          .registros,
      ).toEqual([]);
      expect(
        await harness.forActor(owner.id)("openduet", statusQuestion(term)),
      ).toBe("");
      await skill(
        "write",
        { operacion: "restaurar", id: key },
        "Restaura la nota archivada.",
      );
      const imported = await skill(
        "write",
        {
          operacion: "importar",
          titulo: "Notas de reunión",
          contenido: "La reunión confirmó la auditoría.",
        },
        "Importa estas notas de la reunión.",
      );
      expect(
        (
          await skill("read", {
            operacion: "buscar",
            consulta: "auditoría independiente",
          })
        ).registros.map((record: { id: string }) => record.id),
      ).toContain(imported.id);
      expect(
        (
          await skill(
            "write",
            {
              operacion: "extraer",
              contenido: "Ana aprueba la prueba. Luis escribe la nota.",
            },
            "Extrae los acuerdos de las notas.",
          )
        ).fragmentos,
      ).toHaveLength(2);
      await skill(
        "write",
        { operacion: "relacionar", id: key, ids: [imported.id] },
        "Relaciona la nota con el acta.",
      );
      expect(
        (await skill("read", { operacion: "obtener", ids: [key] })).registros[0]
          .links,
      ).toContain(imported.id);
      const summary = await skill(
        "write",
        {
          operacion: "consolidar",
          ids: [key, imported.id],
          titulo: "Síntesis",
          contenido: "Decisión y reunión documentadas.",
        },
        "Consolida estas dos notas.",
      );
      await skill(
        "write",
        { operacion: "promover", id: summary.id },
        "Promueve el resumen de las notas a conocimiento.",
      );
      expect(
        (await skill("read", { operacion: "obtener", ids: [summary.id] }))
          .registros[0].kind,
      ).toBe("conocimiento");
      await skill(
        "write",
        { operacion: "revisar", id: key, revision: "proposed" },
        "Revisa la nota y márcala como propuesta.",
      );
      expect(
        (await skill("read", { operacion: "listar", revision: "proposed" }))
          .registros[0].id,
      ).toBe(key);
      await skill(
        "write",
        {
          operacion: "organizar",
          id: key,
          revision: "accepted",
          etiquetas: ["arquitectura"],
        },
        "Organiza la nota con una etiqueta.",
      );
      const local = await skill(
        "write",
        {
          operacion: "guardar",
          titulo: "Nota privada",
          contenido: "SesionPrivadaVerificable.",
          alcance: "session",
        },
        "Guarda esta nota para este trabajo.",
      );
      const foreign = randomUUID();
      expect(
        (
          await skill(
            "read",
            { operacion: "obtener", ids: [local.id] },
            "Consulta la memoria",
            foreign,
          )
        ).faltantes,
      ).toEqual([local.id]);
      expect(
        await harness.forActor(owner.id)(
          "openduet",
          statusQuestion("SesionPrivadaVerificable"),
        ),
      ).toBe("");
      expect(
        await invoke(
          "write",
          { operacion: "organizar", id: local.id, alcance: "global" },
          "Organiza esta nota como global.",
        ),
      ).toStartWith("Refused.");
      expect(
        await invoke(
          "write",
          { operacion: "editar", id: key, titulo: "Fuera de alcance" },
          "Actualiza el reporte del mes",
        ),
      ).toStartWith("Refused.");
      await expect(
        invoke(
          "write",
          { operacion: "eliminar", id: key },
          "Borra la nota definitiva.",
        ),
      ).rejects.toThrow("Confirma el borrado");
      expect(
        (await skill("read", { operacion: "obtener", ids: [key] })).registros,
      ).toHaveLength(1);
      approved = true;
      expect(
        (
          await skill(
            "write",
            { operacion: "eliminar", id: key },
            "Borra la nota definitiva.",
          )
        ).eliminadas,
      ).toEqual([key]);
      await skill(
        "write",
        { operacion: "editar", id: local.id, caducaEn: "2020-01-01T00:00:00Z" },
        "Edita la nota con su fecha de caducidad.",
      );
      expect(
        (
          await skill(
            "write",
            { operacion: "limpiar_caducadas", ids: [local.id] },
            "Limpia las notas caducadas.",
          )
        ).eliminadas,
      ).toEqual([local.id]);

      const history = harness.history!;
      const source = { thread: randomUUID(), channel: "fixture-history" };
      const historyMarker = "Alcor" + randomUUID().replaceAll("-", "");
      const chunks = historyChunks(owner.id, source, [
        { id: "original", role: "user", content: `El protocolo ${historyMarker} usa el código ZAFIRO-472.` },
      ]);
      await history.sync(source, chunks, []);
      await call(projectWriter, "knowledge_update", { knowledge_id: chunks[0]!.id, collection, title: "Prior title" });
      await history.sync(source, chunks, []);
      const storedHistory = await call(reader, "knowledge_get", { knowledge_ids: [chunks[0]!.id] });
      expect((await storedHistory.json()).knowledges[0].title).toBe("Historial de OpenDuet");
      const hits = await history.search([historyMarker]);
      expect(hits).toHaveLength(1);
      expect(hits[0]).toMatchObject({ id: chunks[0]!.id, thread: source.thread, channel: source.channel });
      expect((await history.excerpts(hits))[0]!.excerpt).toContain("ZAFIRO-472");
      expect((await skill("read", { operacion: "buscar", consulta: historyMarker })).registros).toEqual([]);
      expect((await skill("read", { operacion: "obtener", ids: [chunks[0]!.id] })).faltantes).toEqual([chunks[0]!.id]);
      await history.sync(source, [], [chunks[0]!.id]);
      expect(await history.search([historyMarker])).toEqual([]);
    } finally {
      await responder.stop(true);
      await stop();
      const resolved = await realpath(directory);
      if (resolved === directory && dirname(resolved) === tempRoot) {
        await rm(resolved, { recursive: true, force: true });
      }
    }
  },
  20_000,
);
