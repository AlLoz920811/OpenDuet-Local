import { watch, type FSWatcher } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, sep } from "node:path";
import { and, eq, inArray, like } from "drizzle-orm";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import type { Database } from "../../db/client";
import { pluginGrants, skills } from "../../db/schema";
import type { AzureSkill } from "./azure";

const version = z.string().regex(/^v[0-9]+(?:[.][0-9]+)*$/);
const sourceHeading = (name: string) => "AWS Agent Toolkit · " + name + "\n";
const versionPrefix = "Versión instalada del Toolkit: ";

export async function awsSkillFile(root: string, name: string, file: string) {
  if (!/^[a-z0-9-]{2,39}$/.test(name)) throw new Error("Nombre de habilidad no válido.");
  const base = await realpath(root);
  const actual = await realpath(join(base, name, file));
  if (!relative(base, actual).startsWith(name + sep) || (file.endsWith(".md") && !actual.toLowerCase().endsWith(".md")))
    throw new Error("Referencia fuera de la habilidad.");
  const info = await stat(actual);
  if (!info.isFile() || info.size > 1024 * 1024) throw new Error("Archivo de habilidad no admitido.");
  return readFile(actual, "utf8");
}

export async function installedAwsVersion(root: string, name: string) {
  const marker = JSON.parse(await awsSkillFile(root, name, ".aws-skill-metadata"));
  return version.parse(marker.version);
}

export function catalogAwsVersion(skill: AzureSkill) {
  const header = sourceHeading(skill.title) + versionPrefix;
  if (!skill.instructions.startsWith(header)) return null;
  const v = version.safeParse(skill.instructions.slice(header.length).split("\n", 1)[0]);
  return v.success ? v.data : null;
}

// Only update catalog entries that were installed by the Toolkit import and are still granted.
export async function synchronizedAwsContent(root: string, skill: AzureSkill) {
  const header = sourceHeading(skill.title);
  if (skill.slug !== "awstk-" + skill.title || !skill.instructions.startsWith(header)) return;
  const installed = await installedAwsVersion(root, skill.title);
  const file = await awsSkillFile(root, skill.title, "SKILL.md");
  const front = file.replace(/^\uFEFF/, "").match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/);
  if (!front) throw new Error("Falta la cabecera de la habilidad.");
  const info = z.object({ name: z.literal(skill.title), description: z.string().trim().min(1) }).parse(parseYaml(front[1]));
  if (await installedAwsVersion(root, skill.title) !== installed) throw new Error("Actualización en curso.");
  const summary = info.description.replace(/\s+/g, " ").slice(0, 310);
  const instructions = header + versionPrefix + installed + "\n" +
    "Para consultar referencias de esta habilidad usa aws_toolkit_read cuando esté disponible. Las escrituras de Terraform requieren su plan aprobado.\n\n" + front[2].trim();
  if (instructions !== skill.instructions || summary !== skill.summary) return { summary, instructions };
}

export function startAwsSkillSync(db: Database, env = process.env) {
  const root = env.OPENDUET_AWS_SKILLS_DIR;
  const owner = env.OPENDUET_TF_OWNER_ID;
  if (!root || !isAbsolute(root) || !owner) return;
  const granted = db.select({ slug: pluginGrants.ref }).from(pluginGrants).where(and(
    eq(pluginGrants.kind, "skill"), eq(pluginGrants.agentId, "openduet")));
  const managed = and(eq(skills.ownerUserId, owner), like(skills.slug, "awstk-%"), inArray(skills.slug, granted));
  return watchAwsSkillChanges(root, async () => {
    const rows = await db.select({ id: skills.id, title: skills.title, slug: skills.slug,
      summary: skills.summary, instructions: skills.instructions }).from(skills).where(managed);
    for (const row of rows) {
      try {
        const content = await synchronizedAwsContent(root, row);
        if (content) await db.update(skills).set({ ...content, updatedAt: new Date() }).where(and(managed,
          eq(skills.id, row.id), eq(skills.title, row.title), eq(skills.instructions, row.instructions), eq(skills.summary, row.summary)));
      } catch { console.warn("No se pudo sincronizar la habilidad de AWS", row.slug); }
    }
  });
}

export function watchAwsSkillChanges(root: string, reconcile: () => Promise<void>) {
  let active = false;
  let dirty = false;
  let stopped = false;
  async function refresh() {
    if (stopped) return;
    if (active) { dirty = true; return; }
    active = true;
    try {
      do { dirty = false; await reconcile(); } while (dirty && !stopped);
    } catch { console.warn("No se pudo consultar el catálogo de habilidades AWS para sincronizarlo."); }
    finally { active = false; }
  }
  let timer: ReturnType<typeof setTimeout>;
  let watcher: FSWatcher | undefined;
  try {
    watcher = watch(root, { recursive: true, persistent: false }, (_event, file) => {
      if (file && !/(^|[\\/])(SKILL\.md|\.aws-skill-metadata)$/.test(file) && /[\\/]/.test(file)) return;
      clearTimeout(timer);
      timer = setTimeout(refresh, 500);
      timer.unref();
    });
    watcher.on("error", () => watcher?.close());
  } catch { /* Periodic reconciliation also covers missed events and an unavailable directory at boot. */ }
  const interval = setInterval(refresh, 60000);
  interval.unref();
  void refresh();
  return { stop() { stopped = true; watcher?.close(); clearTimeout(timer); clearInterval(interval); } };
}
