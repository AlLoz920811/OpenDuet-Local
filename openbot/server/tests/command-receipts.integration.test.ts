import { afterAll, beforeAll, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rmdir, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { inArray } from "drizzle-orm";
import { commandReceiptScope, createCommandReceipts } from "../src/computer/command-receipts";
import type { RunCommandResult } from "../src/computer/schema";
import { createDatabase } from "../src/db/client";
import { users } from "../src/db/schema";
import { testDatabaseUrl } from "./support/database";

const db = createDatabase(testDatabaseUrl());
const owners = [randomUUID(), randomUUID()];
const scope = (owner = owners[0]!, operationKey = randomUUID(), command = "fixture") =>
  commandReceiptScope(owner, "workspace-bot", { command, operationKey })!;
const receipt: RunCommandResult = {
  command: "fixture", exitCode: 0, stdout: "confirmed", stderr: "",
  elapsedMs: 6, timedOut: false, truncated: false,
};
beforeAll(async () => {
  await db.insert(users).values(owners.map(id => ({ id, email: id + "@example.test" })));
});
afterAll(async () => {
  await db.delete(users).where(inArray(users.id, owners));
  await db.$client.close();
});

test("another replica recovers a stored receipt without executing the command again", async () => {
  const identity = scope();
  let effects = 0;
  const operation = async () => { effects++; return receipt; };
  expect(await createCommandReceipts(db).execute(identity, operation)).toEqual(receipt);
  const restarted = createCommandReceipts(db);
  expect(await restarted.execute(identity, operation)).toEqual(receipt);
  expect(await restarted.recover(scope(owners[1]!, identity.key))).toBeUndefined();
  expect(await restarted.execute(scope(identity.owner, identity.key, "different"), operation))
    .toMatchObject({ refused: true, operationUncertain: false });
  expect(effects).toBe(1);
});

test("a lost reply after dispatch and a simultaneous retry are both stopped by the reservation", async () => {
  const identity = scope();
  const started = Promise.withResolvers<void>();
  const interrupted = Promise.withResolvers<void>();
  let effects = 0;
  const original = createCommandReceipts(db).execute(identity, async () => {
    effects++;
    started.resolve();
    await interrupted.promise;
    throw new Error("Lost connection after execution");
  });
  const confirmedLost = original.catch(error => error);
  await started.promise;
  const retry = () => createCommandReceipts(db).execute(identity, async () => { effects++; return receipt; });
  try {
    expect(await retry()).toMatchObject({ refused: true, operationUncertain: true });
  } finally { interrupted.resolve(); }
  expect(await confirmedLost).toEqual(new Error("Lost connection after execution"));
  expect(await retry()).toMatchObject({ refused: true, operationUncertain: true });
  expect(effects).toBe(1);
});

test("killing and restarting a worker after its effect cannot execute the effect twice", async () => {
  const dir = await mkdtemp(join(tmpdir(), "openduet-command-receipt-"));
  const marker = join(dir, "effects.txt");
  const fixture = fileURLToPath(new URL("./fixtures/workspace-command-crash.ts", import.meta.url));
  const command = [process.execPath, fixture, owners[0]!, randomUUID(), marker];
  const first = Bun.spawn([...command, "interrupt"], { stdout: "pipe", stderr: "inherit" });
  try {
    const reader = first.stdout.getReader();
    try {
      const decoder = new TextDecoder();
      let output = "";
      while (!output.includes("effect-complete")) {
        const chunk = await reader.read();
        if (chunk.done) throw new Error("The first worker exited before the test effect.");
        output += decoder.decode(chunk.value, { stream: true });
      }
    } finally {
      first.kill();
      await first.exited;
      reader.releaseLock();
    }
    const restarted = Bun.spawn([...command, "replay"], { stdout: "pipe", stderr: "inherit" });
    const reply = await new Response(restarted.stdout).text();
    expect(await restarted.exited).toBe(0);
    expect(reply.trim()).toBe("blocked-replay");
    expect(await readFile(marker, "utf8")).toBe("executed\n");
  } finally {
    await unlink(marker).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    await rmdir(dir);
  }
}, 15_000);
