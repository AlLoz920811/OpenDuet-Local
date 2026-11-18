import { execFile } from "node:child_process";
import { readFile, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { z } from "zod";
import { markUntrusted } from "../untrusted-content";
import type { McpCallResult, McpTool } from "./mcp";

export const GCP_SKILLS = [
  "gcloud",
  "google-cloud-recipe-auth",
  "google-cloud-recipe-onboarding",
  "cloud-run-basics",
  "iam-helper-for-policy-management",
  "google-cloud-waf-cost-optimization",
  "google-cloud-storage-basics",
  "bigquery-basics",
] as const;
export const GCP_READ_TOOLS = [
  "get_cloud_context",
  "gcloud_help",
  "gcloud_read",
  "read_skill_reference",
  "query_billing_costs",
] as const;
export const GCP_WRITE_TOOLS = ["gcloud_change"] as const;
const identitySchema = z.strictObject({
  projectId: z.string().regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/),
  account: z.string().email(),
  ownerId: z.string().min(1),
  billingTable: z.string().optional(),
});
type Identity = z.infer<typeof identitySchema>;
export type Cli = (args: string[]) => Promise<string>;
const readCommands = [
  "projects describe",
  "projects get-iam-policy",
  "asset search-all-resources",
  "run services list",
  "run services describe",
  "run services get-iam-policy",
  "run operations describe",
  "compute instances list",
  "compute instances describe",
  "compute disks list",
  "compute networks list",
  "compute regions list",
  "compute zones list",
  "compute operations describe",
  "storage buckets list",
  "storage buckets describe",
  "services list",
  "iam service-accounts list",
  "iam service-accounts describe",
  "billing projects describe",
  "billing accounts list",
];
const changeCommands = [
  "compute instances create",
  "compute disks create",
  "compute networks create",
  "compute firewall-rules create",
  "storage buckets create",
  "run deploy",
  "run services update",
  "run services update-traffic",
  "projects add-iam-policy-binding",
  "projects remove-iam-policy-binding",
  "iam service-accounts create",
];
const flags = new Set([
  "zone",
  "region",
  "location",
  "limit",
  "filter",
  "sort-by",
  "query",
  "asset-types",
  "scope",
  "image",
  "image-family",
  "image-project",
  "machine-type",
  "disk-size",
  "disk-type",
  "boot-disk-size",
  "boot-disk-type",
  "network",
  "subnet",
  "subnet-mode",
  "no-address",
  "tags",
  "description",
  "labels",
  "memory",
  "cpu",
  "min",
  "max",
  "min-instances",
  "max-instances",
  "concurrency",
  "timeout",
  "port",
  "ingress",
  "service-account",
  "member",
  "role",
  "condition",
  "async",
  "storage-class",
  "uniform-bucket-level-access",
  "public-access-prevention",
  "rules",
  "source-ranges",
  "target-tags",
  "direction",
  "priority",
  "to-revisions",
  "to-latest",
  "no-allow-unauthenticated",
]);
const commandInput = z.strictObject({
  command: z
    .array(z.string().regex(/^[a-z][a-z0-9-]*$/))
    .min(2)
    .max(5),
  arguments: z.array(z.string().min(1).max(1500)).max(30).default([]),
});
flags.add("dry-run");
flags.add("validate-only");
const referenceInput = z.strictObject({
  skill: z.enum(GCP_SKILLS),
  path: z.string().min(1).max(200),
});
const costInput = z.strictObject({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});
export const listNeedsCredential = false;
export async function listTools(): Promise<McpTool[]> {
  return [
    {
      name: "get_cloud_context",
      description:
        "Comprueba proyecto, identidad autorizada y disponibilidad de exportación de facturación de Google Cloud. Solo lectura; empieza aquí.",
      inputSchema: z.toJSONSchema(z.strictObject({})),
    },
    {
      name: "gcloud_help",
      description:
        "Consulta ayuda local del comando hoja antes de proponer flags o ejecutar. Incluye ejemplos, validación y soporte de dry-run. No cambia recursos.",
      inputSchema: z.toJSONSchema(
        z.strictObject({ command: commandInput.shape.command }),
      ),
    },
    {
      name: "gcloud_read",
      description: `Consultas GCP con identidad y proyecto fijados por la conexión. command contiene solo el comando hoja, arguments sus valores y flags --nombre=valor. Comandos: ${readCommands.join("; ")}. No devuelve credenciales ni secretos. Consulta primero gcloud_help.`,
      inputSchema: z.toJSONSchema(commandInput),
    },
    {
      name: "gcloud_change",
      description: `Cambios GCP sujetos a autorización, política y auditoría de OpenDuet. Consulta ayuda y vista previa soportada primero. Comandos permitidos: ${changeCommands.join("; ")}. Cloud Run requiere --image de una imagen ya construida; --source y archivos locales no se admiten. No modifica cuotas, facturación ni APIs; no elimina recursos ni crea claves. Verifica el resultado con gcloud_read.`,
      inputSchema: z.toJSONSchema(commandInput),
    },
    {
      name: "read_skill_reference",
      description:
        "Lee SKILL.md y referencias/scripts de texto de las ocho skills oficiales GCP instaladas. Las rutas son relativas a la carpeta de la skill; leer no ejecuta scripts.",
      inputSchema: z.toJSONSchema(referenceInput),
    },
    {
      name: "query_billing_costs",
      description:
        "Consulta costos reales por servicio y moneda de la exportación BigQuery configurada. from inclusivo/to exclusivo, UTC, máximo 93 días. Incluye créditos. Primero dry-run, máximo 100 MB facturables; exportación ausente o permiso denegado nunca equivale a gasto cero.",
      inputSchema: z.toJSONSchema(costInput),
    },
  ];
}

/** Execute the SDK's Python entrypoint on Windows, avoiding cmd.exe and shell interpolation. */
export const runGcloud: Cli = (args) =>
  new Promise((resolvePromise, reject) => {
    const sdk =
      process.env.OPENDUET_GCLOUD_SDK_ROOT ||
      join(
        process.env.LOCALAPPDATA || "",
        "Google",
        "Cloud SDK",
        "google-cloud-sdk",
      );
    const windows = process.platform === "win32";
    execFile(
      windows ? join(sdk, "platform", "bundledpython", "python.exe") : "gcloud",
      [...(windows ? [join(sdk, "lib", "gcloud.py")] : []), ...args],
      {
        windowsHide: true,
        timeout: 120000,
        maxBuffer: 2 * 1024 * 1024,
        env: {
          ...process.env,
          CLOUDSDK_CORE_DISABLE_PROMPTS: "1",
          CLOUDSDK_PAGER: "",
          PAGER: "cat",
        },
      },
      (error, stdout, stderr) => {
        if (error) {
          const reason = /PERMISSION_DENIED|403|not have permission/i.test(
            stderr,
          )
            ? "permission_denied"
            : /login|invalid_grant|UNAUTHENTICATED|401/i.test(stderr)
              ? "authentication_required"
              : /SERVICE_DISABLED|has not been used|not enabled/i.test(stderr)
                ? "api_not_enabled"
                : /429|RESOURCE_EXHAUSTED/i.test(stderr)
                  ? "quota_busy"
                  : "command_failed";
          reject(
            new Error(
              `Google Cloud ${reason}; no automatic retry or API enablement was performed.`,
            ),
          );
        } else resolvePromise(stdout);
      },
    );
  });

export function scopedCommand(
  identity: Identity,
  command: string[],
  args: string[],
  change: boolean,
) {
  const key = command.join(" ");
  if (!(change ? changeCommands : readCommands).includes(key))
    throw new Error("Command is not allowed in this tool.");
  for (const arg of args) {
    if (arg.startsWith("--project=")) {
      if (arg !== `--project=${identity.projectId}`)
        throw new Error("Project override is not allowed.");
      continue;
    }
    if (arg === "--quiet") continue;
    if (arg.startsWith("--format=")) {
      if (!/^--format=json(?:\([A-Za-z0-9_., ]+\))?$/.test(arg))
        throw new Error("Only JSON output projections are allowed.");
      continue;
    }
    if (
      /[\r\n\0;&|<>`]/.test(arg) ||
      arg.includes("$(") ||
      arg.startsWith("@") ||
      (arg.startsWith("-") && !arg.startsWith("--"))
    )
      throw new Error("Shell syntax and local files are not allowed.");
    if (
      arg.startsWith("--") &&
      (!flags.has(arg.slice(2).split("=")[0] ?? "") ||
        arg === "--condition" ||
        (!arg.includes("=") &&
          ![
            "--async",
            "--no-address",
            "--uniform-bucket-level-access",
            "--public-access-prevention",
            "--no-allow-unauthenticated",
            "--to-latest",
            "--dry-run",
            "--validate-only",
          ].includes(arg)))
    )
      throw new Error("Flag is not allowed or requires --name=value.");
  }
  if (key.startsWith("projects ") || key === "billing projects describe") {
    if (args[0] !== identity.projectId)
      throw new Error(
        "Project positional argument must match the configured project.",
      );
  }
  if (key === "run deploy" && !args.some((a) => a.startsWith("--image=")))
    throw new Error("Cloud Run deployments require a prebuilt image.");
  if (
    key.startsWith("run ") &&
    !key.includes("operations") &&
    !args.some((a) => a.startsWith("--region="))
  )
    throw new Error("Cloud Run requires an explicit region.");
  if (
    key === "compute instances create" &&
    !args.some((a) => a.startsWith("--zone="))
  )
    throw new Error("VM creation requires an explicit zone.");
  if (
    key === "storage buckets create" &&
    !args.some((a) => a.startsWith("--location="))
  )
    throw new Error("Bucket creation requires an explicit location.");
  if (
    args.some(
      (a) =>
        a.startsWith("--scope=") &&
        a !== `--scope=projects/${identity.projectId}`,
    )
  )
    throw new Error("Resource scope must match the configured project.");
  return [
    ...command,
    ...args.filter(
      (arg) => !arg.startsWith("--format=") && !arg.startsWith("--project="),
    ),
    `--project=${identity.projectId}`,
    `--account=${identity.account}`,
    "--quiet",
    args.find((arg) => arg.startsWith("--format=")) ?? "--format=json",
    ...(key.endsWith(" list") && !args.some((a) => a.startsWith("--limit="))
      ? ["--limit=20"]
      : []),
  ];
}

export async function skillReference(
  skill: (typeof GCP_SKILLS)[number],
  path: string,
  base = join(homedir(), ".codex", "skills"),
) {
  if (
    !GCP_SKILLS.includes(skill) ||
    path.includes("\\") ||
    path.split("/").some((p) => p === ".." || p === ".") ||
    !/\.(md|py|json|yaml|yml|txt|sh)$/i.test(path)
  )
    throw new Error("Invalid skill reference.");
  const root = await realpath(join(base, skill));
  const target = await realpath(resolve(root, path));
  if (!target.startsWith(root + sep))
    throw new Error("Reference escapes the installed skill.");
  const text = await readFile(target, "utf8");
  return {
    skill,
    path,
    text: text.slice(0, 24000),
    truncated: text.length > 24000,
  };
}

/** Fixed aggregate SQL only; no model-supplied SQL, credential output or unrestricted REST URL. */
export async function billingCosts(
  identity: Identity,
  from: string,
  to: string,
  cli: Cli,
  request: typeof fetch,
) {
  if (!identity.billingTable)
    return {
      available: false,
      reason: "billing_export_not_configured",
      projectId: identity.projectId,
      consoleUrl: `https://console.cloud.google.com/billing?project=${identity.projectId}`,
      note: "No se consultaron importes. Configura una exportación de Cloud Billing a BigQuery; no equivale a gasto cero.",
    };
  if (
    !new RegExp(
      `^${identity.projectId}\\.[A-Za-z0-9_]+\\.gcp_billing_export_(v1|resource_v1)_[A-Za-z0-9_]+$`,
    ).test(identity.billingTable)
  )
    throw new Error(
      "Billing table must be a standard export in the configured project.",
    );
  const days = (Date.parse(to) - Date.parse(from)) / 86400000;
  for (const date of [from, to])
    if (
      !Number.isFinite(Date.parse(date)) ||
      new Date(date).toISOString().slice(0, 10) !== date
    )
      throw new Error("Invalid billing date.");
  if (!(days > 0 && days <= 93))
    throw new Error("Billing period must be 1 to 93 days.");
  const token = (
    await cli([
      "auth",
      "print-access-token",
      `--account=${identity.account}`,
      "--quiet",
    ])
  ).trim();
  const query = `SELECT service.description AS service, currency, SUM(cost) + SUM(IFNULL((SELECT SUM(c.amount) FROM UNNEST(credits) c), 0)) AS net_cost FROM \`${identity.billingTable}\` WHERE usage_start_time >= @from AND usage_start_time < @to AND project.id = @project GROUP BY 1,2 ORDER BY net_cost DESC LIMIT 100`;
  const config = {
    query,
    useLegacySql: false,
    maximumBytesBilled: "104857600",
    parameterMode: "NAMED",
    queryParameters: [
      {
        name: "from",
        parameterType: { type: "TIMESTAMP" },
        parameterValue: { value: from },
      },
      {
        name: "to",
        parameterType: { type: "TIMESTAMP" },
        parameterValue: { value: to },
      },
      {
        name: "project",
        parameterType: { type: "STRING" },
        parameterValue: { value: identity.projectId },
      },
    ],
  };
  const invoke = async (path: string, body: object) => {
    const response = await request(
      `https://bigquery.googleapis.com/bigquery/v2/projects/${identity.projectId}/${path}`,
      {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(30000),
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(body),
      },
    );
    if (!response.ok)
      throw new Error(
        `Google Cloud billing query failed (${response.status}); no amount inferred.`,
      );
    return await response.json();
  };
  const preview = await invoke("jobs", {
    configuration: { dryRun: true, query: config },
  });
  if (
    Number(preview.statistics?.query?.totalBytesProcessed ?? Infinity) >
    104857600
  )
    throw new Error(
      "Billing query exceeds the existing 100 MB execution cap; no query was run.",
    );
  const result = await invoke("queries", {
    ...config,
    timeoutMs: 10000,
    maxResults: 100,
  });
  if (result.errors?.length)
    throw new Error(
      "Billing export query returned errors; no amount inferred.",
    );
  if (!result.jobComplete)
    return {
      available: false,
      reason: "query_pending",
      jobReference: result.jobReference,
      from,
      to,
      note: "La consulta sigue pendiente; no se repitió.",
    };
  return {
    available: true,
    projectId: identity.projectId,
    from,
    to,
    timezone: "UTC",
    basis: "usage_start_time, net cost including credits",
    billingDelay:
      "Datos sujetos a retraso de exportación y ajustes; no constituyen la factura final.",
    result,
  };
}

export async function callTool(
  connection: { token?: string; actorId?: string },
  name: string,
  raw: Record<string, unknown>,
  deps: { cli?: Cli; request?: typeof fetch } = {},
): Promise<McpCallResult> {
  try {
    const identity = identitySchema.parse(JSON.parse(connection.token || "{}"));
    if (connection.actorId !== identity.ownerId)
      throw new Error("Google Cloud access is assigned to another owner.");
    const cli = deps.cli ?? runGcloud;
    let result: unknown;
    if (name === "read_skill_reference") {
      const a = referenceInput.parse(raw);
      result = await skillReference(a.skill, a.path);
    } else if (name === "gcloud_help") {
      const a = z
        .strictObject({ command: commandInput.shape.command })
        .parse(raw);
      if (![...readCommands, ...changeCommands].includes(a.command.join(" ")))
        throw new Error("Command is not supported by this connection.");
      result = {
        help: (await cli(["help", ...a.command, "--quiet"])).slice(0, 18000),
      };
    } else if (name === "get_cloud_context") {
      z.strictObject({}).parse(raw);
      result = {
        projectId: identity.projectId,
        account: identity.account,
        billingExportConfigured: Boolean(identity.billingTable),
        project: JSON.parse(
          await cli(
            scopedCommand(
              identity,
              ["projects", "describe"],
              [identity.projectId],
              false,
            ),
          ),
        ),
      };
    } else if (name === "query_billing_costs") {
      const a = costInput.parse(raw);
      result = await billingCosts(
        identity,
        a.from,
        a.to,
        cli,
        deps.request ?? fetch,
      );
    } else if (name === "gcloud_read" || name === "gcloud_change") {
      const a = commandInput.parse(raw);
      const command = scopedCommand(
        identity,
        a.command,
        a.arguments,
        name === "gcloud_change",
      );
      // Validate the leaf syntax on the installed SDK before any real command.
      const help = await cli(["help", ...a.command, "--quiet"]);
      const previewFlag =
        name === "gcloud_change"
          ? help.includes("--dry-run")
            ? "--dry-run"
            : help.includes("--validate-only")
              ? "--validate-only"
              : undefined
          : undefined;
      if (
        previewFlag &&
        !a.arguments.some((arg) => arg.split("=")[0] === previewFlag)
      )
        await cli([...command, previewFlag]);
      const output = await cli(command);
      result = {
        projectId: identity.projectId,
        command: [
          "gcloud",
          ...command.filter((v) => !v.startsWith("--account=")),
        ],
        observedAt: new Date().toISOString(),
        output: output.trim() ? JSON.parse(output) : null,
      };
    } else throw new Error("Unknown Google Cloud tool.");
    const text = JSON.stringify(result);
    return {
      text: markUntrusted(text.slice(0, 20000), "Google Cloud"),
      isError: false,
      truncated: text.length > 20000,
    };
  } catch (error) {
    return {
      text:
        error instanceof z.ZodError
          ? "Invalid Google Cloud arguments or connection scope."
          : error instanceof Error
            ? error.message
            : "Google Cloud operation failed.",
      isError: true,
      truncated: false,
    };
  }
}
