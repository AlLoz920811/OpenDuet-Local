import { SELECTED_SKILLS_CONTEXT } from "@openbot/shared/selected-skills";

/** Per-turn routing hints only. The server rechecks skill identities and tool grants. */
export async function withSelectedSkillContext<T>(
  host: {
    addContext(context: {
      description: string;
      value: string;
      agentIds?: string[];
    }): string;
    removeContext(id: string): void;
  },
  agentId: string,
  selectedSkills: readonly string[],
  run: () => Promise<T>,
): Promise<T> {
  if (selectedSkills.length === 0) return run();
  const id = host.addContext({
    description: SELECTED_SKILLS_CONTEXT,
    value: JSON.stringify([...new Set(selectedSkills)]),
    agentIds: [agentId],
  });
  try {
    return await run();
  } finally {
    host.removeContext(id);
  }
}
