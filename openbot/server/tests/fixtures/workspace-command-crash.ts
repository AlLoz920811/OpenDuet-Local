import { appendFile } from "node:fs/promises";
import { commandReceiptScope, createCommandReceipts } from "../../src/computer/command-receipts";
import { createDatabase } from "../../src/db/client";
import { testDatabaseUrl } from "../support/database";

const [owner, key, marker, mode] = process.argv.slice(2);
const db = createDatabase(testDatabaseUrl());
try {
  const scope = commandReceiptScope(owner!, "workspace-bot", { command: "crash-fixture", operationKey: key })!;
  const result = await createCommandReceipts(db).execute(scope, async () => {
    await appendFile(marker!, "executed\n", "utf8");
    console.log("effect-complete");
    if (mode === "interrupt") await Bun.sleep(60_000);
    return {
      command: "crash-fixture", exitCode: 0, stdout: "confirmed", stderr: "",
      elapsedMs: 1, timedOut: false, truncated: false,
    };
  });
  console.log("refused" in result && result.operationUncertain ? "blocked-replay" : "received-result");
} finally {
  await db.$client.close();
}
