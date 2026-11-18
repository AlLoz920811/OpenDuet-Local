import { createHash } from "node:crypto";
import { lstat, readdir, readFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse as parseYaml } from "yaml";
import { motionProfiles } from "../server/src/openduet/multiagent/motion";

/** Local installer only. No database writes, connector grants, shell execution or paid jobs. */
const BOT = "openduet";
const MARKER = "<!-- OpenDuet managed Motion skill bundle v1 -->";
const SLUGS = [
  "cinematic-storyboard",
  "blender-motion-graphics",
  "cinematic-media-pipeline",
  "scroll-film-runtime",
] as const;
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "skills");
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
type Skill = {
  slug: string;
  title: string;
  summary: string;
  instructions: string;
  ownerUserId?: string | null;
  grantedTo?: string[];
};
type Resource = { path: string; text: string; sha256: string };
type Bundle = { skill: Skill; resources: Resource[]; base: string };
type Review = { revision: string; files: { path: string; text: string }[] };
type Options = {
  url: string;
  apply: boolean;
  reviewedGuides?: string;
  instructionsOnly: boolean;
};

function options(args: string[]): Options | null {
  if (args.includes("--help")) return null;
  let url = "";
  let apply = false;
  let dryRun = false;
  let instructionsOnly = false;
  let reviewedGuides: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--apply") apply = true;
    else if (arg === "--dry-run") dryRun = true;
    else if (arg === "--instructions-only") instructionsOnly = true;
    else if (arg === "--url") url = args[++i] ?? "";
    else if (arg === "--reviewed-guides") reviewedGuides = args[++i];
    else throw new Error(`Unsupported option: ${arg}`);
  }
  if (dryRun && apply)
    throw new Error("Choose --dry-run or --apply, not both.");
  if (!url) throw new Error("An explicit --url loopback origin is required.");
  const parsed = new URL(url);
  if (
    !["http:", "https:"].includes(parsed.protocol) ||
    !["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname) ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash ||
    parsed.pathname !== "/"
  )
    throw new Error(
      "Use a local origin only, without credentials, path or query.",
    );
  if (reviewedGuides !== undefined && !/^[a-f0-9]{64}$/.test(reviewedGuides)) {
    throw new Error(
      "--reviewed-guides must be the SHA-256 from a reviewed dry-run.",
    );
  }
  return { url: parsed.origin, apply, reviewedGuides, instructionsOnly };
}

class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly missingFile: boolean,
    path: string,
    approvalRequired = false,
  ) {
    // Never echo a response body: it may contain provider details or private configuration.
    super(
      approvalRequired
        ? `Local API ${path} requires approval from a conversation with this Bot. No file was written. Use the normal conversational approval flow, or explicitly select --instructions-only to register embedded text without copying files.`
        : `Local API ${path} returned HTTP ${status}.`,
    );
  }
}

function api(origin: string) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
  };
  if (process.env.OPENDUET_SESSION_COOKIE)
    headers.Cookie = process.env.OPENDUET_SESSION_COOKIE;
  return async <T>(path: string, body?: unknown): Promise<T> => {
    let response: Response;
    try {
      response = await fetch(`${origin}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers,
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: "error",
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new Error(
        `Cannot reach local API ${path}; verify the local service and session.`,
      );
    }
    const result = await response.json().catch(() => null);
    if (!response.ok) {
      throw new ApiError(
        response.status,
        response.status === 404 &&
          typeof result?.error === "string" &&
          result.error.startsWith("There is no file at "),
        path,
        typeof result?.error === "string" &&
          result.error.startsWith(
            "This action needs your approval, but it was not started from a conversation",
          ),
      );
    }
    if (!result || typeof result !== "object")
      throw new Error(`Invalid JSON from ${path}.`);
    return result as T;
  };
}

async function loadBundle(
  slug: string,
  instructionsOnly: boolean,
): Promise<Bundle> {
  const directory = join(ROOT, slug);
  const sources: { name: string; text: string }[] = [];
  async function walk(path: string) {
    const info = await lstat(path);
    if (info.isSymbolicLink())
      throw new Error(`Symlinks are not packaged: ${slug}.`);
    if (info.isDirectory()) {
      for (const entry of (await readdir(path)).sort()) {
        if (entry === "__pycache__" || entry.startsWith(".")) continue;
        await walk(join(path, entry));
      }
      return;
    }
    if (!info.isFile()) throw new Error(`Unsupported resource in ${slug}.`);
    const name = relative(directory, path).replaceAll("\\", "/");
    if (
      !/\.(md|py|json|ts|js|txt|yaml|yml)$/.test(name) ||
      info.size > 512_000
    ) {
      throw new Error(
        `Resource must be text and at most 512 KB: ${slug}/${name}.`,
      );
    }
    const text = new TextDecoder("utf-8", { fatal: true }).decode(
      await readFile(path),
    );
    sources.push({ name, text });
  }
  await walk(directory);
  const source = sources.find((file) => file.name === "SKILL.md")?.text;
  const frontmatter = source?.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
  if (!source || !frontmatter)
    throw new Error(`Missing SKILL.md frontmatter: ${slug}.`);
  const metadata = parseYaml(frontmatter[1]);
  if (metadata?.name !== slug || typeof metadata.description !== "string") {
    throw new Error(`Invalid skill metadata: ${slug}.`);
  }
  const hash = sha(JSON.stringify(sources));
  const base = `skills/openduet-motion/${slug}/${hash.slice(0, 16)}`;
  const embedded = sources
    .filter((file) => file.name !== "SKILL.md")
    .map((file) => {
      const fence = "`".repeat(
        Math.max(
          3,
          ...[...file.text.matchAll(/`+/g)].map((match) => match[0].length + 1),
        ),
      );
      return `### ${file.name}\nSHA-256: ${sha(file.text)}\n\n${fence}\n${file.text.trimEnd()}\n${fence}`;
    })
    .join("\n\n");
  const instructions = instructionsOnly
    ? `${MARKER}\nDelivery: embedded text. No files were copied to the bot workspace.\nSource package: skills/${slug} in the source repository (not a bot workspace execution path).\nSKILL.md SHA-256: ${sha(source)}\nThe relative references below refer to embedded resources when present. Do not claim these scripts exist as executable workspace files. Materialize them through normal authorized file tools only if execution is required. The skill grants no tools or permissions.\n\n${source.trim()}${embedded ? `\n\n## Embedded resources\n\n${embedded}` : ""}`
    : `${MARKER}\nWorkspace bundle: ${base}\nResolve this skill's relative resource paths against that workspace directory. The skill grants no tools or permissions.\n\n${source.trim()}`;
  return {
    base,
    skill: {
      slug,
      title: slug
        .split("-")
        .map((word) => word[0].toUpperCase() + word.slice(1))
        .join(" "),
      summary: metadata.description,
      instructions,
    },
    resources: sources.map((file) => ({
      path: `${base}/${file.name}`,
      text: file.text,
      sha256: sha(file.text),
    })),
  };
}

export async function provision(args: string[]) {
  const opt = options(args);
  if (!opt) {
    console.log(
      "bun --no-env-file scripts/provision-motion-skills.ts --url http://127.0.0.1:3001 [--dry-run | --apply] [--instructions-only] [--reviewed-guides SHA256]\nDefault: dry-run. --instructions-only embeds resources in registered skill text without workspace file requests. Optional authentication: OPENDUET_SESSION_COOKIE in the process environment. It is never printed. No .env file is read by this script.",
    );
    return;
  }
  const request = api(opt.url);
  const bundles = await Promise.all(
    SLUGS.map((slug) => loadBundle(slug, opt.instructionsOnly)),
  );
  const [catalogue, granted] = await Promise.all([
    request<{ skills: Skill[] }>("/api/plugins"),
    request<{ skills: Skill[] }>(`/api/plugins/for/${BOT}`),
  ]);
  if (!Array.isArray(catalogue.skills) || !Array.isArray(granted.skills)) {
    throw new Error(
      "The local API did not return the expected skill catalogue.",
    );
  }
  const sameSkill = (a: Skill, b: Skill) =>
    a.title === b.title &&
    a.summary === b.summary &&
    a.instructions === b.instructions;
  const registrations = bundles.filter(({ skill }) => {
    const existing = catalogue.skills.find((item) => item.slug === skill.slug);
    if (!existing || sameSkill(existing, skill)) return !existing;
    if (
      !existing.instructions.startsWith(MARKER) ||
      existing.ownerUserId === null
    ) {
      throw new Error(
        `Preserved existing skill ${skill.slug}: it is not this installer's private bundle.`,
      );
    }
    return true;
  });
  const required = [
    ...new Set(Object.values(motionProfiles).flatMap((p) => p.skills)),
  ].sort();
  const available = new Set([
    ...catalogue.skills.map((item) => item.slug),
    ...SLUGS,
  ]);
  const existingGrants = new Set(granted.skills.map((item) => item.slug));
  const grants = required.filter(
    (slug) => available.has(slug) && !existingGrants.has(slug),
  );
  const missingProfileSkills = required.filter((slug) => !available.has(slug));
  const fileApi = `/api/computers/${BOT}/files`;
  const pending: Resource[] = [];
  async function readResource(path: string) {
    try {
      const file = await request<{ text: string; truncated: boolean }>(
        `${fileApi}/read`,
        { path },
      );
      if (typeof file.text !== "string" || file.truncated)
        throw new Error(`Cannot verify complete file ${path}.`);
      return file.text;
    } catch (error) {
      if (error instanceof ApiError && error.missingFile) return null;
      throw error;
    }
  }
  for (const file of opt.instructionsOnly
    ? []
    : bundles.flatMap((bundle) => bundle.resources)) {
    const text = await readResource(file.path);
    if (text === null) pending.push(file);
    else if (sha(text) !== file.sha256)
      throw new Error(`Immutable resource conflict: ${file.path}.`);
  }
  const reviews = new Map<string, Review>();
  const guides = new Map<string, string>();
  for (const file of pending) {
    const review = await request<Review>(`${fileApi}/project-instructions`, {
      paths: [file.path],
    });
    if (
      !/^[a-f0-9]{64}$/.test(review.revision) ||
      !Array.isArray(review.files)
    ) {
      throw new Error(
        "Invalid project-instructions response; workspace files were not changed.",
      );
    }
    reviews.set(file.path, review);
    for (const guide of review.files) {
      if (guides.has(guide.path) && guides.get(guide.path) !== guide.text) {
        throw new Error(
          "Workspace guides changed during planning; rerun the dry-run.",
        );
      }
      guides.set(guide.path, guide.text);
    }
  }
  const reviewHash = guides.size
    ? sha(JSON.stringify([...guides].sort(([a], [b]) => a.localeCompare(b))))
    : null;
  const report = {
    mode: opt.apply ? "apply" : "dry-run",
    delivery: opt.instructionsOnly ? "embedded-text" : "workspace-files",
    origin: opt.url,
    bot: BOT,
    existingSkillCount: catalogue.skills.length,
    register: registrations.map((bundle) => bundle.skill.slug),
    grant: grants,
    resources: pending.map(({ path, sha256 }) => ({ path, sha256 })),
    embeddedResources: opt.instructionsOnly
      ? bundles.flatMap((bundle) =>
          bundle.resources.map((file) => ({
            source: `skills/${bundle.skill.slug}/${file.path.slice(bundle.base.length + 1)}`,
            sha256: file.sha256,
          })),
        )
      : [],
    limitations: opt.instructionsOnly
      ? [
          "Validator source is embedded and remains in the repository; executing it in the bot workspace requires an authorized file copy. No workspace execution path is claimed.",
        ]
      : [],
    guides: [...guides].map(([path, text]) => ({ path, sha256: sha(text) })),
    reviewedGuides: reviewHash,
    missingProfileSkills,
    global: false,
  };
  if (!opt.apply) {
    console.log(JSON.stringify({ ...report, applied: false }, null, 2));
    return;
  }
  if (reviewHash && opt.reviewedGuides !== reviewHash) {
    throw new Error(
      `Read the applicable workspace guides reported by --dry-run, then pass --reviewed-guides ${reviewHash}. No writes were made.`,
    );
  }
  // Copy and verify first; never register instructions pointing at absent resources.
  for (const file of pending) {
    const before = await readResource(file.path);
    if (before !== null) {
      if (sha(before) !== file.sha256)
        throw new Error(`Concurrent resource conflict: ${file.path}.`);
      continue;
    }
    const result = await request<{ path?: string; refused?: boolean }>(
      `${fileApi}/write`,
      {
        path: file.path,
        contents: file.text,
        append: false,
        instructionsRevision: reviews.get(file.path)?.revision,
      },
    );
    if (result.refused || result.path !== file.path)
      throw new Error(
        `Workspace write refused: ${file.path}. Rerun --dry-run; do not bypass policy.`,
      );
    const copied = await readResource(file.path);
    if (copied === null || sha(copied) !== file.sha256)
      throw new Error(`Copy verification failed: ${file.path}.`);
  }
  for (const { skill } of registrations) {
    await request("/api/plugins/skills", { ...skill, global: false });
    // Deliberately omit tools: the API preserves any existing declarations.
  }
  for (const slug of grants) {
    await request("/api/plugins/grants", {
      kind: "skill",
      ref: slug,
      agentId: BOT,
    });
  }
  const [after, afterGrants] = await Promise.all([
    request<{ skills: Skill[] }>("/api/plugins"),
    request<{ skills: Skill[] }>(`/api/plugins/for/${BOT}`),
  ]);
  for (const { skill } of bundles) {
    if (
      !after.skills.some(
        (item) => item.slug === skill.slug && sameSkill(item, skill),
      ) ||
      !afterGrants.skills.some((item) => item.slug === skill.slug)
    ) {
      throw new Error(`Registration/grant verification failed: ${skill.slug}.`);
    }
  }
  for (const skill of catalogue.skills) {
    const current = after.skills.find((item) => item.slug === skill.slug);
    if (
      !current ||
      (!SLUGS.includes(skill.slug as (typeof SLUGS)[number]) &&
        !sameSkill(current, skill))
    ) {
      throw new Error(
        `Concurrent catalogue change detected for ${skill.slug}; inspect without rolling back others' work.`,
      );
    }
    if (
      (skill.grantedTo ?? []).some(
        (bot) => !(current.grantedTo ?? []).includes(bot),
      )
    ) {
      throw new Error(
        `An existing grant changed concurrently for ${skill.slug}; inspect it.`,
      );
    }
  }
  if (
    [...existingGrants, ...grants].some(
      (slug) => !afterGrants.skills.some((item) => item.slug === slug),
    )
  ) {
    throw new Error(
      "Grant verification found a missing previous or requested skill.",
    );
  }
  console.log(
    JSON.stringify(
      {
        ...report,
        applied: true,
        verified: true,
        finalSkillCount: after.skills.length,
        resourcesVerified: opt.instructionsOnly
          ? 0
          : bundles.reduce((n, b) => n + b.resources.length, 0),
      },
      null,
      2,
    ),
  );
}

if (import.meta.main) {
  provision(process.argv.slice(2)).catch((error) => {
    console.error(
      JSON.stringify({
        ok: false,
        error: error instanceof Error ? error.message : "Provisioning failed.",
      }),
    );
    process.exitCode = 1;
  });
}
