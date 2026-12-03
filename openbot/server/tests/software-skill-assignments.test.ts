import { expect, test } from "bun:test";
import type { Database } from "../src/db/client";
import { createMultiAgentRuntime } from "../src/openduet/multiagent/runtime";
import { createSoftwareSkillTools, softwareSkillTools } from "../src/openduet/multiagent/specialist-skills";

const archify = { slug: "codex-archify", title: "archify", summary: "Diagrams", instructions: "Diagram guidance" };
const impeccable = { slug: "codex-impeccable", title: "impeccable", summary: "Design", instructions: "Design guidance" };

test("software assignments appear alongside the existing Motion Creative assignments", async () => {
  const runtime = createMultiAgentRuntime({
    database: {} as Database,
    project: "synthetic-project",
    toolsFor: async () => [],
    specialistSkillsFor: async () => [archify, impeccable],
  });
  const assignments = await runtime.skillAssignments("owner");
  const archifyEntry = [{ slug: archify.slug, title: archify.title }];
  const impeccableEntry = [{ slug: impeccable.slug, title: impeccable.title }];
  expect(assignments).toMatchObject({
    architect: archifyEntry,
    visual: impeccableEntry,
    director: archifyEntry,
    disenador: impeccableEntry,
  });
});

test("each software role can read its own skill and respects grant revocation", async () => {
  let granted = [archify, impeccable];
  const [architectureList, architectureRead] = createSoftwareSkillTools("architect", async () => granted);
  const [, designRead] = createSoftwareSkillTools("visual", async () => granted);
  const context = { toolCallId: "read", signal: new AbortController().signal };

  expect(architectureRead!.definition.name).toBe(softwareSkillTools.read);
  expect(JSON.parse(String(await architectureRead!.execute({ slug: archify.slug }, context)))).toEqual(archify);
  expect(JSON.parse(String(await designRead!.execute({ slug: impeccable.slug }, context)))).toEqual(impeccable);
  await expect(architectureRead!.execute({ slug: impeccable.slug }, context)).rejects.toThrow("not assigned and granted");
  await expect(designRead!.execute({ slug: archify.slug }, context)).rejects.toThrow("not assigned and granted");

  granted = [impeccable];
  expect(JSON.parse(String(await architectureList!.execute({}, context)))).toMatchObject({
    skills: [], missing: [archify.slug],
  });
  await expect(architectureRead!.execute({ slug: archify.slug }, context)).rejects.toThrow("not assigned and granted");
});
