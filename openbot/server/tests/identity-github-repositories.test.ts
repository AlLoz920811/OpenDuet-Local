import { expect, test } from "bun:test";
import { encryptSecret } from "../src/credentials";
import type { Database } from "../src/db/client";
import { createGithubRepositories, githubPrivateRepositoriesTool } from "../src/identity/github-repositories";
import type { IdentityLink } from "../src/identity/types";

const encryptionKey = Buffer.alloc(32, 5).toString("base64");
const account: IdentityLink = {
  id: "link-1", provider: "github", realm: "github.com", subject: "42",
  userId: "owner", handle: "developer", verifiedBy: "oauth", status: "active",
  credentialId: "00000000-0000-0000-0000-000000000001",
  createdAt: new Date(), updatedAt: new Date(),
};

async function fixture(request: typeof fetch) {
  const encryptedValue = await encryptSecret(encryptionKey, JSON.stringify({
    accessToken: "fixture-token", refreshToken: null,
    expiresAt: null, refreshTokenExpiresAt: null,
  }));
  const database = {
    select: () => ({ from: () => ({ where: async () => [{ encryptedValue }] }) }),
  } as unknown as Database;
  return createGithubRepositories({
    database, request, encryptionKey,
    app: { clientId: "test-app", clientSecret: "fixture-secret" },
    credentials: { updateSecret: async () => { throw new Error("Unexpected token update"); } },
    identity: {
      identitiesFor: async (userId, provider) =>
        userId === account.userId && provider === "github" ? [account] : [],
    },
  });
}

test("GitHub access check reads owned private metadata and returns no repository names by default", async () => {
  let requests = 0;
  const repositories = await fixture((async (input, options) => {
    requests++;
    const url = new URL(String(input));
    expect(url.origin + url.pathname).toBe("https://api.github.com/user/repos");
    expect(url.searchParams.get("visibility")).toBe("private");
    expect(url.searchParams.get("affiliation")).toBe("owner");
    expect(options?.method).toBe("GET");
    expect(options?.redirect).toBe("error");
    return Response.json([
      { name: "private-a", private: true, owner: { login: "Developer" } },
      { name: "private-b", private: true, owner: { login: "another" } },
      { name: "public-c", private: false, owner: { login: "developer" } },
    ]);
  }) as typeof fetch);
  const context = { toolCallId: "call", signal: new AbortController().signal };
  const tool = githubPrivateRepositoriesTool(repositories, "owner");
  expect(await tool.execute({}, context)).toEqual({
    account: "developer", count: 1, hasMore: false,
  });
  expect(await tool.execute({ includeNames: true }, context)).toEqual({
    account: "developer", count: 1, hasMore: false, repositories: ["private-a"],
  });
  expect(requests).toBe(2);
});

test("a different OpenDuet user cannot use the linked account", async () => {
  const repositories = await fixture((async () => {
    throw new Error("Must not call GitHub");
  }) as typeof fetch);
  expect(await repositories.connected("other")).toBe(false);
  await expect(repositories.list("other")).rejects.toMatchObject({ status: 409 });
});
