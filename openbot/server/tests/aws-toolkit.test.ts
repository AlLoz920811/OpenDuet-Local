import { test, expect } from "bun:test";
import { mkdtemp, writeFile, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createAwsToolkitTools } from "../src/openduet/multiagent/aws-toolkit";

import type { HeadlessTool } from "@openbot/toolkit/headless-tools";

test("infrastructure skill reads require a current grant, stay scoped and paginate", async () => {
  const root = await mkdtemp(join(tmpdir(), "od-awstk-"));
  try {
    const path = join(root, "aws-auth");
    await mkdir(path);
    await writeFile(join(path, ".aws-skill-metadata"), JSON.stringify({ version: "v4" }));
    await writeFile(join(path, "SKILL.md"), "a".repeat(8010));
    const scope = { ownerId: "owner", botId: "openduet" };
    const env = { OPENDUET_TF_OWNER_ID: scope.ownerId, OPENDUET_TF_BINARY:join(root,"terraform"), OPENDUET_AWS_TOOLKIT_PROFILE:"openduet",OPENDUET_AWS_TOOLKIT_UVX:join(root,"uvx"),OPENDUET_AWS_SKILLS_DIR:root };
    let assigned = true;
    const grants = async () => assigned ? [{ slug:"awstk-aws-auth", title:"aws-auth", summary:"Autenticación", instructions:"A" }] : [];
    const tools = createAwsToolkitTools(scope, grants, env);
    const context = { signal: new AbortController().signal } as Parameters<HeadlessTool["execute"]>[1];
    expect(createAwsToolkitTools({...scope,ownerId:"other"}, grants, env)).toHaveLength(0);
    expect(await tools[0].execute({skill:"aws-auth"}, context)).toMatchObject({ totalAssigned: 1,
      skills: [{ name:"aws-auth", version:"v4", catalogVersion:null, synchronized:false }] });
    expect(await tools[0].execute({skill:"aws-storage"}, context)).toMatchObject({skills: []});
    expect(await tools[1].execute({skill:"aws-auth"},context)).toMatchObject({nextOffset:8000});
    expect(await tools[1].execute({skill:"aws-auth",offset:8000},context)).toMatchObject({text:"a".repeat(10),nextOffset:null});
    await expect(tools[1].execute({skill:"aws-auth",file:"../secret.md"},context)).rejects.toThrow();
    assigned=false;
    await expect(tools[1].execute({skill:"aws-auth"},context)).rejects.toThrow("asignada");
    await expect(tools[2].execute({query:"SQS"},context)).rejects.toThrow("asignadas");
  } finally { await rm(root, { recursive:true, force:true }); }
});
