import { z } from "zod";
import { routeShape, trafficRouteCall } from "./route-map";

const label = z.string().trim().min(1).max(500);
const count = z.number().finite().nonnegative();
const instant = z.iso.datetime({ offset: true });
const route = z.object({
  source: z.enum(["Google Maps / Google Routes API", "Azure Maps", "Amazon Location Service"]),
  queriedAt: instant,
  departureTime: instant,
  routes: z.array(z.object({ durationSeconds: count, distanceMeters: count, staticDurationSeconds: count.optional(), shape: routeShape.optional() })).min(1).max(3),
  providerAttempts: z.array(z.object({ provider: label, status: label })).max(3).optional(),
});
const routeArgs = z.object({ origin: label, destination: label, alternatives: z.boolean().optional() });
const plan = z.object({
  planId: z.string().regex(/^[a-f0-9]{64}$/),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  cloud: z.enum(["azure", "gcp", "aws"]),
  name: label,
  account: label,
  region: label.optional(),
  previewOnly: z.boolean(),
  applied: z.literal(false),
  expiresAt: instant,
  changes: z.array(z.object({ address: label, actions: z.array(z.enum(["create", "update", "delete", "no-op", "read"])).min(1).max(2) })).max(100),
  costEstimate: z.object({ amount: count, currency: z.string().regex(/^[A-Z]{3}$/) }).optional(),
});
const costs = z.object({
  source: z.literal("Azure Cost Management"),
  complete: z.literal(true),
  type: z.literal("ActualCost"),
  account: z.object({ id: label, name: label }).optional(),
  period: z.object({ from: label, to: label }),
  groups: z.array(z.object({ group: z.string().max(500), amount: z.number().finite(), currency: label })),
  totalsByCurrency: z.record(z.string(), z.number().finite()),
});
const inventory = z.object({
  source: z.literal("Azure Resource Graph"),
  inventoryComplete: z.literal(true),
  namesComplete: z.boolean(),
  totalRecords: count,
  listedResources: z.array(z.object({ name: label, type: label, resourceGroup: z.string().max(500), location: z.string().max(500) })).max(100),
});
export const productivityInputNeeded = z.object({
  missingScheduleFields: z.array(z.enum(["date", "time", "timezone"])).min(1).max(3),
});
export type ScheduleField = z.infer<typeof productivityInputNeeded>["missingScheduleFields"][number];
export const scoutResult = z.object({
  opportunities: z.array(z.object({
    title: label,
    buyer: label,
    url: z.url({ protocol: /^https?$/ }),
    deadline: z.union([z.iso.date(), instant]).nullable(),
  })).max(20),
});
export type ScoutOpportunity = z.infer<typeof scoutResult>["opportunities"][number];

export type WorkflowWidget =
  | { kind: "route"; data: z.infer<typeof route>; input?: z.infer<typeof routeArgs> }
  | { kind: "plan"; data: z.infer<typeof plan> }
  | { kind: "costs"; data: z.infer<typeof costs> }
  | { kind: "inventory"; data: z.infer<typeof inventory> };

function unwrap(value: unknown): unknown {
  for (let i = 0; i < 4 && typeof value === "string"; i++) {
    const content = /<untrusted_data source="[^"\r\n]*">\r?\n([\s\S]*?)\r?\n<\/untrusted_data>\s*$/.exec(value)?.[1];
    try {
      value = JSON.parse(content ?? value);
    } catch {
      return undefined;
    }
  }
  return value;
}

export function readScheduleFields(result: string) {
  const parsed = productivityInputNeeded.safeParse(unwrap(result));
  return parsed.success ? [...new Set(parsed.data.missingScheduleFields)] : undefined;
}

export function readWorkflowWidget(name: string, result: unknown, args?: unknown): WorkflowWidget | undefined {
  switch (name) {
    case trafficRouteCall: {
      const { data } = route.safeParse(unwrap(result));
      const { data: input } = routeArgs.safeParse(unwrap(args));
      return data && { kind: "route", data, input };
    }
    case "terraform_plan": {
      const { data } = plan.safeParse(unwrap(result));
      return data && { kind: "plan", data };
    }
    case "azure_query_costs": {
      const { data } = costs.safeParse(unwrap(result));
      return data && { kind: "costs", data };
    }
    case "azure_query_resources": {
      const { data } = inventory.safeParse(unwrap(result));
      return data && { kind: "inventory", data };
    }
  }
}
