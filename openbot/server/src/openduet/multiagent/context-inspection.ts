import { createHash } from "node:crypto";
import { protectedContent } from "./context-discovery";
import type { ToolCall } from "./contracts";

type Json = Record<string, unknown>;

function protectedStdout(stdout: string) {
  let data: unknown = stdout;
  let structured = false;
  try {
    data = JSON.parse(stdout);
    structured = true;
  } catch {
    /* Mixed or plain command output is still checked below. */
  }
  const words = stdout
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replaceAll("_", " ")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  const operational = (value: unknown): boolean => {
    if (Array.isArray(value)) return value.some(operational);
    if (!value || typeof value !== "object") return false;
    return Object.entries(value).some(
      ([key, field]) =>
        (/^(?:status|state)$/i.test(key) &&
          typeof field === "string" &&
          /^(?:failed|pending|error|in_progress|queued|uncertain|cancelled|running|completed|success|succeeded|passed)$/i.test(
            field,
          )) ||
        operational(field),
    );
  };
  return (
    protectedContent(data) ||
    (structured
      ? operational(data)
      : /\b(?:failed|failure|pending|uncertain|queued|running|completed|success|succeeded|passed|in_progress|cancelled|jobs?|receipts?)\b/i.test(
          stdout,
        )) ||
    /\b(?:instructions?|instrucciones|guidance|autorizaciones?|autorizacion|authorization|permissions?|permisos?|errors?|refused)\b/i.test(
      words,
    )
  );
}

export function projectInspectionStdout(
  call: ToolCall,
  value: Json,
  latest: boolean,
  ordinaryFile: (path: string) => boolean,
) {
  const command = call.args.command;
  if (
    typeof command !== "string" ||
    command.split(/[\s"'`()[\]{},;]+/).some((part) => !ordinaryFile(part)) ||
    value.ok !== true ||
    value.command !== call.args.command ||
    value.exitCode !== 0 ||
    value.stderr !== "" ||
    value.truncated !== false ||
    value.timedOut !== false ||
    value.refused === true ||
    value.isError === true ||
    value.error != null ||
    value.projectInstructions != null ||
    typeof value.stdout !== "string" ||
    protectedStdout(value.stdout)
  )
    return undefined;
  const chars = Array.from(value.stdout);
  if (chars.length <= (latest ? 6000 : 1000)) return undefined;
  return {
    stdout: chars.slice(0, latest ? 2000 : 128).join(""),
    contextProjection: {
      kind: "saved_command_stdout",
      partial: true,
      alreadyExecuted: true,
      observedCharacters: chars.length,
      observedUtf8Sha256: createHash("sha256")
        .update(value.stdout)
        .digest("hex"),
      checkpointCallId: call.id,
      recovery: {
        tool: "read_observation",
        callId: call.id,
        field: "result",
        offset: 0,
        limit: 1000,
      },
    },
  };
}
