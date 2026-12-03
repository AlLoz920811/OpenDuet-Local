import type { HeadlessTool } from "@openbot/toolkit/headless-tools";
import { z } from "zod";

export type SpecialistSkill = {
  slug: string;
  title: string;
  summary: string;
  instructions: string;
};

export const softwareSkillSlugs = {
  architect: "codex-archify",
  visual: "codex-impeccable",
} as const;

export type SoftwareSkillRole = keyof typeof softwareSkillSlugs;
export const softwareSkillRoles = ["architect", "visual"] as const;
export const softwareSkillTools = {
  list: "software_list_skills",
  read: "software_read_skill",
} as const;

export function hasSoftwareSkill(role: string): role is SoftwareSkillRole {
  return role === "architect" || role === "visual";
}

export function assignedSoftwareSkills(role: SoftwareSkillRole, granted: SpecialistSkill[]) {
  return granted.filter((skill) => skill.slug === softwareSkillSlugs[role]);
}

const empty = z.strictObject({});
const skillInput = z.strictObject({ slug: z.string().min(1) });

/** Resolve the latest parent grant at execution time, including after a resume. */
export function createAssignedSkillTools(input: {
  role: string;
  names: { list: string; read: string };
  required: readonly string[];
  assigned: () => Promise<SpecialistSkill[]>;
  listDescription: string;
}): HeadlessTool[] {
  return [
    {
      definition: {
        name: input.names.list,
        description: input.listDescription,
        parameters: z.toJSONSchema(empty),
      },
      execute: async () => {
        const skills = await input.assigned();
        return JSON.stringify({
          role: input.role,
          skills: skills.map(({ slug, title, summary }) => ({ slug, title, summary })),
          missing: input.required.filter((slug) => !skills.some((skill) => skill.slug === slug)),
        });
      },
    },
    {
      definition: {
        name: input.names.read,
        description: "Read an assigned and currently granted skill before applying it. User scope and existing permissions always take precedence.",
        parameters: z.toJSONSchema(skillInput),
      },
      execute: async (args) => {
        const { slug } = skillInput.parse(args);
        const skill = (await input.assigned()).find((item) => item.slug === slug);
        if (!skill) throw new Error("Skill is not assigned and granted to this profile.");
        return JSON.stringify(skill);
      },
    },
  ];
}

export function createSoftwareSkillTools(role: SoftwareSkillRole, granted: () => Promise<SpecialistSkill[]>) {
  return createAssignedSkillTools({
    role,
    names: softwareSkillTools,
    required: [softwareSkillSlugs[role]],
    assigned: async () => assignedSoftwareSkills(role, await granted()),
    listDescription: "List the skills assigned to this software development specialist and currently granted by OpenDuet.",
  });
}
