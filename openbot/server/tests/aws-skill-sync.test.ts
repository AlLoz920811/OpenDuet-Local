import { test, expect } from "bun:test";
import { mkdir, mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { catalogAwsVersion, synchronizedAwsContent, watchAwsSkillChanges } from "../src/openduet/multiagent/aws-skill-sync";

test("startup catches up and Toolkit filesystem events refresh the same skill once per release", async () => {
  const root = await mkdtemp(join(tmpdir(), "od-aws-sync-"));
  const dir = join(root, "aws-auth");
  const marker = join(dir, ".aws-skill-metadata");
  const skill = { slug: "awstk-aws-auth", title: "aws-auth", summary: "", instructions: "AWS Agent Toolkit · aws-auth\nLegacy" };
  const guide = (body: string) => "---\nname: aws-auth\ndescription: AWS authentication\nversion: 1\n---\n" + body;
  let cleanup: ReturnType<typeof watchAwsSkillChanges> | undefined;
  try {
    await mkdir(dir);
    await writeFile(join(dir, "SKILL.md"), guide("First release."));
    await writeFile(marker, '{"version":"v9"}');
    const updated: string[] = [];
    const initial = Promise.withResolvers<void>();
    const upgrade = Promise.withResolvers<void>();
    cleanup = watchAwsSkillChanges(root, async () => {
      const change = await synchronizedAwsContent(root, skill);
      if (!change) return;
      Object.assign(skill, change);
      const version = catalogAwsVersion(skill)!;
      updated.push(version);
      if (version === "v9") initial.resolve();
      if (version === "v10") upgrade.resolve();
    });
    await initial.promise;
    await writeFile(join(dir, "SKILL.md"), guide("Second release."));
    await writeFile(marker, '{"version":"v10"}');
    await upgrade.promise;
    expect(updated).toEqual(["v9", "v10"]);
    expect(skill.instructions).toContain("Second release.");
    expect(await synchronizedAwsContent(root, skill)).toBeUndefined();
    expect(await synchronizedAwsContent(root, {...skill, instructions:"Privada"})).toBeUndefined();
    await writeFile(marker, "{}");
    await expect(synchronizedAwsContent(root, skill)).rejects.toThrow();
    expect(catalogAwsVersion(skill)).toBe("v10");
  } finally { cleanup?.stop(); await rm(root, { recursive:true, force:true }); }
}, 12000);
