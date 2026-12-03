import { createHash } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { Database } from "../db/client";
import { workspaceCommandReceipts as receipts } from "../db/schema/openduet";
import type { RunCommandInput, RunCommandResult } from "./schema";

type Scope = { owner: string; bot: string; key: string; digest: string };
export type CommandReceiptRefusal = {
  ok: false;
  refused: true;
  operationUncertain: boolean;
  reason: string;
};
type Receipt = RunCommandResult | CommandReceiptRefusal;

export function commandReceiptScope(owner: string, bot: string, input: RunCommandInput): Scope | undefined {
  if (!input.operationKey) return;
  return {
    owner, bot, key: input.operationKey,
    digest: createHash("sha256").update(JSON.stringify([input.command, input.projectPaths, input.timeoutMs])).digest("hex"),
  };
}

export function createCommandReceipts(db: Database) {
  const where = (scope: Scope) => and(eq(receipts.owner, scope.owner), eq(receipts.bot, scope.bot), eq(receipts.key, scope.key));
  async function recover(scope: Scope): Promise<Receipt | undefined> {
    const [entry] = await db.select({ digest: receipts.digest, result: receipts.result }).from(receipts).where(where(scope));
    if (!entry) return;
    if (entry.digest !== scope.digest) return {
      ok: false, refused: true, operationUncertain: false,
      reason: "This operation key already belongs to a different command.",
    };
    return entry.result ?? {
      ok: false, refused: true, operationUncertain: true,
      reason: "The original command was reserved and may have run. It was not sent again.",
    };
  }
  return {
    recover,
    async execute(scope: Scope, operation: () => Promise<RunCommandResult>): Promise<Receipt> {
      const [reserved] = await db.insert(receipts).values(scope).onConflictDoNothing().returning({ key: receipts.key });
      if (!reserved) {
        const previous = await recover(scope);
        if (!previous) throw new Error("The original command reservation is unavailable.");
        return previous;
      }
      // A transport error cannot prove the computer never received the command. Retain the
      // reservation so even a crash after the filesystem effect cannot trigger a second send.
      const result = await operation();
      await db.update(receipts).set({ result }).where(where(scope));
      return result;
    },
  };
}

export type CommandReceipts = ReturnType<typeof createCommandReceipts>;
