import type { HeadlessTool } from "@openbot/toolkit/headless-tools";
import { and, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import {
  type CredentialStore,
  decryptSecret,
  encryptSecret,
} from "../credentials";
import type { Database } from "../db/client";
import { credentials } from "../db/schema";
import { refreshGithubTokens } from "./github-oauth";
import { GITHUB_DOTCOM_REALM } from "./providers";
import type { IdentityStore } from "./store";

export const githubPrivateRepositoriesToolName = "github_list_private_repositories";

const savedTokens = z.object({
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1).nullable(),
  expiresAt: z.iso.datetime().nullable(),
  refreshTokenExpiresAt: z.iso.datetime().nullable(),
});

const repositoryPage = z.array(z.object({
  name: z.string().min(1),
  owner: z.object({ login: z.string().min(1) }),
  private: z.boolean(),
}));

const query = z.strictObject({
  limit: z.number().int().min(1).max(20).default(5),
  includeNames: z.boolean().default(false),
});

export class GithubRepositoryError extends Error {
  constructor(message: string, readonly status: 403 | 409 | 429 | 502) {
    super(message);
    this.name = "GithubRepositoryError";
  }
}

type Dependencies = {
  database: Database;
  identity: Pick<IdentityStore, "identitiesFor">;
  credentials: Pick<CredentialStore, "updateSecret">;
  encryptionKey: string;
  app: { clientId: string; clientSecret: string };
  request?: typeof fetch;
};

function reconnect() {
  return new GithubRepositoryError("Vuelve a conectar tu cuenta de GitHub.", 409);
}

export function createGithubRepositories(deps: Dependencies) {
  const request = deps.request ?? fetch;
  const activeLink = async (userId: string) =>
    (await deps.identity.identitiesFor(userId, "github")).find(
      (link) => link.realm === GITHUB_DOTCOM_REALM &&
        link.status === "active" && link.credentialId && link.handle,
    );

  async function accessToken(id: string) {
    const usable = and(
      eq(credentials.id, id),
      eq(credentials.kind, "connector"),
      eq(credentials.provider, "github-user-token"),
      isNull(credentials.revokedAt),
    );
    const secret = { encryptedValue: credentials.encryptedValue };
    const read = async (row: { encryptedValue: string } | undefined) => {
      if (!row) throw reconnect();
      try {
        return savedTokens.parse(JSON.parse(await decryptSecret(deps.encryptionKey, row.encryptedValue)));
      } catch {
        throw reconnect();
      }
    };
    const valid = (tokens: z.infer<typeof savedTokens>) =>
      !tokens.expiresAt || Date.parse(tokens.expiresAt) > Date.now() + 30_000;

    const [current] = await deps.database.select(secret).from(credentials).where(usable);
    const tokens = await read(current);
    if (valid(tokens)) return tokens.accessToken;

    // GitHub rotates refresh tokens. Serialize their use against a concurrent lookup or unlink.
    return deps.database.transaction(async (tx) => {
      const [locked] = await tx.select(secret).from(credentials).where(usable).for("update");
      const latest = await read(locked);
      if (valid(latest)) return latest.accessToken;
      if (!latest.refreshToken ||
          latest.refreshTokenExpiresAt && Date.parse(latest.refreshTokenExpiresAt) <= Date.now())
        throw reconnect();
      const renewed = await refreshGithubTokens({
        ...deps.app,
        refreshToken: latest.refreshToken,
      }, request).catch(() => { throw reconnect(); });
      await deps.credentials.updateSecret(
        id,
        await encryptSecret(deps.encryptionKey, JSON.stringify(renewed)),
        tx,
      );
      return renewed.accessToken;
    });
  }

  return {
    async connected(userId: string) {
      return Boolean(await activeLink(userId));
    },
    async list(userId: string, args: z.input<typeof query> = {}, parentSignal?: AbortSignal) {
      const { limit, includeNames } = query.parse(args);
      const link = await activeLink(userId);
      if (!link?.credentialId || !link.handle) throw reconnect();
      const account = link.handle;
      const token = await accessToken(link.credentialId);
      const url = new URL("https://api.github.com/user/repos");
      url.search = new URLSearchParams({
        visibility: "private", affiliation: "owner", per_page: String(limit), sort: "updated",
      }).toString();
      const timeout = AbortSignal.timeout(12_000);
      const signal = parentSignal ? AbortSignal.any([timeout, parentSignal]) : timeout;
      const response = await request(url, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "X-GitHub-Api-Version": "2022-11-28",
        },
        redirect: "error",
        signal,
      }).catch(() => {
        parentSignal?.throwIfAborted();
        throw new GithubRepositoryError("No se pudo consultar GitHub.", 502);
      });
      if (response.status === 401) throw reconnect();
      if (response.status === 429 ||
          response.status === 403 && (response.headers.get("x-ratelimit-remaining") === "0" || response.headers.has("retry-after")))
        throw new GithubRepositoryError("GitHub limitó temporalmente las consultas.", 429);
      if (response.status === 403)
        throw new GithubRepositoryError("Revisa los permisos de la instalación de GitHub App.", 403);
      if (!response.ok) throw new GithubRepositoryError("GitHub no pudo completar la consulta.", 502);

      const page = repositoryPage.safeParse(await response.json().catch(() => null));
      if (!page.success)
        throw new GithubRepositoryError("GitHub devolvió una respuesta inesperada.", 502);
      const owned = page.data.filter(
        (repo) => repo.private && repo.owner.login.toLowerCase() === account.toLowerCase(),
      );
      return {
        account,
        count: owned.length,
        hasMore: /rel="next"/.test(response.headers.get("link") ?? ""),
        ...(includeNames ? { repositories: owned.map((repo) => repo.name) } : {}),
      };
    },
  };
}

export type GithubRepositories = ReturnType<typeof createGithubRepositories>;

export function githubPrivateRepositoriesTool(
  repositories: GithubRepositories,
  userId: string,
): HeadlessTool {
  return {
    definition: {
      name: githubPrivateRepositoriesToolName,
      description: "Read private repository metadata from the person's linked GitHub App account. Return counts by default. Set includeNames only when the person asks for names. This operation only reads the current page.",
      parameters: query,
    },
    execute: async (args, context) =>
      repositories.list(userId, query.parse(args), context?.signal),
  };
}
