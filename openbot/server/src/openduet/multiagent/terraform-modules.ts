import { z } from "zod";

export const clouds = z.enum(["azure", "gcp", "aws"]);
export type Cloud = z.infer<typeof clouds>;
export const requestSchema = z.strictObject({
  cloud: clouds,
  name: z.string().regex(/^[a-z][a-z0-9-]{2,46}[a-z0-9]$/),
  previewOnly: z.boolean().optional().describe("Local offline rehearsal. Cannot be converted into a live deployment."),
});

export type Destination = { cloud: Cloud; account: string; region: string; previewOnly: boolean; profile?: string };
const registry = {
  azure: ["azurerm", "4.48.0"],
  gcp: ["google", "7.7.0"],
  aws: ["aws", "6.74.0"],
} as const;

export function destination(cloud: Cloud, previewOnly: boolean, env: NodeJS.ProcessEnv): Destination {
  const region = env[`OPENDUET_TF_${cloud.toUpperCase()}_REGION`];
  const account = env[`OPENDUET_TF_${cloud.toUpperCase()}_ACCOUNT`];
  const accountFormat = cloud === "azure" ? z.string().uuid() : cloud === "aws"
    ? z.string().regex(/^\d{12}$/) : z.string().regex(/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/);
  if (!previewOnly && (!accountFormat.safeParse(account).success || !region))
    throw new Error(`Destino de ${cloud} pendiente de configuración. Se puede solicitar un ensayo local explícito.`);
  // These reserved fixture identifiers are used only in plans which the executor cannot apply.
  return { cloud, previewOnly, ...(cloud === "aws" && !previewOnly && env.OPENDUET_TF_AWS_PROFILE ? {profile:env.OPENDUET_TF_AWS_PROFILE} : {}),
    account: previewOnly ? ({ aws: "000000000000", gcp: "openduet-offline", azure: "00000000-0000-4000-8000-000000000000" }[cloud]) : account!,
    region: region || ({ azure: "eastus", gcp: "us-central1", aws: "us-east-1" }[cloud]),
  };
}

// Only server-owned templates can run with cloud credentials. A Terraform configuration,
// including its planning hooks and providers, is executable code.
export function configuration(target: Destination, name: string) {
  const { cloud, account, region } = target;
  const [provider, version] = registry[cloud];
  const terraform = { required_providers: { [provider]: { source: "hashicorp/" + provider, version: "=" + version } } };
  if (cloud === "azure") return { terraform,
    provider: { azurerm: { features: [{}], subscription_id: account, resource_provider_registrations: "none" } },
    resource: { azurerm_resource_group: { deployment: { name, location: region } } },
  };
  if (cloud === "gcp") return { terraform,
    provider: { google: { project: account, region } },
    resource: { google_storage_bucket: { deployment: { name, project: account, location: region,
      uniform_bucket_level_access: true, public_access_prevention: "enforced", force_destroy: false } } },
  };
  return { terraform,
    provider: { aws: { region, allowed_account_ids: [account], ...(target.profile ? { profile: target.profile } : {}) } },
    resource: { aws_sqs_queue: { deployment: { name, sqs_managed_sse_enabled: true } } },
  };
}
