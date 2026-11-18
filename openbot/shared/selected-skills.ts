/** A routing hint, never an instruction or a grant. Validate against the Bot's current skills. */
export const SELECTED_SKILLS_CONTEXT = "Selected skill slugs";

export function selectedSkillSlugs(
  context: readonly { description: string; value: string }[],
): string[] {
  const selected = new Set<string>();
  for (const entry of context) {
    if (entry.description !== SELECTED_SKILLS_CONTEXT) continue;
    try {
      const value: unknown = JSON.parse(entry.value);
      if (Array.isArray(value))
        for (const slug of value)
          if (typeof slug === "string") selected.add(slug);
    } catch {
      // Malformed hints fall back to normal selection.
    }
  }
  return [...selected].slice(0, 32);
}
