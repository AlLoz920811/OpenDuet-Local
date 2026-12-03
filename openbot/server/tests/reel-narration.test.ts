import { expect, mock, test } from "bun:test";
import type { HeadlessTool } from "@openbot/toolkit/headless-tools";
import { ApprovalRefusedError } from "../src/approvals/types";
import { WorkflowWaiting, type Checkpoint, type TaskState } from "../src/openduet/multiagent/contracts";
import { isInfluencerReel, narrationTool, prepareRejectedReelNarration, pricedReelNarrationTool } from "../src/openduet/multiagent/reel-narration";
import { newWorkflow } from "../src/openduet/multiagent/store";
import { createAgentRunner } from "../src/openduet/multiagent/runners";
import { narrationPrice, submitQuotedNarration } from "../src/plugins/higgsfield-creative";

const prompt = "Estas son las noticias verificadas del veintinueve de noviembre.";
const order = { model: "elevenlabs_v4", prompt, dialogue: [
  { text: prompt, voice_type: "preset", voice_id: "00000000-0000-4000-9000-000000000001" },
], batch_size: 1, get_cost: true };
const savedQuote = (ref = "quote:one", credits = 4.14) =>
  JSON.stringify({ quote_ref: ref, cost: { credits: 4, credits_exact: credits } });
const success = { text: "Submitted 1 job.\n- 00000000-0000-4000-9000-000000000010  \"recorded audio\"", isError: false };
const ended = { text: 'Invalid request: Quote "quote:one" is unknown or has expired.', isError: true };
const context = { toolCallId: "request", signal: new AbortController().signal };
const scope = { ownerId: "owner", botId: "openduet", threadId: "thread" };
const base: HeadlessTool = {
  definition: { name: narrationTool, description: "Audio", parameters: { type: "object" } },
  execute: async () => { throw new Error("The reel must use the quoted path."); },
};
const task: TaskState = {
  id: "voice", role: "animador", objective: "Reel de Liza", acceptance: ["Una locución por el precio autorizado."],
  dependsOn: [], status: "running", attempt: 1,
  checkpoint: { steps: 1, input: [], calls: [{
    id: "quote", state: "completed", name: narrationTool, args: { params: order }, result: savedQuote(),
  }] },
};

test("recognizes the reel scope and retains the exact price only for no-submission receipts", () => {
  expect(isInfluencerReel("Termina el reel del proyecto Influencer")).toBe(true);
  expect(isInfluencerReel("Genera un audio para una clase sobre IA")).toBe(false);
  expect(narrationPrice(savedQuote())).toEqual({ ref: "quote:one", credits: 4.14 });
  expect(narrationPrice("Cost preflight for elevenlabs_v4: 4 credits (4.14 exact). No job submitted.\nquote_ref quote:one: data"))
    .toEqual({ ref: "quote:one", credits: 4.14 });
  expect(narrationPrice(JSON.stringify({ ...JSON.parse(savedQuote()), results: [{ id: "another" }] }))).toBeUndefined();
  expect(narrationPrice("Cost preflight for another_model: 4 credits (4.14 exact). No job submitted.\nquote_ref quote:one: data")).toBeUndefined();
});

test("quotes inside the specialist without approval and sends the saved quote only through the orchestrator", async () => {
  const plugins = { callTool: mock(async (_request: unknown) => ({ text: savedQuote(), isError: false })) };
  const specialist = pricedReelNarrationTool(base, plugins, scope, "workflow", task, true);
  await expect(specialist.execute({ params: order }, context)).resolves.toBe(savedQuote());
  expect(plugins.callTool.mock.calls[0]?.[0]).toMatchObject({
    narrationWorkflowId: "workflow", mediaThreadId: "thread", args: { params: JSON.stringify(order) },
  });
  await expect(specialist.execute({ params: { ref: "quote:one" } }, context)).rejects.toBeInstanceOf(ApprovalRefusedError);
  const driver = pricedReelNarrationTool(base, plugins, scope, "workflow", task, false);
  expect(JSON.parse(String(await driver.execute({ params: { ref: "quote:other" } }, context)))).toMatchObject({ ok: false });
  expect(JSON.parse(String(await driver.execute({ params: { ref: "quote:one", prompt: "altered" } }, context)))).toMatchObject({ ok: false });
  expect(plugins.callTool).toHaveBeenCalledTimes(1);
  plugins.callTool.mockResolvedValueOnce(success);
  await expect(driver.execute({ params: { ref: "quote:one" } }, context)).resolves.toBe(success.text);
  expect(plugins.callTool.mock.calls[1]?.[0]).toMatchObject({
    args: { params: JSON.stringify({ ref: "quote:one" }) },
    narrationCharge: { ref: "quote:one", credits: 4.14, order },
  });
});

test("recovers a flattened no-cost reel quote without allowing a paid or mixed request", async () => {
  const plugins = { callTool: mock(async (_request: unknown) => ({ text: savedQuote(), isError: false })) };
  const tool = pricedReelNarrationTool(base, plugins, scope, "workflow", task, true);
  const params = { model: order.model, prompt, voice_type: "preset",
    voice_id: order.dialogue[0]!.voice_id, get_cost: true };
  expect(await tool.execute({ params }, context)).toBe(savedQuote());
  expect(plugins.callTool.mock.calls[0]?.[0]).toMatchObject({ args: {
    params: JSON.stringify({ stability: 0.5, similarity_boost: 0.75, batch_size: 1,
      model: order.model, prompt, get_cost: true, dialogue: order.dialogue }),
  } });
  expect(JSON.parse(String(await tool.execute({ params: { ...params, ref: "quote:one" } }, context)))).toMatchObject({ ok: false });
  await expect(tool.execute({ params: { ...params, get_cost: false } }, context)).rejects.toBeInstanceOf(ApprovalRefusedError);
  expect(plugins.callTool).toHaveBeenCalledTimes(1);
});

test("reuses an accepted audio job even if the specialist requests a second paid action", async () => {
  const finished = structuredClone(task);
  finished.checkpoint!.calls.push({
    id: "submit", name: narrationTool, state: "completed", args: { params: { ref: "quote:one" } }, result: success.text,
  });
  const plugins = { callTool: mock(async () => success) };
  const tool = pricedReelNarrationTool(base, plugins, scope, "workflow", finished, false);
  expect(await tool.execute({ params: { ref: "quote:one" } }, context)).toBe(success.text);
  expect(plugins.callTool).not.toHaveBeenCalled();
});

test("the specialist records the quote and pauses the workflow before any paid submission", async () => {
  let checkpoint: Checkpoint | undefined;
  let turns = 0;
  const plugins = { callTool: mock(async () => ({ text: savedQuote(), isError: false })) };
  const pending: TaskState = { ...task, checkpoint: undefined, requiredTools: [narrationTool] };
  const runner = createAgentRunner({
    ownerId: scope.ownerId, botId: scope.botId,
    research: async () => ({ text: "unused" }),
    tools: async (assigned) => [pricedReelNarrationTool(base, plugins, scope, "workflow", assigned, true)],
    call: async (_model, _effort, body) => {
      const quote = turns++ === 0;
      if (!quote) expect(JSON.stringify(body.input)).toContain("quote:one");
      return { output: [{
        type: "function_call", name: narrationTool, call_id: quote ? "quote" : "submit",
        arguments: JSON.stringify({ params: quote ? order : { ref: "quote:one" } }),
      }] };
    },
  });
  await expect(runner({
    task: pending, dependencies: [], workflowId: "workflow", workflowObjective: "Reel de Liza",
    signal: context.signal, checkpoint: async value => { checkpoint = value; },
  })).rejects.toBeInstanceOf(WorkflowWaiting);
  expect(checkpoint?.calls).toMatchObject([
    { id: "quote", name: narrationTool, state: "completed", result: savedQuote() },
    { id: "submit", name: narrationTool, state: "waiting", args: { params: { ref: "quote:one" } } },
  ]);
  expect(plugins.callTool).toHaveBeenCalledTimes(1);
});

test("only a definite pre-submit prompt rejection can prepare one corrected approval", () => {
  const run = newWorkflow(scope, "run", { objective: "Reel de Liza", tasks: [task] });
  run.status = "waiting";
  run.tasks[0]!.status = "waiting";
  run.tasks[0]!.checkpoint = structuredClone(task.checkpoint!);
  run.tasks[0]!.checkpoint!.calls.push({
    id: "failed-submit", name: narrationTool, args: { params: { ref: "quote:one" } }, state: "completed",
    result: JSON.stringify({ ok: false, error: "Input validation error: Invalid arguments for tool generate_audio: params: prompt: Invalid input: expected string, received undefined" }),
  });
  expect(prepareRejectedReelNarration(run, 4.15)).toBe(false);
  expect(prepareRejectedReelNarration(run, 4.14)).toBe(true);
  expect(run.tasks[0]!.checkpoint!.calls.at(-1)).toMatchObject({ id: "narration-repair-failed-submit", state: "waiting", args: { params: { ref: "quote:one" } } });
  expect(prepareRejectedReelNarration(run, 4.14)).toBe(false);
});

test("renews an explicitly expired quote for the same amount and stops if the price changes", async () => {
  const call = mock(async (_params: string) => success);
  call.mockResolvedValueOnce(ended).mockResolvedValueOnce({ text: savedQuote("quote:two"), isError: false });
  await expect(submitQuotedNarration({ ...narrationPrice(savedQuote())!, order }, call)).resolves.toEqual(success);
  expect(call.mock.calls.map(([args]) => JSON.parse(args))).toEqual([
    { model: "elevenlabs_v4", prompt, ref: "quote:one" }, order, { model: "elevenlabs_v4", prompt, ref: "quote:two" },
  ]);
  call.mockClear();
  call.mockResolvedValueOnce(ended).mockResolvedValueOnce({ text: savedQuote("quote:updated", 4.15), isError: false });
  await expect(submitQuotedNarration({ ...narrationPrice(savedQuote())!, order }, call)).resolves.toMatchObject({ isError: true });
  expect(call).toHaveBeenCalledTimes(2);
});

test("never retries a transport error or an ambiguous provider rejection", async () => {
  const call = mock(async (_params: string) => ended);
  const charge = { ...narrationPrice(savedQuote())!, order };
  call.mockRejectedValueOnce(new Error("connection lost"));
  await expect(submitQuotedNarration(charge, call)).rejects.toThrow("connection lost");
  expect(call).toHaveBeenCalledTimes(1);
  call.mockClear();
  call.mockResolvedValueOnce({ text: 'Invalid request: Quote "quote:one" is unknown or has expired. Submitted 1 job.', isError: true });
  await submitQuotedNarration(charge, call);
  expect(call).toHaveBeenCalledTimes(1);
});
