import { expect, test } from "bun:test";
import {
  createModelCall,
  ModelRequestError,
  sanitizedModelError,
} from "../src/openduet/multiagent/models";
import { createAgentRunner } from "../src/openduet/multiagent/runners";

async function withEndpoint(work: () => Promise<void>) {
  const previousBase = process.env.OPENAI_BASE_URL;
  const previousOutput = process.env.OPENDUET_OPENAI_OUTPUT_TOKENS;
  const previousRpm = process.env.OPENDUET_OPENAI_RPM;
  process.env.OPENAI_BASE_URL = `https://output-budget-${crypto.randomUUID()}.example.test/openai/v1`;
  process.env.OPENDUET_OPENAI_OUTPUT_TOKENS = "3072";
  // These fake transports exercise generation retries, not admission timing.
  // Keep a unique bucket and deterministic test-only spacing regardless of .env.
  // Production defaults (20 RPM) otherwise make three fake requests take 6s.
  process.env.OPENDUET_OPENAI_RPM = "60000";
  try {
    await work();
  } finally {
    if (previousBase === undefined) delete process.env.OPENAI_BASE_URL;
    else process.env.OPENAI_BASE_URL = previousBase;
    if (previousOutput === undefined)
      delete process.env.OPENDUET_OPENAI_OUTPUT_TOKENS;
    else process.env.OPENDUET_OPENAI_OUTPUT_TOKENS = previousOutput;
    if (previousRpm === undefined) delete process.env.OPENDUET_OPENAI_RPM;
    else process.env.OPENDUET_OPENAI_RPM = previousRpm;
  }
}

test("provider diagnostics preserve safe code and parameter while excluding secrets and quoted request values", async () => {
  const privateKey = "synthetic-private-key";
  const safe = sanitizedModelError(
    {
      error: {
        code: "invalid_request_error",
        param: "text.format.schema",
        message: `Invalid schema 'private client request' at https://private.example.test/path; api-key=${privateKey}; contact private@example.test`,
      },
    },
    privateKey,
  );
  expect(safe.code).toBe("invalid_request_error");
  expect(safe.param).toBe("text.format.schema");
  for (const value of [
    privateKey,
    "private client request",
    "private.example.test",
    "private@example.test",
  ])
    expect(JSON.stringify(safe)).not.toContain(value);
  await withEndpoint(async () => {
    const call = createModelCall(privateKey, (async () =>
      Response.json(
        {
          error: {
            code: "invalid_request_error",
            param: "input",
            message: "Invalid request parameter.",
          },
        },
        { status: 400 },
      )) as typeof fetch);
    try {
      await call(
        "gpt-6-astra",
        "high",
        { input: "synthetic" },
        AbortSignal.timeout(1000),
      );
      throw new Error("Expected provider failure");
    } catch (error) {
      expect(error).toBeInstanceOf(ModelRequestError);
      expect((error as ModelRequestError).status).toBe(400);
      expect((error as ModelRequestError).diagnostic.param).toBe("input");
      expect((error as Error).message).toContain("Model request failed (400)");
    }
  });
});

test("truncated generation respects configured output budget and never repeats completed tools or executes partial calls", async () => {
  await withEndpoint(async () => {
    const requests: Record<string, unknown>[] = [];
    let commands = 0;
    let writes = 0;
    const outcome = {
      text: "Tests passed",
      evidence: ["exitCode=0"],
      artifacts: [],
    };
    const call = createModelCall("synthetic", (async (_url, init) => {
      requests.push(JSON.parse(String(init?.body)));
      if (requests.length === 1)
        return Response.json({
          status: "completed",
          output: [
            {
              type: "function_call",
              call_id: "test",
              name: "computer_run_command",
              arguments: '{"command":"python synthetic.py"}',
            },
          ],
        });
      if (requests.length === 2)
        return Response.json({
          status: "incomplete",
          incomplete_details: { reason: "max_output_tokens" },
          output: [
            {
              type: "function_call",
              call_id: "partial",
              name: "computer_write_file",
              arguments: '{"path":"must-not-run"}',
            },
          ],
        });
      return Response.json({
        status: "completed",
        output: [
          {
            type: "message",
            content: [{ type: "output_text", text: JSON.stringify(outcome) }],
          },
        ],
      });
    }) as typeof fetch);
    const runner = createAgentRunner({
      ownerId: "test",
      botId: "test",
      call,
      research: async () => ({ text: "unused" }),
      tools: async () => [
        {
          definition: {
            name: "computer_run_command",
            description: "Test",
            parameters: { type: "object" },
          },
          execute: async () => {
            commands++;
            return '{"exitCode":0}';
          },
        },
        {
          definition: {
            name: "computer_write_file",
            description: "Must not run",
            parameters: { type: "object" },
          },
          execute: async () => {
            writes++;
            return "unexpected";
          },
        },
      ],
    });
    expect(
      await runner({
        workflowId: "test-run",
        task: {
          id: "programmer",
          role: "developer",
          objective: "Run test",
          acceptance: ["Pass"],
          dependsOn: [],
          status: "running",
          attempt: 1,
        },
        dependencies: [],
        signal: new AbortController().signal,
        checkpoint: async () => {},
      }),
    ).toEqual(outcome);
    expect(commands).toBe(1);
    expect(writes).toBe(0);
    expect(requests).toHaveLength(3);
    expect(requests.every((body) => body.max_output_tokens === 3072)).toBe(
      true,
    );
    expect(requests[2]?.input).toEqual(requests[1]?.input);
    expect(String(requests[2]?.instructions)).toContain("concise, complete");
  });
});

test("incomplete generation retries at most once and does not retry other incomplete reasons", async () => {
  await withEndpoint(async () => {
    for (const reason of ["max_output_tokens", "content_filter", "unknown"]) {
      let calls = 0;
      const call = createModelCall("synthetic", (async () => {
        calls++;
        return Response.json({
          status: "incomplete",
          incomplete_details: { reason },
          output: [],
        });
      }) as typeof fetch);
      await expect(
        call(
          "synthetic-output",
          "high",
          { input: "Test" },
          new AbortController().signal,
        ),
      ).rejects.toThrow(`Model response was incomplete (${reason}).`);
      expect(calls).toBe(reason === "max_output_tokens" ? 2 : 1);
    }
  });
});
