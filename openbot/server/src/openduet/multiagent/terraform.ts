import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { access, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import type { HeadlessTool } from "@openbot/toolkit/headless-tools";
import { terraformApplyRef } from "@openbot/shared/terraform-approval";
import { ApprovalRefusedError, type ApprovalGate } from "../../approvals/types";
import { configuration, destination, requestSchema } from "./terraform-modules";

type Scope = { ownerId: string; botId: string; threadId: string };
const hash = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const identifier = z.string().regex(/^[a-f0-9]{64}$/);
const planArgs = z.strictObject({ planId: identifier });
const change = z.object({ address: z.string(), change: z.object({ actions: z.array(z.string()) }) });
const changesSchema = z.object({ resource_changes: z.array(change).default([]) });
const savedSchema = z.object({
  ownerId: z.string(), botId: z.string(), threadId: z.string(), planId: identifier,
  request: requestSchema, account: z.string(), region: z.string(), profile: z.string().optional(), digest: identifier,
  created: z.number(), changes: z.array(z.object({ address: z.string(), actions: z.array(z.string()) })),
});
type Saved = z.infer<typeof savedSchema>;
type Run = (exe: string, cwd: string, args: string[], signal: AbortSignal, env: NodeJS.ProcessEnv) => Promise<string>;

const runTerraform: Run = (exe, cwd, args, signal, env) => new Promise((resolve, reject) => {
  const child = spawn(exe, args, { cwd, env, windowsHide: true, shell: false,
    stdio: ["ignore", "pipe", "pipe"], signal: AbortSignal.any([signal, AbortSignal.timeout(180000)]) });
  const out: Buffer[] = [];
  let size = 0;
  let diagnostic = "";
  child.stdout.on("data", (data: Buffer) => {
    size += data.length;
    if (size <= 12_000_000) out.push(data); else child.kill();
  });
  child.stderr.on("data", (data: Buffer) => {
    // Do not put provider output, plans, tokens or environment variables into the chat.
    const text = data.toString();
    if (/credentials|authenticat|az login|unauthorized|invalid_grant/i.test(text)) diagnostic = " Comprueba la sesión de la nube.";
    else if (/forbidden|permission denied|403/i.test(text)) diagnostic = " Comprueba los permisos del destino.";
    else if (/could not retrieve|install provider|registry.terraform.io/i.test(text)) diagnostic = " Comprueba la instalación del proveedor.";
  });
  child.once("error", reject);
  child.once("close", code => code === 0 && size <= 12_000_000 ? resolve(Buffer.concat(out).toString())
    : reject(new Error(`Terraform ${args[0]} no terminó correctamente (${code}).${diagnostic}`)));
});

// Serialize initialization and execution on the same local state across parallel chat jobs.
const active = new Map<string, Promise<void>>();
async function withState<T>(work: string, signal: AbortSignal, action: () => Promise<T>) {
  const previous = active.get(work) ?? Promise.resolve();
  const result = previous.then(() => { signal.throwIfAborted(); return action(); });
  const settled = result.then(() => {}, () => {});
  active.set(work, settled);
  try { return await result; }
  finally { if (active.get(work) === settled) active.delete(work); }
}
async function record(path: string, value: unknown) {
  const staging = path + "." + randomUUID();
  await writeFile(staging, JSON.stringify(value), { flag: "wx", mode: 0o600 });
  await rename(staging, path);
}
async function readSaved(path: string) {
  try { return savedSchema.parse(JSON.parse(await readFile(path, "utf8"))); }
  catch (e) { if ((e as NodeJS.ErrnoException).code === "ENOENT") return; throw e; }
}
export function terraformEnabled(owner: string, bot: string, env = process.env) {
  return bot === "openduet" && owner === env.OPENDUET_TF_OWNER_ID && Boolean(env.OPENDUET_TF_BINARY && isAbsolute(env.OPENDUET_TF_BINARY));
}

export function createTerraformTools(scope: Scope, nested: boolean, gate: ApprovalGate,
  env = process.env, run: Run = runTerraform): HeadlessTool[] {
  if (!terraformEnabled(scope.ownerId, scope.botId, env)) return [];
  const exe = env.OPENDUET_TF_BINARY!;
  const root = env.OPENDUET_TF_DATA_DIR || join(env.LOCALAPPDATA || homedir(), "OpenDuet", "terraform");
  if (!isAbsolute(root)) throw new Error("Configura un directorio privado absoluto para Terraform.");
  const identity = { ownerId: scope.ownerId, botId: scope.botId, threadId: scope.threadId };
  const plans = join(root, "plans");
  async function resolveTarget(request: z.infer<typeof requestSchema>) {
    if (request.previewOnly) return destination(request.cloud, true, env);
    const config = { ...env };
    // Local operator-owned configuration, outside every agent workspace. Re-read at approval
    // to reject a changed account/region without interrupting other pending approvals.
    try {
      const accounts = z.record(z.string(), z.strictObject({ account: z.string(), region: z.string().regex(/^[a-z][a-z0-9-]{1,30}$/),
        profile: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/).optional() }))
        .parse(JSON.parse(await readFile(join(root, "targets.json"), "utf8")));
      const grant = accounts[request.cloud];
      if (!grant) throw new Error("No hay destino autorizado para esta nube.");
      config[`OPENDUET_TF_${request.cloud.toUpperCase()}_ACCOUNT`] = grant.account;
      config[`OPENDUET_TF_${request.cloud.toUpperCase()}_REGION`] = grant.region;
      if (request.cloud === "aws" && grant.profile) config.OPENDUET_TF_AWS_PROFILE = grant.profile;
    } catch (err) { if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err; }
    return destination(request.cloud, false, config);
  }
  function paths(request: z.infer<typeof requestSchema>, account: string, region: string) {
    const key = hash(JSON.stringify([scope.ownerId, scope.botId, request.cloud, account, region, request.name, !!request.previewOnly]));
    return join(root, "deployments", key);
  }
  function childEnv(cloud: string, offline: boolean) {
    const base = /^(path|pathext|home|userprofile|systemroot|windir|systemdrive|comspec|localappdata|appdata|programdata|programfiles(?:\(x86\))?|tmp|temp|lang|https?_proxy|no_proxy|ssl_cert_file)$/i;
    const credentials = cloud === "aws" ? /^(AWS_(PROFILE|CONFIG_FILE|SHARED_CREDENTIALS_FILE|ACCESS_KEY_ID|SECRET_ACCESS_KEY|SESSION_TOKEN|ROLE_ARN|WEB_IDENTITY_TOKEN_FILE))$/
      : cloud === "azure" ? /^(AZURE_CONFIG_DIR|ARM_(CLIENT_ID|TENANT_ID|CLIENT_SECRET|USE_OIDC|OIDC_TOKEN_FILE_PATH|USE_MSI))$/
      : /^(GOOGLE_APPLICATION_CREDENTIALS|CLOUDSDK_CONFIG)$/;
    const clean = Object.fromEntries(Object.entries(env).filter(([key]) =>
      base.test(key) || (!offline && credentials.test(key))));
    return { ...clean, TF_IN_AUTOMATION: "true", TF_INPUT: "false", CHECKPOINT_DISABLE: "1" };
  }
  function summary(s: Saved) {
    return { planId: s.planId, cloud: s.request.cloud, name: s.request.name, account: s.account,
      region: s.region, previewOnly: !!s.request.previewOnly, changes: s.changes, sha256: s.digest,
      expiresAt: new Date(s.created + 86400000).toISOString(), applied: false };
  }
  return [{
    definition: { name: "terraform_plan", description: "Create and save a scoped Terraform plan. No apply. Azure resource group, GCP private storage bucket, or AWS encrypted SQS queue. Supply cloud and a lowercase name. Set previewOnly=true ONLY for an explicitly requested offline simulation. Returns changes and planId.", parameters: z.toJSONSchema(requestSchema) },
    execute: async (raw, { signal, toolCallId }) => {
      const request = requestSchema.parse(raw);
      const target = await resolveTarget(request);
      const work = paths(request, target.account, target.region);
      const planId = hash(JSON.stringify([identity, toolCallId, request, target]));
      const dir = join(plans, planId);
      const meta = join(dir, "metadata.json");
      return withState(work, signal, async () => {
        const existing = await readSaved(meta);
        if (existing) return summary(existing);
        await mkdir(dir, { recursive: true, mode: 0o700 });
        await mkdir(work, { recursive: true, mode: 0o700 });
        const config = JSON.stringify(configuration(target, request.name));
        const main = join(work, "main.tf.json");
        try { await writeFile(main, config, { flag: "wx", mode: 0o600 }); }
        catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "EEXIST" || await readFile(main, "utf8") !== config)
            throw new Error("La configuración existente cambió. Revisa el destino antes de continuar.");
        }
        const child = childEnv(request.cloud, target.previewOnly);
        const init = ["init", "-input=false", "-no-color"];
        const mirror = join(env.OPENDUET_TF_PROVIDER_MIRROR || join(root, "providers"), request.cloud);
        if (await access(mirror).then(() => true, () => false)) init.push("-plugin-dir=" + mirror);
        await run(exe, work, init, signal, child);
        let document: unknown;
        const file = join(dir, "plan-" + randomUUID());
        if (target.previewOnly) {
          const provider = Object.keys(configuration(target, request.name).provider)[0];
          // The test file lives only in this deployment's separate rehearsal directory.
          await writeFile(join(work, "preview.tftest.hcl"), `mock_provider "${provider}" {}\nrun "preview" {\n  command = plan\n}\n`);
          // Verbose JSON test output also includes the entire AWS provider schema.
          // The human plan omits those schemas. Accept only an unambiguous fresh create-only rehearsal.
          const report = await run(exe, work, ["test", "-no-color", "-verbose", "-filter=preview.tftest.hcl"], signal, child);
          const created = [...report.matchAll(/^\s*# ([\w.]+) will be created\s*$/gm)].map(match => match[1]);
          const count = /Plan: (\d+) to add, 0 to change, 0 to destroy\./.exec(report);
          if (!count || !created.length || created.length !== Number(count[1])) throw new Error("Plan de ensayo incompleto.");
          document = { resource_changes: created.map(address => ({ address, change: { actions: ["create"] } })) };
          await writeFile(file, report, { flag: "wx", mode: 0o600 });
        } else {
          await run(exe, work, ["plan", "-input=false", "-no-color", "-lock-timeout=10s", "-out=" + file], signal, child);
          document = JSON.parse(await run(exe, work, ["show", "-json", file], signal, child));
        }
        const changes = changesSchema.parse(document).resource_changes.map(({ address, change }) => ({ address, actions: change.actions }));
        const saved: Saved = { ...identity, request, planId, account: target.account, region: target.region, profile: target.profile,
          created: Date.now(), changes, digest: hash(await readFile(file)) };
        await rename(file, join(dir, "plan"));
        await record(meta, saved);
        return summary(saved);
      });
    },
  }, {
    definition: { name: "terraform_apply", description: "Request one-time human approval for this exact saved plan in the same chat. Use when asked to show an approval, even if the user says stop before execution. Only an actual human decision can proceed. Offline plans stay offline.", parameters: z.toJSONSchema(planArgs) },
    execute: async (raw, { signal }) => {
      const { planId } = planArgs.parse(raw);
      const dir = join(plans, planId);
      const saved = await readSaved(join(dir, "metadata.json"));
      if (!saved || saved.planId !== planId || saved.ownerId !== scope.ownerId || saved.botId !== scope.botId || saved.threadId !== scope.threadId)
        throw new Error("El plan no pertenece a este chat.");
      const validate = async () => {
        const target = await resolveTarget(saved.request);
        if (saved.account !== target.account || saved.region !== target.region || saved.profile !== target.profile || Date.now() - saved.created >= 86400000 ||
          hash(await readFile(join(dir, "plan"))) !== saved.digest) throw new Error("El plan cambió o caducó. Genera uno nuevo.");
      };
      await validate();
      const done = join(dir, "result.json");
      try { return JSON.parse(await readFile(done, "utf8")); }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
      if (nested) throw new ApprovalRefusedError("El plan está listo. Solicita la autorización individual mediante perform_workflow_action.");
      const actions = saved.changes.map(c => c.actions.join("/") + " " + c.address).join(", ");
      const label = `${saved.request.cloud.toUpperCase()} · ${saved.request.name} · ${saved.account} · ${saved.region} · ${actions || "sin cambios"} · ${saved.digest.slice(0,12)}`;
      const permit = await gate({ actorId: scope.ownerId, botId: scope.botId, toolRef: terraformApplyRef, effect: "write",
        scope: (saved.request.previewOnly ? "ensayo local sin despliegue · " : "") + label, args: { planId, sha256: saved.digest } });
      if (permit?.replay !== undefined) return permit.replay;
      await validate();
      const work = paths(saved.request, saved.account, saved.region);
      return withState(work, signal, async () => {
        await validate();
        try { return JSON.parse(await readFile(done, "utf8")); }
        catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
        // A crash after dispatch cannot safely distinguish a partially applied plan. Never retry it automatically.
        try { await writeFile(join(dir, "started"), new Date().toISOString(), { flag: "wx", mode: 0o600 }); }
        catch(e) { if ((e as NodeJS.ErrnoException).code === "EEXIST") throw new Error("La ejecución ya se inició. Concilia su estado antes de continuar."); throw e; }
        if (!saved.request.previewOnly) await run(exe, work,
          ["apply", "-input=false", "-no-color", "-lock-timeout=10s", join(dir, "plan")], signal, childEnv(saved.request.cloud, false));
        const result = { planId, sha256: saved.digest, applied: !saved.request.previewOnly, rehearsal: !!saved.request.previewOnly };
        await record(done, result);
        await permit?.complete(result);
        return result;
      });
    },
  }];
}
