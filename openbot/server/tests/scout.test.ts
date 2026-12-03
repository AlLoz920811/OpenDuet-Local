import { expect, test } from "bun:test";
import { checkAcceptance } from "../src/openduet/multiagent/acceptance";
import { evaluationModel, specialistModel, type TaskState } from "../src/openduet/multiagent/contracts";
import { checkDelegationCapabilities, MissingDelegationTools, routeDelegation } from "../src/openduet/multiagent/delegation";
import { scoutSourceTool } from "../src/openduet/multiagent/orchestration-research";
import { roleAllowsTool } from "../src/openduet/multiagent/runners";
import { apolloLookupRef, apolloLookupTool, scoutPlan, scoutPublicSearch, scoutRequest } from "../src/openduet/multiagent/scout";

const request = "Delega a Scout una búsqueda de solicitudes abiertas de servicios de IA en Querétaro usando el MCP de Apollo.";

test("Scout plans three GPT-6.2 stages and an independent evaluator", async () => {
  expect(scoutRequest(request)).toBe(true);
  expect(scoutRequest("¿Cómo se llama el equipo Scout?")).toBe(false);
  const plan = routeDelegation(scoutPlan(request), request);
  expect(plan.tasks.map(task => task.dependsOn)).toEqual([[], ["scout-prospectos"], ["scout-vigencia"]]);
  for (const task of plan.tasks)
    expect(specialistModel(task)).toEqual({ model: "gpt-6.2-sol", effort: "medium" });
  expect(evaluationModel(plan.tasks[0]!)).toEqual({ model: "gpt-6.2-sol", effort: "high" });
  expect(evaluationModel(plan.tasks[1]!)).toEqual({ model: "gpt-6.2-astra", effort: "high" });
  await expect(checkDelegationCapabilities(plan, async () => [], true)).rejects.toBeInstanceOf(MissingDelegationTools);
});

test("Scout admits only the granted free lookup for the person's prospector", () => {
  expect(roleAllowsTool("scout_prospector", apolloLookupTool, true, apolloLookupRef, "person")).toBe(true);
  expect(roleAllowsTool("scout_prospector", apolloLookupTool, false, apolloLookupRef, "person")).toBe(false);
  expect(roleAllowsTool("scout_prospector", apolloLookupTool, true, apolloLookupRef, "routine")).toBe(false);
  expect(roleAllowsTool("scout_verifier", apolloLookupTool, true, apolloLookupRef, "person")).toBe(false);
  const paid = "apollo/apollo_mixed_companies_search";
  expect(roleAllowsTool("scout_prospector", "mcp__apollo__apollo_mixed_companies_search", true, paid, "person")).toBe(false);
});

test("Scout requires an observed Apollo receipt and recorded source URLs", () => {
  const [prospector, verifier] = scoutPlan(request).tasks;
  const result = { text: "Resultado", evidence: [], artifacts: [] };
  const task: TaskState = { ...prospector!, status: "running", attempt: 1 };
  expect(checkAcceptance(task, result)?.accepted).toBe(false);
  task.checkpoint = {
    input: [], steps: 1, calls: [
      { id: "call-1", name: apolloLookupTool, state: "completed", args: {}, result: '{"organizations":[]}' },
    ],
  };
  expect(checkAcceptance(task, result)).toBeUndefined();
  const url = "https://buyer.example.com/rfq";
  const reviewed: TaskState = {
    ...verifier!, status: "running", attempt: 1,
    checkpoint: {
      input: [], steps: 1, calls: [
        { id: "call-2", name: scoutPublicSearch, state: "completed", args: {}, result: JSON.stringify({ searched: true, sources: [{ url }] }) },
      ],
    },
  };
  expect(checkAcceptance(reviewed, { ...result, evidence: ["https://unseen.example.com"] })?.accepted).toBe(false);
  expect(checkAcceptance(reviewed, { ...result, evidence: [url] })).toBeUndefined();
});

test("Scout public search retains provider observations and refuses invented searches", async () => {
  const url = "https://buyer.example.com/rfq";
  const signal = AbortSignal.timeout(1000);
  const tool = scoutSourceTool(async (model, effort, body) => {
    expect(model).toBe("gpt-6.2-sol");
    expect(effort).toBe("medium");
    expect(body.tools).toEqual([{ type: "web_search" }]);
    return { status: "completed", output: [
      { type: "web_search_call" },
      { type: "message", content: [
        { type: "output_text", text: "Revisé el aviso.", annotations: [{ type: "url_citation", title: "Aviso", url }] },
      ] },
    ] };
  }, signal);
  expect(JSON.parse(await tool.execute({ query: "IA Querétaro" }))).toMatchObject({
    searched: true, sources: [{ url }],
  });
  const ungrounded = scoutSourceTool(async () => ({ status: "completed", output: [] }), signal);
  await expect(ungrounded.execute({ query: "IA Querétaro" })).rejects.toThrow("búsqueda pública observada");
});

