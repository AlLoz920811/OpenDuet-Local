import { expect, test } from "bun:test";
import {
  SELECTED_SKILLS_CONTEXT,
  selectedSkillSlugs,
} from "@openbot/shared/selected-skills";
import { withSelectedSkillContext } from "../src/lib/copilot/selected-skill-context";

test("selected skills reach only their agent's active turn and are removed on success or failure", async () => {
  const contexts = new Map<
    string,
    { description: string; value: string; agentIds?: string[] }
  >([["other", { description: "Channel", value: "Existing context" }]]);
  const host = {
    addContext(context: {
      description: string;
      value: string;
      agentIds?: string[];
    }) {
      contexts.set("selected", context);
      return "selected";
    },
    removeContext(id: string) {
      contexts.delete(id);
    },
  };
  for (const fail of [false, true]) {
    const result = withSelectedSkillContext(
      host,
      "channel-agent",
      ["ruta-con-trafico", "ruta-con-trafico"],
      async () => {
        expect(contexts.get("selected")?.description).toBe(
          SELECTED_SKILLS_CONTEXT,
        );
        expect(contexts.get("selected")?.agentIds).toEqual(["channel-agent"]);
        expect(selectedSkillSlugs([...contexts.values()])).toEqual([
          "ruta-con-trafico",
        ]);
        if (fail) throw new Error("Run failed");
        return "Route returned";
      },
    );
    if (fail) await expect(result).rejects.toThrow("Run failed");
    else expect(await result).toBe("Route returned");
    expect([...contexts.keys()]).toEqual(["other"]);

    await withSelectedSkillContext(host, "channel-agent", [], async () => {
      expect(selectedSkillSlugs([...contexts.values()])).toEqual([]);
      expect([...contexts.keys()]).toEqual(["other"]);
    });
  }
});

test("a rejected run releases its context before another selected skill is sent", async () => {
  const active = new Map<string, { description: string; value: string }>();
  let nextId = 0;
  const host = {
    addContext(value: { description: string; value: string }) {
      const id = String(++nextId);
      active.set(id, value);
      return id;
    },
    removeContext(id: string) {
      active.delete(id);
    },
  };
  await expect(
    withSelectedSkillContext(host, "bot", ["ruta-con-trafico"], async () => {
      throw new Error("Cancelled");
    }),
  ).rejects.toThrow("Cancelled");
  await withSelectedSkillContext(host, "bot", ["clima"], async () => {
    expect(selectedSkillSlugs([...active.values()])).toEqual(["clima"]);
  });
  expect(active.size).toBe(0);
});
