import { expect, test } from "bun:test";
import { roleAllowsTool } from "../src/openduet/multiagent/runners";
import { catalogueEntry, classifyTool } from "../src/plugins/catalogue";
import {
  billingCosts,
  callTool,
  GCP_SKILLS,
  listTools,
  scopedCommand,
  skillReference,
} from "../src/plugins/google-cloud-cli";

const identity = {
  projectId: "test-project",
  account: "user@example.com",
  ownerId: "owner",
};
const connection = { token: JSON.stringify(identity), actorId: "owner" };
test("GCP connector classifies mutations as writes and exposes all skills and tools", async () => {
  const entry = catalogueEntry("google-cloud");
  expect(classifyTool(entry, "gcloud_read", true)).toBe("read");
  expect(classifyTool(entry, "gcloud_change", false)).toBe("write");
  expect(GCP_SKILLS).toHaveLength(8);
  expect(await listTools()).toHaveLength(6);
  expect(
    roleAllowsTool(
      "operator",
      "mcp__google-cloud__gcloud_change",
      false,
      "google-cloud/gcloud_change",
    ),
  ).toBe(true);
  expect(
    roleAllowsTool(
      "geospatial",
      "mcp__google-cloud__gcloud_change",
      false,
      "google-cloud/gcloud_change",
    ),
  ).toBe(false);
});
test("GCP read scope rejects mutations, impersonation, shell syntax and project overrides", () => {
  const args = scopedCommand(
    identity,
    ["compute", "instances", "list"],
    [],
    false,
  );
  expect(args).toContain("--project=test-project");
  expect(args).toContain("--account=user@example.com");
  expect(args).toContain("--limit=20");
  for (const item of [
    "--project=other-project",
    "--account=other@example.com",
    "--flags-file=/tmp/file",
    "--log-http",
    "--impersonate-service-account=x",
    "$(touch file)",
    "foo;whoami",
    "--scope=organizations/123",
  ]) {
    expect(() =>
      scopedCommand(identity, ["compute", "instances", "list"], [item], false),
    ).toThrow();
  }
  expect(() =>
    scopedCommand(identity, ["compute", "instances", "delete"], ["vm"], true),
  ).toThrow();
  expect(() =>
    scopedCommand(
      identity,
      ["projects", "add-iam-policy-binding"],
      ["other-project"],
      true,
    ),
  ).toThrow();
  expect(() =>
    scopedCommand(
      identity,
      ["run", "deploy"],
      ["app", "--source=.", "--region=us-central1"],
      true,
    ),
  ).toThrow();
});
test("owner mismatch never reaches CLI and valid read validates help before execution", async () => {
  const calls: string[][] = [];
  const cli = async (args: string[]) => {
    calls.push(args);
    return args[0] === "help" ? "help" : "[]";
  };
  expect(
    (
      await callTool(
        { ...connection, actorId: "other" },
        "gcloud_read",
        { command: ["compute", "instances", "list"] },
        { cli },
      )
    ).isError,
  ).toBe(true);
  expect(calls).toHaveLength(0);
  expect(
    (
      await callTool(
        connection,
        "gcloud_read",
        { command: ["compute", "instances", "list"] },
        { cli },
      )
    ).isError,
  ).toBe(false);
  expect(calls[0]).toEqual(["help", "compute", "instances", "list", "--quiet"]);
  expect(calls[1]).toContain("--project=test-project");
});

test("common scoped JSON flags are preserved and cost schema remains compatible with function calling", async () => {
  const command = scopedCommand(
    identity,
    ["storage", "buckets", "list"],
    ["--project=test-project", "--quiet", "--format=json(name)"],
    false,
  );
  expect(command.filter((arg) => arg.startsWith("--project="))).toEqual([
    "--project=test-project",
  ]);
  expect(command).toContain("--format=json(name)");
  const tools = await listTools();
  const cost = tools.find((tool) => tool.name === "query_billing_costs");
  expect(JSON.stringify(cost?.inputSchema)).not.toContain('"format":"date"');
  expect(JSON.stringify(cost?.inputSchema)).toContain("pattern");
});
test("supported dry-run occurs before mutation and SDK errors are not retried", async () => {
  const calls: string[][] = [];
  const cli = async (args: string[]) => {
    calls.push(args);
    return args[0] === "help" ? "supported --dry-run flag" : "{}";
  };
  const result = await callTool(
    connection,
    "gcloud_change",
    {
      command: ["run", "deploy"],
      arguments: ["app", "--image=example/image", "--region=us-central1"],
    },
    { cli },
  );
  expect(result.isError).toBe(false);
  expect(calls[1]).toContain("--dry-run");
  expect(calls[2]).not.toContain("--dry-run");
  let failedCalls = 0;
  await callTool(
    connection,
    "gcloud_read",
    { command: ["compute", "instances", "list"] },
    {
      cli: async () => {
        failedCalls++;
        throw new Error("permission_denied");
      },
    },
  );
  expect(failedCalls).toBe(1);
});
test("billing absence is explicit and oversized dry-run never runs a paid query", async () => {
  let requests = 0;
  const request = (async () => {
    requests++;
    return Response.json({
      statistics: { query: { totalBytesProcessed: "999999999" } },
    });
  }) as typeof fetch;
  expect(
    await billingCosts(
      identity,
      "2026-11-01",
      "2026-11-12",
      async () => "token",
      request,
    ),
  ).toMatchObject({
    available: false,
    reason: "billing_export_not_configured",
  });
  expect(requests).toBe(0);
  await expect(
    billingCosts(
      {
        ...identity,
        billingTable: "test-project.billing.gcp_billing_export_v1_123",
      },
      "2026-11-01",
      "2026-11-12",
      async () => "token",
      request,
    ),
  ).rejects.toThrow("execution cap");
  expect(requests).toBe(1);
});
test("billing queries use bound dates, credits, fixed SQL and a byte cap", async () => {
  const bodies: Record<string, unknown>[] = [];
  const request = (async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json(
      bodies.length === 1
        ? { statistics: { query: { totalBytesProcessed: "1000" } } }
        : { jobComplete: true, totalRows: "0", rows: [] },
    );
  }) as typeof fetch;
  const result = await billingCosts(
    {
      ...identity,
      billingTable: "test-project.billing.gcp_billing_export_v1_123",
    },
    "2026-11-01",
    "2026-11-12",
    async () => "token",
    request,
  );
  expect(result.available).toBe(true);
  expect(bodies[1].maximumBytesBilled).toBe("104857600");
  expect(String(bodies[1].query)).toContain("UNNEST(credits)");
  expect(String(bodies[1].query)).toContain("project.id = @project");
  await expect(
    billingCosts(
      {
        ...identity,
        billingTable: "other-project.billing.gcp_billing_export_v1_123",
      },
      "2026-11-01",
      "2026-11-12",
      async () => "token",
      request,
    ),
  ).rejects.toThrow("configured project");
});
test("skill reference traversal is rejected before filesystem access", async () => {
  await expect(skillReference("gcloud", "../secret.md")).rejects.toThrow(
    "Invalid",
  );
  await expect(
    skillReference("gcloud", "references\\secret.md"),
  ).rejects.toThrow("Invalid");
});
