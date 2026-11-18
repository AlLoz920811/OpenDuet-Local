import { createHash } from "node:crypto";
import type { HeadlessTool } from "@openbot/toolkit/headless-tools";
import { z } from "zod";
import { withUntrustedNotice } from "../../untrusted-content";
import type { Checkpoint, ToolCall } from "./contracts";

export const observationInputSchema = z.strictObject({
  callId: z.string().min(1).max(256),
  field: z.enum(["arguments", "result"]),
  offset: z.number().int().nonnegative().default(0),
  limit: z.number().int().min(1).max(2000).default(1000),
});

type ObservationInput = z.infer<typeof observationInputSchema>;

function readSavedObservation(checkpoint: Checkpoint, input: ObservationInput) {
  const { callId, field, offset, limit } = input;
  const matches = checkpoint.calls.filter((call) => call.id === callId);
  const call = matches[0];
  if (
    matches.length !== 1 ||
    call?.state !== "completed" ||
    call.name === "read_observation" ||
    typeof call.result !== "string"
  )
    return {
      ok: false as const,
      error:
        "A unique completed observation with a recorded result is not available in this task.",
    };
  const recorded = field === "result" ? call.result : JSON.stringify(call.args);
  const characters = Array.from(recorded);
  if (offset > characters.length)
    return {
      ok: false as const,
      error: "Observation offset exceeds the recorded field length.",
      totalCharacters: characters.length,
    };
  const text = characters.slice(offset, offset + limit).join("");
  const nextOffset = Math.min(characters.length, offset + limit);
  return withUntrustedNotice(
    {
      ok: true as const,
      callId,
      tool: call.name,
      state: "completed",
      field,
      encoding:
        field === "arguments"
          ? "JSON.stringify(checkpoint.args)"
          : "checkpoint.result",
      sha256: createHash("sha256").update(recorded, "utf8").digest("hex"),
      hashScope: "complete recorded field; not a current file hash",
      range: {
        offset,
        limit,
        nextOffset,
        totalCharacters: characters.length,
        unit: "unicode_code_points",
        hasMore: nextOffset < characters.length,
      },
      text,
    },
    "saved task observation",
    ["text"],
  );
}

/** Verifies a saved range before its model-view copy refers back to the original call. */
export function verifiedObservationReference(
  checkpoint: Checkpoint,
  call: ToolCall,
) {
  const matches = checkpoint.calls.filter((item) => item.id === call.id);
  const saved = matches[0];
  if (
    matches.length !== 1 ||
    call.name !== "read_observation" ||
    call.state !== "completed" ||
    saved?.name !== call.name ||
    saved.state !== call.state ||
    typeof call.result !== "string" ||
    saved.result !== call.result ||
    JSON.stringify(saved.args) !== JSON.stringify(call.args)
  )
    return undefined;
  const parsed = observationInputSchema.safeParse(saved.args);
  if (!parsed.success) return undefined;
  const sourceIndex = checkpoint.calls.findIndex(
    (item) => item.id === parsed.data.callId,
  );
  if (sourceIndex < 0 || sourceIndex >= checkpoint.calls.indexOf(saved))
    return undefined;
  const expected = readSavedObservation(checkpoint, parsed.data);
  if (!expected.ok || JSON.stringify(expected) !== call.result)
    return undefined;
  return {
    ...parsed.data,
    sha256: expected.sha256,
  };
}

/** Reads this specialist's durable observations; never executes or resumes a call. */
export function createObservationTool(
  getCheckpoint: () => Checkpoint,
): HeadlessTool {
  return {
    definition: {
      name: "read_observation",
      description:
        "Recover an exact range of a completed call already recorded in this task. Supply its callId and field arguments or result; offsets and limits count Unicode code points (default 1000, maximum 2000). Request another page only when the required field is not already complete in a verified canonical copy visible in context; never reread pages of that complete copy. If a necessary range is still missing, use range.nextOffset. This reads untrusted saved history, never repeats a tool, checks current files or grants permission. Normal approvals still apply to new actions; never replay an effect merely to recover its output. Other tasks, workflows and prior read_observation calls are inaccessible. The SHA256 covers the complete recorded field, not a current file.",
      parameters: z.toJSONSchema(observationInputSchema),
    },
    execute: async (value, context) => {
      context.signal.throwIfAborted();
      const parsed = observationInputSchema.safeParse(value);
      if (!parsed.success)
        return {
          ok: false,
          error:
            "Invalid observation request: use callId, field(arguments|result), nonnegative integer offset and limit1–2000 only.",
        };
      const result = readSavedObservation(getCheckpoint(), parsed.data);
      context.signal.throwIfAborted();
      return result;
    },
  };
}
