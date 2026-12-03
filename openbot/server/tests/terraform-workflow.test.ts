import { test, expect, afterEach } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createTerraformTools } from "../src/openduet/multiagent/terraform";
import { ApprovalRefusedError, type ApprovalGate } from "../src/approvals/types";
import { roleAllowsTool } from "../src/openduet/multiagent/runners";
import { terraformApplyRef } from "@openbot/shared/terraform-approval";

const scope = { ownerId: "test-owner", botId: "openduet", threadId: "test-thread" };
const context = { toolCallId: "test-call", signal: new AbortController().signal };
const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) {
    if (dirname(resolve(root)) !== resolve(tmpdir())) throw new Error("Unexpected test directory.");
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});

test("only the infrastructure specialist gets Terraform; apply is bound to an immutable approved plan", async () => {
  const root = await mkdtemp(join(tmpdir(), "od-terraform-test-"));
  roots.push(root);
  const env = { OPENDUET_TF_BINARY: join(root, "terraform"), OPENDUET_TF_OWNER_ID:scope.ownerId,
    OPENDUET_TF_DATA_DIR:root, OPENDUET_TF_AWS_ACCOUNT:"123456789012",OPENDUET_TF_AWS_REGION:"us-east-1" };
  let approved = false;
  let applies = 0;
  const cmd = async (_exe: string, _cwd: string, args: string[]) => {
    if (args[0] === "plan") await writeFile(args.find(x=>x.startsWith("-out="))!.slice(5), "test plan");
    if (args[0] === "show") return JSON.stringify({ resource_changes:[{address:"aws_sqs_queue.deployment",change:{actions:["create"]}}] });
    if (args[0] === "apply") applies++;
    return "";
  };
  const gate: ApprovalGate = async (candidate) => {
    expect(candidate.toolRef).toBe(terraformApplyRef);
    if (!approved) throw new ApprovalRefusedError("Pendiente de aprobación");
    return undefined;
  };
  const tools = createTerraformTools(scope, false, gate, env, cmd);
  expect(createTerraformTools({...scope,ownerId:"other"},false,gate,env,cmd)).toHaveLength(0);
  expect(roleAllowsTool("azure","terraform_apply")).toBe(true);
  expect(roleAllowsTool("operator","terraform_apply")).toBe(false);
  const plan = await tools[0].execute({cloud:"aws",name:"equipo-demo"}, context) as {planId:string};
  const args = {planId:plan.planId};
  await expect(tools[1].execute(args,context)).rejects.toThrow("Pendiente");
  const nested = createTerraformTools(scope,true,gate,env,cmd);
  await expect(nested[1].execute(args,context)).rejects.toThrow("autorización");
  await expect(createTerraformTools({...scope,threadId:"other"},false,gate,env,cmd)[1].execute(args,context)).rejects.toThrow("este chat");
  const otherTarget = {...env,OPENDUET_TF_AWS_ACCOUNT:"000000000001"};
  await expect(createTerraformTools(scope,false,gate,otherTarget,cmd)[1].execute(args,context)).rejects.toThrow("cambió");
  expect(applies).toBe(0);
  approved=true;
  await tools[1].execute(args,context);
  await tools[1].execute(args,context);
  expect(applies).toBe(1);
  await writeFile(join(root,"plans",plan.planId,"plan"),"modified");
  await expect(tools[1].execute(args,context)).rejects.toThrow("cambió");
  expect(applies).toBe(1);
});

const bin = process.env.OPENDUET_TF_TEST_BINARY;
for (const cloud of ["azure", "gcp", "aws"] as const) {
  test.skipIf(!bin)(`Terraform CLI produces an offline ${cloud} plan and requires approval`, async () => {
    const root = await mkdtemp(join(tmpdir(), "od-tf-native-test-"));
    roots.push(root);
    const env = { ...process.env, OPENDUET_TF_BINARY:bin, OPENDUET_TF_DATA_DIR:root, OPENDUET_TF_OWNER_ID:scope.ownerId };
    const tools = createTerraformTools(scope,false,async () => { throw new ApprovalRefusedError("Pendiente"); },env);
    const plan = await tools[0].execute({cloud,name:"openduet-test-plan",previewOnly:true},context) as {
      planId:string;changes:{actions:string[]}[]; previewOnly:boolean
    };
    expect(plan.previewOnly).toBe(true);
    expect(plan.changes.map(c=>c.actions)).toEqual([["create"]]);
    await expect(tools[1].execute({planId:plan.planId},context)).rejects.toThrow("Pendiente");
  }, 180000);
}

