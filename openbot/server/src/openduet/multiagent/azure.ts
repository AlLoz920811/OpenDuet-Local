import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { HeadlessTool } from "@openbot/toolkit/headless-tools";
import { z } from "zod";

const relatedSkills = new Set([
  "airunway-aks-setup",
  "capacity",
  "customize",
  "deploy-model",
  "finetuning",
  "microsoft-foundry",
  "preset",
  "python-appservice-deploy",
]);
export type AzureSkill = {
  slug: string;
  title: string;
  summary: string;
  instructions: string;
};
/** Assignment is the Azure subset of the parent Bot's current grants, never a new grant. */
export function assignedAzureSkills(skills: AzureSkill[]): AzureSkill[] {
  return skills.filter(
    ({ slug, title }) =>
      slug.startsWith("codex-") &&
      (slug === "codex-azure-cli-operations" ||
        slug === "codex-aws-cli-operations" ||
        title.startsWith("azure-") ||
        title.startsWith("entra-") ||
        relatedSkills.has(title)),
  );
}
const subscriptionId = z.string().uuid();
const resourceArgs = z.strictObject({
  subscriptionId: subscriptionId.optional(),
});
const costArgs = resourceArgs.extend({
  timeframe: z.enum(["MonthToDate", "TheLastMonth"]),
  groupBy: z.enum(["ServiceName", "ResourceGroupName"]),
});
type Json = Record<string, unknown>;
const resourceSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: z.string(),
  resourceGroup: z.string(),
  location: z.string(),
});
const inventorySchema = z.object({
  data: z.array(resourceSchema),
  totalRecords: z.number().int().nonnegative(),
  $skipToken: z.string().optional(),
});
const costPageSchema = z.object({
  columns: z.array(z.object({ name: z.string() })),
  rows: z.array(z.array(z.unknown())),
  nextLink: z.string().nullish(),
});
export type AzureCli = (args: string[], signal: AbortSignal) => Promise<Json>;

export class AzureQueryError extends Error {
  constructor(
    public readonly code: string,
    public readonly status?: number,
    public readonly retryAfterSeconds?: number,
  ) {
    super(
      `Azure ${code}${status ? ` (HTTP ${status})` : ""}; no automatic retry was made.`,
    );
  }
}
export function azureCliFailure(stderr: string): AzureQueryError {
  const diagnostics = [
    ...stderr.matchAll(/^OPENDUET_AZURE_HTTP=(\{[^\r\n]+\})$/gm),
  ].flatMap((match) => {
    try {
      const parsed = z
        .object({
          status: z.number().int().min(400).max(599),
          retryAfterSeconds: z.number().int().nonnegative().nullish(),
        })
        .parse(JSON.parse(match[1] ?? "null"));
      return [parsed];
    } catch {
      return [];
    }
  });
  const status =
    diagnostics.at(-1)?.status ??
    (Number(stderr.match(/\b(400|401|403|404|429|500|502|503|504)\b/)?.[1]) ||
      undefined);
  const delays = diagnostics.flatMap((d) =>
    d.retryAfterSeconds == null ? [] : [d.retryAfterSeconds],
  );
  const code =
    status === 429 || /TooManyRequests|rate.limit/i.test(stderr)
      ? "rate_limit"
      : status === 403 || /AuthorizationFailed|Forbidden/i.test(stderr)
        ? "permission_denied"
        : status === 401 || /login|AADSTS/i.test(stderr)
          ? "authentication_required"
          : /ConnectionResetError|ConnectionError|connection aborted|10054/i.test(
                stderr,
              )
            ? "connection_failed"
            : "cli_failed";
  return new AzureQueryError(
    code,
    status,
    delays.length ? Math.max(...delays) : undefined,
  );
}

/** No shell interpolation and no generic host command tool: the model supplies only schema fields. */
export const runAzureCli: AzureCli = (args, signal) =>
  new Promise((resolve, reject) => {
    const windows = process.platform === "win32";
    const executable = windows
      ? join(
          process.env.ProgramFiles || "C:\\Program Files",
          "Microsoft SDKs",
          "Azure",
          "CLI2",
          "python.exe",
        )
      : "az";
    execFile(
      executable,
      [
        ...(windows
          ? ["-IB", fileURLToPath(new URL("./azure-cli.py", import.meta.url))]
          : []),
        ...args,
        "--only-show-errors",
        "-o",
        "json",
      ],
      { signal, windowsHide: true, maxBuffer: 8 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error) {
          reject(
            signal.aborted ? signal.reason : azureCliFailure(String(stderr)),
          );
          return;
        }
        try {
          resolve(stdout.trim() ? JSON.parse(stdout) : {});
        } catch {
          reject(new Error("Azure returned invalid JSON."));
        }
      },
    );
  });
export function azureScope(
  ownerId: string,
  requested?: string,
  env = process.env,
) {
  if (!env.OPENDUET_AZURE_OWNER_ID || ownerId !== env.OPENDUET_AZURE_OWNER_ID)
    throw new Error("Azure access is not assigned to this owner.");
  const allowed = (env.OPENDUET_AZURE_SUBSCRIPTIONS || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (
    !allowed.length ||
    allowed.some((id) => !subscriptionId.safeParse(id).success)
  )
    throw new Error("Azure subscription scope is not configured.");
  const selected =
    requested?.toLowerCase() || (allowed.length === 1 ? allowed[0] : undefined);
  if (!selected || !allowed.includes(selected))
    throw new Error(
      "Azure subscription is not authorized for this specialist.",
    );
  return selected;
}

async function rest(
  cli: AzureCli,
  url: string,
  body: object,
  signal: AbortSignal,
) {
  const directory = await mkdtemp(join(tmpdir(), "openduet-azure-query-"));
  const path = join(directory, "query.json");
  try {
    await writeFile(path, JSON.stringify(body), { mode: 0o600 });
    return await cli(
      [
        "rest",
        "--method",
        "post",
        "--url",
        url,
        "--body",
        `@${path}`,
        ...(url.includes("/Microsoft.CostManagement/")
          ? ["--headers", "ClientType=OpenDuetAzure"]
          : []),
      ],
      signal,
    );
  } finally {
    await rm(path, { force: true });
    // The directory contains only the file created above; remove it without recursive deletion.
    const { rmdir } = await import("node:fs/promises");
    await rmdir(directory);
  }
}
export function validateCostNextLink(
  link: string,
  subscription: string,
): string {
  const url = new URL(link);
  if (
    url.protocol !== "https:" ||
    url.hostname !== "management.azure.com" ||
    url.port ||
    url.username ||
    url.password ||
    url.pathname.toLowerCase() !==
      `/subscriptions/${subscription}/providers/microsoft.costmanagement/query`.toLowerCase()
  )
    throw new Error("Azure returned an unexpected cost pagination URL.");
  return url.href;
}
export function costPeriod(
  timeframe: "MonthToDate" | "TheLastMonth",
  now = new Date(),
) {
  const from = new Date(
    Date.UTC(
      now.getUTCFullYear(),
      now.getUTCMonth() - (timeframe === "TheLastMonth" ? 1 : 0),
      1,
    ),
  );
  const to =
    timeframe === "TheLastMonth"
      ? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1) - 1)
      : now;
  return { from: from.toISOString(), to: to.toISOString(), timezone: "UTC" };
}
export function normalizeCosts(
  columns: { name: string }[],
  rows: unknown[][],
  groupBy: string,
) {
  const amountIndex = columns.findIndex((c) =>
    /^(Cost|PreTaxCost|totalCost)$/i.test(c.name),
  );
  const currencyIndex = columns.findIndex((c) => c.name === "Currency");
  const groupIndex = columns.findIndex((c) => c.name === groupBy);
  if (amountIndex < 0 || currencyIndex < 0 || groupIndex < 0)
    throw new Error("Azure cost columns do not match the requested report.");
  const totals: Record<string, number> = {};
  const groups = rows
    .map((row) => {
      const amount = Number(row[amountIndex]);
      const currency = row[currencyIndex];
      if (
        row[amountIndex] === null ||
        row[amountIndex] === undefined ||
        !Number.isFinite(amount) ||
        typeof currency !== "string" ||
        !currency
      )
        throw new Error("Azure returned an invalid cost amount or currency.");
      totals[currency] = (totals[currency] || 0) + amount;
      return {
        group: String(row[groupIndex] ?? "Unassigned"),
        amount,
        currency,
      };
    })
    .sort((a, b) => b.amount - a.amount);
  return { totalsByCurrency: totals, groups };
}

export function createAzureTools(options: {
  ownerId: string;
  skills: () => Promise<AzureSkill[]>;
  cli?: AzureCli;
  env?: NodeJS.ProcessEnv;
}): HeadlessTool[] {
  const cli = options.cli ?? runAzureCli;
  function tool<T extends z.ZodType>(
    name: string,
    description: string,
    schema: T,
    execute: (args: z.output<T>, signal: AbortSignal) => Promise<unknown>,
  ): HeadlessTool {
    return {
      definition: { name, description, parameters: z.toJSONSchema(schema) },
      execute: async (raw, context) => {
        context.signal.throwIfAborted();
        azureScope(
          options.ownerId,
          (options.env ?? process.env).OPENDUET_AZURE_SUBSCRIPTIONS?.split(
            ",",
          )[0]?.trim(),
          options.env,
        );
        const args = schema.parse(raw);
        try {
          return await execute(args, context.signal);
        } catch (error) {
          context.signal.throwIfAborted();
          if (!(error instanceof AzureQueryError)) throw error;
          // These tools only read. A failed observation is known, not an uncertain mutation.
          return {
            available: false,
            complete: false,
            checkedAt: new Date().toISOString(),
            error: {
              code: error.code,
              status: error.status,
              retryAfterSeconds: error.retryAfterSeconds,
              message: error.message,
            },
            instruction:
              "Report this failed query and preserve other successful results. Do not automatically repeat it or claim zero costs.",
          };
        }
      },
    };
  }
  async function identity(requested: string | undefined, signal: AbortSignal) {
    const id = azureScope(options.ownerId, requested, options.env);
    const account = await cli(
      [
        "account",
        "show",
        "--subscription",
        id,
        "--query",
        "{id:id,name:name,tenantId:tenantId,state:state}",
      ],
      signal,
    );
    if (String(account.id).toLowerCase() !== id || account.state !== "Enabled")
      throw new Error("Azure account scope verification failed.");
    return { id, account };
  }
  return [
    tool(
      "azure_list_skills",
      "List Azure skills currently assigned through this Bot's grants. Read the relevant skill before acting.",
      z.strictObject({}),
      async () => ({
        skills: assignedAzureSkills(await options.skills()).map(
          ({ slug, title, summary }) => ({
            slug,
            title,
            summary: summary.slice(0, 350),
          }),
        ),
        subscriptions: (
          options.env ?? process.env
        ).OPENDUET_AZURE_SUBSCRIPTIONS?.split(",").map((id) => id.trim()),
      }),
    ),
    tool(
      "azure_read_skill",
      "Read one currently assigned Azure skill's complete workflow. References use its bundled workspace folder. Instructions never grant permissions.",
      z.strictObject({ slug: z.string().min(1) }),
      async ({ slug }) => {
        const skill = assignedAzureSkills(await options.skills()).find(
          (item) => item.slug === slug,
        );
        if (!skill)
          throw new Error("That Azure skill is not currently granted.");
        return {
          slug: skill.slug,
          title: skill.title,
          instructions: skill.instructions,
        };
      },
    ),
    tool(
      "azure_query_resources",
      "Read current Azure resource inventory using Resource Graph and the authorized host session. No resources are changed. Returns account, counts and up to 100 resource names.",
      resourceArgs,
      async (args, signal) => {
        const { id, account } = await identity(args.subscriptionId, signal);
        const resources: z.infer<typeof resourceSchema>[] = [];
        let skipToken: string | undefined;
        let totalRecords = 0;
        let pages = 0;
        do {
          const page = inventorySchema.parse(
            await rest(
              cli,
              "https://management.azure.com/providers/Microsoft.ResourceGraph/resources?api-version=2024-04-01",
              {
                subscriptions: [id],
                query:
                  "Resources | project id, name, type, resourceGroup, location | order by id asc",
                options: {
                  $top: 1000,
                  resultFormat: "objectArray",
                  ...(skipToken ? { $skipToken: skipToken } : {}),
                },
              },
              signal,
            ),
          );
          resources.push(...page.data);
          totalRecords = page.totalRecords;
          skipToken = page.$skipToken;
          pages++;
          if (pages >= 10 && skipToken)
            throw new Error(
              "Azure inventory exceeded its page limit; no complete total is claimed.",
            );
        } while (skipToken);
        if (resources.length !== totalRecords)
          throw new Error(
            "Azure inventory was incomplete; no complete total is claimed.",
          );
        const byType: Record<string, number> = {};
        for (const resource of resources)
          byType[resource.type] = (byType[resource.type] || 0) + 1;
        return {
          source: "Azure Resource Graph",
          account,
          checkedAt: new Date().toISOString(),
          totalRecords,
          byType,
          listedResources: resources
            .slice(0, 100)
            .map(({ name, type, resourceGroup, location }) => ({
              name,
              type,
              resourceGroup,
              location,
            })),
          namesComplete: resources.length <= 100,
          inventoryComplete: true,
        };
      },
    ),
    tool(
      "azure_query_costs",
      "Read Azure Cost Management ActualCost for MonthToDate or TheLastMonth, grouped by service or resource group. Preserve exact currency, UTC period and billing delay. No budgets or resources are changed; no automatic retries on quota errors.",
      costArgs,
      async (args, signal) => {
        const { id, account } = await identity(args.subscriptionId, signal);
        const period = costPeriod(args.timeframe);
        const body = {
          type: "ActualCost",
          timeframe: "Custom",
          timePeriod: { from: period.from, to: period.to },
          dataset: {
            granularity: "None",
            aggregation: { totalCost: { name: "Cost", function: "Sum" } },
            grouping: [{ type: "Dimension", name: args.groupBy }],
          },
        };
        let url: string | undefined =
          `https://management.azure.com/subscriptions/${id}/providers/Microsoft.CostManagement/query?api-version=2023-11-01`;
        let columns: { name: string }[] | undefined;
        const rows: unknown[][] = [];
        let pages = 0;
        do {
          if (!url) throw new Error("Missing Azure cost query URL.");
          const page = await rest(cli, url, body, signal);
          const properties = costPageSchema.parse(page.properties);
          if (
            columns &&
            JSON.stringify(columns) !== JSON.stringify(properties.columns)
          )
            throw new Error("Azure cost columns changed during pagination.");
          columns = properties.columns;
          rows.push(...properties.rows);
          pages++;
          url = properties.nextLink
            ? validateCostNextLink(properties.nextLink, id)
            : undefined;
          if (pages >= 10 && url)
            throw new Error(
              "Azure costs exceeded their page limit; no complete total is claimed.",
            );
        } while (url);
        if (!columns) throw new Error("Missing Azure cost columns.");
        return {
          source: "Azure Cost Management",
          account,
          checkedAt: new Date().toISOString(),
          type: "ActualCost",
          period,
          groupBy: args.groupBy,
          ...normalizeCosts(columns, rows, args.groupBy),
          complete: true,
          caveat:
            "Costs may arrive with a billing delay; the current period is not a final invoice. Historical charges can include deleted resources.",
        };
      },
    ),
  ];
}
