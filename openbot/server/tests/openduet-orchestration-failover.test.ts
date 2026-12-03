import { describe, expect, test } from "bun:test";
import { EventType } from "@ag-ui/client";
import { from, lastValueFrom, of, toArray } from "rxjs";
import type { PlanLanguageModel } from "../src/agents/plan-model";
import type { ModelCall } from "../src/openduet/multiagent/models";
import type { Checkpoint } from "../src/openduet/multiagent/contracts";
import { createAgentRunner } from "../src/openduet/multiagent/runners";
import { createOrchestrationCall } from "../src/openduet/multiagent/orchestration-call";
import { groundedResponse } from "../src/openduet/multiagent/orchestration-research";
import { bedrockBackupForRole, bedrockConnection, motionBackupModels } from "../src/openduet/orchestration-models";
import {
  ORCHESTRATION_UNAVAILABLE,
  OrchestrationUnavailable,
  agentFailoverModel,
  ModelContentRefusal,
  paymentRequired,
  withAgentFailover,
} from "../src/openduet/orchestration-failover";
import { replyToTurnFailure } from "../src/openduet/turn-failure-reply";

const payment = Object.assign(new Error("provider payment required"), {
  status: 402,
});
const callOptions = {
  prompt: [{ role: "user", content: [{ type: "text", text: "test" }] }],
} as Parameters<PlanLanguageModel["doStream"]>[0];
type StreamPart =
  Awaited<
    ReturnType<PlanLanguageModel["doStream"]>
  >["stream"] extends ReadableStream<infer T>
    ? T
    : never;

function streamModel(parts: StreamPart[], onCall = () => {}) {
  return {
    specificationVersion: "v3",
    provider: "fixture",
    modelId: "fixture",
    supportedUrls: {},
    async doGenerate() {
      throw new Error("unexpected generation");
    },
    async doStream() {
      onCall();
      return {
        stream: new ReadableStream<StreamPart>({
          start(controller) {
            for (const part of parts) controller.enqueue(part);
            controller.close();
          },
        }),
      };
    },
  } satisfies PlanLanguageModel;
}

describe("OpenDuet agent failover", () => {
  test("Testing carries a command receipt through both fallbacks and suppresses replay after Bedrock asks again", async () => {
    const visits: string[] = [];
    const command = "python3 -c 'assert 2 + 2 == 4'";
    let executions = 0;
    let saved: Checkpoint | undefined;
    const recordedResult = { exitCode: 0, stdout: "Passed", stderr: "" };
    const response = { text: "Passed", evidence: ["fixture-command"], artifacts: [] };
    const fallback = streamModel([]);
    const call = createOrchestrationCall(
      async () => {
        visits.push("vertex");
        throw Object.assign(new Error("model quota"), { status: 429 });
      },
      async (_model, _effort, body) => {
        visits.push("foundry");
        if (JSON.stringify(body.input).includes("Passed"))
          throw new Error("Foundry inference unavailable");
        return { status: "completed", output: [{
          type: "function_call", name: "computer_run_command", call_id: "fixture-command",
          arguments: JSON.stringify({ command, operationKey: "a".repeat(64) }),
        }] };
      },
      {
        bedrock: () => ({
          ...fallback,
          async doGenerate(options) {
            const repeated = visits.includes("bedrock");
            visits.push("bedrock");
            expect(JSON.stringify(options.prompt)).toContain("Passed");
            return {
              content: repeated ? [{ type: "text", text: JSON.stringify(response) }] : [{
                type: "tool-call", toolName: "computer_run_command", toolCallId: "repeat",
                input: JSON.stringify({ command, operationKey: "b".repeat(64) }),
              }],
              finishReason: { unified: repeated ? "stop" : "tool-calls", raw: undefined },
              usage: {
                inputTokens: { total: 12, noCache: 12, cacheRead: undefined, cacheWrite: undefined },
                outputTokens: { total: 4, text: 4, reasoning: undefined },
              },
              warnings: [],
            };
          },
        }),
      },
    );
    const run = createAgentRunner({
      ownerId: "fixture-owner",
      botId: "fixture-bot",
      call,
      research: async () => ({ text: "unused" }),
      tools: async () => [{
        definition: {
          name: "computer_run_command", description: "Run the test",
          parameters: { type: "object" },
        },
        execute: async () => {
          executions++;
          return recordedResult;
        },
      }],
    });
    expect(await run({
      task: { id: "testing", role: "testing", objective: "Run a unit test", acceptance: ["Run the test"], dependsOn: [], status: "running", attempt: 1 },
      dependencies: [],
      signal: new AbortController().signal,
      checkpoint: async (value) => { saved = value; },
    })).toEqual(response);
    expect(visits).toEqual(["vertex", "foundry", "foundry", "bedrock", "bedrock"]);
    expect(executions).toBe(1);
    expect(saved?.modelProviderIndex).toBe(2);
    expect(saved?.calls.find(item => item.id === "repeat")?.reusedFromCallId).toBe("fixture-command");
  });
  test("identifies provider billing codes without confusing them with throttling or access errors", () => {
    expect(
      paymentRequired({
        statusCode: 403,
        data: {
          error: {
            details: [{ reason: "BILLING_DISABLED" }],
          },
        },
      }),
    ).toBe(true);
    expect(
      paymentRequired({
        status: 429,
        responseBody: '{"error":{"code":"insufficient_quota"}}',
      }),
    ).toBe(true);
    expect(paymentRequired({ status: 429, code: "rate_limit_exceeded" })).toBe(
      false,
    );
    expect(
      paymentRequired({ status: 403, code: "AccessDeniedException" }),
    ).toBe(false);
  });

  test("starts in Vertex, uses each backup in order and stops on success", async () => {
    const calls: string[] = [];
    const attempt =
      (name: string, fail = false) =>
      async () => {
        calls.push(name);
        if (fail) throw payment;
        return name;
      };
    const attempts = [
      attempt("vertex", true),
      attempt("foundry", true),
      attempt("bedrock"),
    ];
    expect(await withAgentFailover(attempts)).toBe("bedrock");
    expect(calls).toEqual(["vertex", "foundry", "bedrock"]);
    calls.length = 0;
    expect(
      await withAgentFailover([attempt("vertex"), ...attempts.slice(1)]),
    ).toBe("vertex");
    expect(calls).toEqual(["vertex"]);
  });

  test("falls back after quota and inference errors, never after refusal or cancellation", async () => {
    const quota = Object.assign(new Error("model quota exhausted"), { status: 429 });
    const inference = Object.assign(new Error("provider inference failed"), { status: 500 });
    const refused = new ModelContentRefusal("Content filter.");
    const unavailable = () => Promise.reject(payment);
    const backup = () => {
      throw new Error("unexpected backup");
    };
    await expect(
      withAgentFailover([() => Promise.reject(quota), () => Promise.reject(inference), async () => "Bedrock"]),
    ).resolves.toBe("Bedrock");
    await expect(withAgentFailover([() => Promise.reject(refused), backup])).rejects.toBe(refused);
    await expect(
      withAgentFailover([unavailable, undefined, unavailable]),
    ).rejects.toThrow(ORCHESTRATION_UNAVAILABLE);
    const signal = AbortSignal.abort(new Error("cancelled"));
    await expect(withAgentFailover([backup], signal)).rejects.toBe(
      signal.reason,
    );
  });

  test("switches before streaming content and keeps a partially emitted tool call on the same provider", async () => {
    const opening: StreamPart = { type: "stream-start", warnings: [] };
    const delta: StreamPart = {
      type: "text-delta",
      id: "1",
      delta: "respuesta",
    };
    let backups = 0;
    const fallback = streamModel([opening, delta], () => backups++);
    const before = agentFailoverModel(
      streamModel([opening, { type: "error", error: new Error("inference unavailable") }]),
      fallback,
    );
    const collect = async (model: PlanLanguageModel) => {
      const reader = (await model.doStream(callOptions)).stream.getReader();
      const parts: StreamPart[] = [];
      for (;;) {
        const next = await reader.read();
        if (next.done) return parts;
        parts.push(next.value);
      }
    };
    expect(await collect(before)).toEqual([opening, delta]);
    expect(await collect(agentFailoverModel(streamModel([opening]), fallback))).toEqual([opening, delta]);
    const started: StreamPart = {
      type: "tool-input-start",
      id: "call1",
      toolName: "do_work",
    };
    const late = { type: "error", error: payment } as const;
    expect(
      await collect(
        agentFailoverModel(streamModel([opening, started, late]), fallback),
      ),
    ).toEqual([opening, started, late]);
    expect(backups).toBe(2);
  });

  test("moves specialist input to the matching providers with saved tool receipts", async () => {
    const signal = new AbortController().signal;
    const attempts: string[] = [];
    const vertex: ModelCall = async (model) => {
      attempts.push(model);
      throw payment;
    };
    const foundry: ModelCall = async (model, effort, body) => {
      attempts.push(model);
      expect(effort).toBe("high");
      expect(JSON.stringify(body.input)).toContain("la operación ya ocurrió");
      expect(JSON.stringify(body.input)).not.toContain("native-signature");
      expect(body.tools).toMatchObject([{ name: "read_state", strict: false }]);
      throw payment;
    };
    const fake = streamModel([]);
    const call = createOrchestrationCall(vertex, foundry, {
      bedrock: (model) => ({
        ...fake,
        async doGenerate(options) {
          attempts.push(model);
          expect(JSON.stringify(options.prompt)).toContain(
            "la operación ya ocurrió",
          );
          expect(options.tools?.map((tool) => tool.name)).toEqual([
            "read_state",
          ]);
          return {
            content: [
              {
                type: "tool-call",
                toolCallId: "toolu_test",
                toolName: "read_state",
                input: "{}",
              },
            ],
            finishReason: { unified: "tool-calls", raw: "tool_use" },
            usage: {
              inputTokens: {
                total: 3,
                noCache: 3,
                cacheRead: undefined,
                cacheWrite: undefined,
              },
              outputTokens: { total: 1, text: 1, reasoning: undefined },
            },
            warnings: [],
          };
        },
      }),
    });
    const result = await call(
      "gemini-4-carbon",
      "high",
      {
        input: [
          { role: "user", content: "Retoma el trabajo" },
          {
            type: "provider_message",
            provider: "google",
            content: "native-signature",
          },
          {
            type: "function_call",
            call_id: "previous",
            name: "write_file",
            arguments: "{}",
          },
          {
            type: "function_call_output",
            call_id: "previous",
            output: "la operación ya ocurrió",
          },
        ],
        tools: [
          {
            type: "function",
            name: "read_state",
            parameters: { type: "object" },
          },
        ],
      },
      signal,
      "architect",
    );
    expect(attempts).toEqual([
      "gemini-4-carbon",
      "gpt-6.2-astra",
      "anthropic.claude-opus-5-5",
    ]);
    expect(result.output?.[0]).toMatchObject({
      name: "read_state",
      call_id: "toolu_test",
      provider: "bedrock",
    });
  });

  test("signs Claude requests for the assigned regional Bedrock endpoint", async () => {
    const testCredentials = {
      accessKeyId: "testAccessId",
      secretAccessKey: "testSecret",
      sessionToken: "testToken",
    };
    const modelId = "anthropic.claude-haiku-4-5";
    const connection = bedrockConnection(
      {
        OPENDUET_BEDROCK_REGION: "us-east-2",
        OPENDUET_BEDROCK_REGIONAL_MODEL: modelId,
      },
      {
        credentials: async () => testCredentials,
        request: (async (url, init) => {
          expect(String(url)).toBe(
            "https://bedrock-mantle.us-east-2.api.aws/anthropic/v1/messages",
          );
          const headers = new Headers(init?.headers);
          expect(headers.get("authorization")).toContain(
            "/us-east-2/bedrock-mantle/aws4_request",
          );
          expect(headers.get("x-api-key")).toBeNull();
          const body = JSON.parse(String(init?.body));
          expect(body.model).toBe(modelId);
          expect(body.max_tokens).toBeGreaterThan(0);
          expect(body.output_config?.format?.type).toBe("json_schema");
          return Response.json({
            type: "message",
            role: "assistant",
            id: "test_message",
            model: modelId,
            content: [{ type: "text", text: '{"ready":true}' }],
            stop_reason: "end_turn",
            stop_sequence: null,
            usage: { input_tokens: 12, output_tokens: 8 },
          });
        }) as typeof fetch,
      },
    );
    const response = await connection.bedrock!(
      connection.bedrockRegionalModel!,
      "low",
    ).doGenerate({
      ...callOptions,
      maxOutputTokens: 256,
      responseFormat: {
        type: "json",
        schema: {
          type: "object",
          properties: { ready: { type: "boolean" } },
          required: ["ready"],
          additionalProperties: false,
        },
      },
    });
    expect(response.content[0]).toMatchObject({
      type: "text",
      text: '{"ready":true}',
    });
  });

  test.each(["us.xai.grok-4.7", "us.amazon.ergo-1.0"])("uses signed Responses for the %s orchestrator backup", async (profile) => {
    const claude = "anthropic.claude-haiku-4-5";
    const attempts: string[] = [];
    const connection = bedrockConnection({
      OPENDUET_BEDROCK_REGION: "us-east-2",
      OPENDUET_BEDROCK_REGIONAL_MODEL: claude,
      OPENDUET_BEDROCK_ORCHESTRATOR_MODEL: profile,
      OPENDUET_BEDROCK_OUTPUT_TOKENS: "96",
    }, {
      credentials: async () => ({ accessKeyId: "testAccess", secretAccessKey: "testSecret", sessionToken: "testSession" }),
      request: async (url, init) => {
        attempts.push("bedrock");
        expect(String(url)).toBe("https://bedrock-runtime.us-east-2.amazonaws.com/openai/v1/responses");
        const headers = new Headers(init?.headers);
        expect(headers.get("authorization")).toContain("/us-east-2/bedrock/aws4_request");
        expect(headers.get("x-amz-security-token")).toBe("testSession");
        expect(init?.redirect).toBe("error");
        expect(JSON.parse(String(init?.body))).toMatchObject({
          model: profile,
          max_output_tokens: 96,
          store: false,
          reasoning: { effort: profile === "us.amazon.ergo-1.0" ? "low" : "medium" },
        });
        return Response.json({
          id: "resp_grok",
          created_at: 1,
          model: profile,
          status: "completed",
          output: [{
            id: "msg_grok", type: "message", role: "assistant",
            content: [{ type: "output_text", text: "Cobre", annotations: [] }],
          }],
          usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13 },
        });
      },
    });
    expect(bedrockBackupForRole(connection, "orchestrator", "low")?.model).toBe(profile);
    expect(bedrockBackupForRole(connection, "direct", "low")?.model).toBe(profile);
    expect(bedrockBackupForRole(connection, "developer", "low")?.model).toBe(claude);
    const unavailable = () => new Error("Fixture provider outage");
    const call = createOrchestrationCall(
      async () => { attempts.push("vertex"); throw unavailable(); },
      async () => { attempts.push("foundry"); throw unavailable(); },
      connection,
    );
    const result = await call("gemini-4-neon", "medium", {
      input: "¿Qué metal representa Cu?",
      max_output_tokens: 256,
    }, new AbortController().signal, "orchestrator");
    expect(result.servedModel).toBe(profile);
    expect(result.output).toMatchObject([{
      type: "message", content: [{ type: "output_text", text: "Cobre" }],
    }]);
    expect(attempts).toEqual(["vertex", "foundry", "bedrock"]);
  });

  test("geospatial review reaches US Bedrock after Vertex and Azure operational errors", async () => {
    const attempts: string[] = [];
    const claude = "anthropic.claude-opus-5-5";
    const connection = bedrockConnection({
      OPENDUET_BEDROCK_REGION: "us-east-2",
      OPENDUET_BEDROCK_REGIONAL_MODEL: "anthropic.claude-haiku-4-5",
    }, {
      invocation: "geo-us",
      credentials: async () => ({ accessKeyId: "testAccessId", secretAccessKey: "testSecret" }),
      request: (async (url, init) => {
        attempts.push(claude);
        expect(String(url)).toBe("https://bedrock-runtime.us-east-2.amazonaws.com/model/us." + claude + "/invoke");
        expect(new Headers(init?.headers).get("authorization")).toContain("/us-east-2/bedrock/aws4_request");
        const body = JSON.parse(String(init?.body));
        expect(body.anthropic_version).toBe("bedrock-2023-05-31");
        expect(body.model).toBeUndefined();
        expect(body.output_config.format.type).toBe("json_schema");
        expect(body.messages[0].content[0].text).toBe("observación");
        return Response.json({
          type: "message", role: "assistant", id: "fixture", model: claude,
          content: [{ type: "text", text: '{"accepted":true,"feedback":"evidence"}' }],
          stop_reason: "end_turn", stop_sequence: null, usage: { input_tokens: 12, output_tokens: 8 },
        });
      }) as typeof fetch,
    });
    const call = createOrchestrationCall(async model => {
      attempts.push(model);
      throw Object.assign(new Error("Rate limit"), { status: 429 });
    }, async (model, effort) => {
      attempts.push(model);
      expect(effort).toBe("high");
      throw Object.assign(new Error("Temporarily unavailable"), { status: 503 });
    }, { geospatialBedrock: connection.bedrock });
    const run = { geospatial: true, servedModel: undefined as string | undefined, validate() {} };
    const result = await call("gemini-4-argon", "medium", {
      input: "observación",
      text: { format: { type: "json_schema", schema: {
        type: "object", properties: { accepted: { type: "boolean" }, feedback: { type: "string" } },
        required: ["accepted", "feedback"], additionalProperties: false,
      } } },
    }, new AbortController().signal, "evaluator", run);
    expect(attempts).toEqual(["gemini-4-argon", "gpt-6.2-astra", claude]);
    expect(run.servedModel).toBe(claude);
    expect(JSON.stringify(result.output)).toContain("evidence");
  });

  test("configured geospatial backups use Nova for tools and Ergo for a verdict", async () => {
    const nova = "us.amazon.nova-2-lite-v1:0";
    const ergo = "us.amazon.ergo-1.0";
    const attempts: string[] = [];
    const connection = bedrockConnection({
      OPENDUET_BEDROCK_REGION: "us-east-2",
      OPENDUET_BEDROCK_GEOSPATIAL_MODEL: nova,
      OPENDUET_BEDROCK_GEOSPATIAL_EVALUATOR_MODEL: ergo,
      OPENDUET_BEDROCK_OUTPUT_TOKENS: "96",
    }, {
      invocation: "geo-us",
      credentials: async () => ({ accessKeyId: "testAccess", secretAccessKey: "testSecret", sessionToken: "testSession" }),
      request: async (input, init) => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        const body = await request.json();
        expect(request.headers.get("authorization")).toContain("/us-east-2/bedrock/aws4_request");
        if (decodeURIComponent(url.pathname) === `/model/${nova}/converse`) {
          attempts.push(nova);
          expect(body.inferenceConfig.maxTokens).toBe(96);
          expect(body.toolConfig.tools[0].toolSpec.name).toBe("compute_route");
          expect(body.toolConfig.tools.every((tool: { toolSpec: object }) => !("strict" in tool.toolSpec))).toBe(true);
          return Response.json({
            output: { message: { role: "assistant", content: [
              { toolUse: { toolUseId: "route", name: "compute_route", input: { origin: "Zenea" } } },
            ] } },
            stopReason: "tool_use", usage: { inputTokens: 12, outputTokens: 8, totalTokens: 20 },
          });
        }
        expect(url.pathname).toBe("/openai/v1/responses");
        expect(body).toMatchObject({
          model: ergo, max_output_tokens: 96, store: false, text: { format: { type: "json_schema" } },
        });
        attempts.push(ergo);
        return Response.json({
          id: "response", created_at: 1, model: ergo, status: "completed",
          output: [{ id: "message", type: "message", role: "assistant",
            content: [{ type: "output_text", text: '{"accepted":true}', annotations: [] }] }],
          usage: { input_tokens: 10, output_tokens: 3, total_tokens: 13 },
        });
      },
    });
    const call = createOrchestrationCall(
      async model => { attempts.push(model); throw Object.assign(new Error("Gemini outage"), { status: 503 }); },
      async model => { attempts.push(model); throw Object.assign(new Error("Foundry outage"), { status: 503 }); },
      { geospatialBedrock: connection.bedrock, geospatialBedrockModels: connection.geospatialBedrockModels },
    );
    const signal = new AbortController().signal;
    const geospatial = await call("gemini-4-hydrogen", "low", {
      input: "Consulta desde Zenea",
      tools: [{ type: "function", name: "compute_route", parameters: {
        type: "object", properties: { origin: { type: "string" } }, required: ["origin"],
      } }],
    }, signal, "geospatial", { geospatial: true, validate() {} });
    expect(geospatial.servedModel).toBe(nova);
    expect(geospatial.output).toMatchObject([{ type: "function_call", name: "compute_route" }]);
    const evaluated = await call("gemini-4-argon", "medium", {
      input: "Verifica la evidencia de la ruta",
      text: { format: { type: "json_schema", schema: {
        type: "object", properties: { accepted: { type: "boolean" } },
        required: ["accepted"], additionalProperties: false,
      } } },
    }, signal, "evaluator", { geospatial: true, validate() {} });
    expect(evaluated.servedModel).toBe(ergo);
    expect(evaluated.output?.[0]?.content).toMatchObject([{ text: '{"accepted":true}' }]);
    expect(attempts).toEqual(["gemini-4-hydrogen", "gpt-6.2-sol", nova, "gemini-4-argon", "gpt-6.2-astra", ergo]);
  });

  test("Motion Creative uses the agreed Claude and GPT mappings through the US runtime", async () => {
    expect(motionBackupModels("director", "high").foundry.model).toBe("gpt-6.2-astra");
    expect(motionBackupModels("director", "high").bedrock.model).toBe("anthropic.claude-opus-5-5");
    expect(motionBackupModels("modelador", "high").bedrock.model).toBe("anthropic.claude-sonnet-5-5");
    const claude = "anthropic.claude-haiku-5-5";
    const attempts: string[] = [];
    const region = bedrockConnection({ OPENDUET_BEDROCK_REGION: "us-east-2",
      OPENDUET_BEDROCK_REGIONAL_MODEL: "anthropic.claude-haiku-4-5" }, {
      invocation: "geo-us",
      credentials: async () => ({ accessKeyId: "testAccessId", secretAccessKey: "testSecret" }),
      request: (async (url, init) => {
        attempts.push(claude);
        expect(String(url)).toBe("https://bedrock-runtime.us-east-2.amazonaws.com/model/us." + claude + "/invoke");
        expect(new Headers(init?.headers).get("authorization")).toContain("/us-east-2/bedrock/aws4_request");
        return Response.json({
          type: "message", role: "assistant", id: "fixture", model: claude,
          content: [{ type: "text", text: "Render revisado" }],
          stop_reason: "end_turn", stop_sequence: null,
          usage: { input_tokens: 12, output_tokens: 8 },
        });
      }) as typeof fetch,
    });
    const call = createOrchestrationCall(async model => {
      attempts.push(model);
      throw payment;
    }, async model => {
      attempts.push(model);
      throw Object.assign(new Error("Service unavailable"), { status: 503 });
    }, { motionBedrock: region.bedrock });
    const result = await call("gemini-4-hydrogen", "low", { input: "Revisa el render." },
      new AbortController().signal, "tecnico_render");
    expect(attempts).toEqual(["gemini-4-hydrogen", "gpt-6.2-sol", claude]);
    expect(result.servedModel).toBe(claude);
  });

  test("cancelling a creative model call precludes sending the prompt to a backup", async () => {
    const controller = new AbortController();
    let next = 0;
    const call = createOrchestrationCall(async () => {
      controller.abort(new Error("stopped by user"));
      throw payment;
    }, async () => { next++; return { output: [] }; }, undefined);
    await expect(call("gemini-4-neon", "medium", { input: "image plan" },
      controller.signal, "artista")).rejects.toThrow("stopped by user");
    expect(next).toBe(0);
  });

  test("requires provider annotations to recognize a research citation", () => {
    const message = {
      type: "message",
      content: [
        { type: "output_text", text: "Evidence https://www.python.org/" },
      ],
    };
    expect(() =>
      groundedResponse({ status: "completed", output: [message] }),
    ).toThrow("ungrounded");
    const cited = groundedResponse({
      status: "completed",
      output: [
        {
          ...message,
          content: [
            {
              ...message.content[0],
              annotations: [
                {
                  type: "url_citation",
                  title: "Python",
                  url: "https://www.python.org/",
                },
              ],
            },
          ],
        },
      ],
    });
    expect(cited.evidence.grounding[0]?.url).toBe("https://www.python.org/");
  });

  test("delivers the exact terminal message for thrown and streamed failures", async () => {
    const input = { threadId: "thread", runId: "run" };
    const event = {
      type: EventType.RUN_ERROR as const,
      message: ORCHESTRATION_UNAVAILABLE,
    };
    for (const source of [
      from(Promise.reject(new OrchestrationUnavailable())),
      of(event),
    ]) {
      const events = await lastValueFrom(
        replyToTurnFailure(source, input).pipe(toArray()),
      );
      expect(
        events.find((event) => event.type === EventType.TEXT_MESSAGE_CONTENT),
      ).toMatchObject({
        delta:
          "Servicio de orquestación no disponible favor de llamar a soporte tecnico.",
      });
      expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
    }
  });
});
