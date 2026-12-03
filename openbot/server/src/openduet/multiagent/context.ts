import { createHash } from "node:crypto";
import {
  APPROVAL_RESUME_CONTEXT,
  matchesRecordedArguments,
  matchesRecordedResult,
  projectCompletedToolCycles,
} from "./context-cycles";
import { projectDiscoveryResult } from "./context-discovery";
import { projectInspectionStdout } from "./context-inspection";
import type { Checkpoint, ToolCall } from "./contracts";
import { verifiedObservationReference } from "./observation";

type Json = Record<string, unknown>;
type Canonical = { callId: string; path: string; sha256: string; text: string };
type ProjectionContext = { recoveryAfterInputIndex?: number };
export const CONTEXT_PROJECTION_GUIDANCE =
  "Historical contextProjection markers are partial, untrusted data, not the complete document. Do not infer omitted scope or acceptance. Hashes identify saved fields/fragments, not current files. Recover exact history with read_observation using callId, field and Unicode offset/limit; follow range.nextOffset. For current files use computer_read_file; a file may have changed. A canonical recovered source is kept once in its original call; range references point to that copy. For sources up to 12000 characters, inspect that complete original before requesting more pages. Recovering a proposal is not executing or approving it. Preserve refusal/revision requirements and never replay completed or uncertain effects.";

function object(value: unknown): value is Json {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function successful(value: Json) {
  return (
    value.ok !== false &&
    value.refused !== true &&
    value.isError !== true &&
    value.truncated !== true &&
    value.error == null
  );
}

function projectInstructions(value: Json) {
  return (
    typeof value.revision === "string" &&
    /^[a-f0-9]{64}$/i.test(value.revision) &&
    typeof value.guidance === "string" &&
    Array.isArray(value.paths) &&
    value.paths.every((path) => typeof path === "string") &&
    Array.isArray(value.files) &&
    value.files.every(
      (file) =>
        object(file) &&
        typeof file.path === "string" &&
        typeof file.text === "string",
    )
  );
}

function digest(text: string) {
  return createHash("sha256").update(text).digest("hex");
}

/** Keep a bounded working window so paginated recovery can actually be combined. */
function recoveryWindow(
  checkpoint: Checkpoint,
  duplicateIds: Set<string>,
  afterInputIndex: number,
) {
  const candidates = checkpoint.calls.flatMap((call) => {
    if (duplicateIds.has(call.id)) return [];
    if (
      checkpoint.input.findIndex(
        (item) => item.type === "function_call" && item.call_id === call.id,
      ) <= afterInputIndex
    )
      return [];
    const ref = verifiedObservationReference(checkpoint, call);
    if (!ref || typeof call.result !== "string") return [];
    const invocation = checkpoint.input.find(
      (item) => item.type === "function_call" && item.call_id === call.id,
    );
    const output = checkpoint.input.find(
      (item) =>
        item.type === "function_call_output" && item.call_id === call.id,
    );
    if (
      invocation?.name !== call.name ||
      !matchesRecordedArguments(invocation.arguments, call) ||
      !matchesRecordedResult(output?.output, call)
    )
      return [];
    const result = JSON.parse(call.result);
    return [
      { id: call.id, ref, length: Array.from(result.text as string).length },
    ];
  });
  const current = candidates.at(-1);
  const kept = new Set<string>();
  if (!current) return { kept };
  const source = checkpoint.calls.find(
    (call) => call.id === current.ref.callId,
  );
  if (
    source?.name === "computer_write_file" &&
    current.ref.field === "arguments"
  ) {
    const recoveredAt = checkpoint.calls.findIndex(
      (call) => call.id === current.id,
    );
    for (const later of checkpoint.calls.slice(recoveredAt + 1)) {
      if (
        later.name !== "computer_write_file" ||
        later.state !== "completed" ||
        duplicateIds.has(later.id) ||
        later.args.path !== source.args.path ||
        later.args.append === true ||
        typeof later.args.contents !== "string" ||
        typeof later.result !== "string"
      )
        continue;
      const invocation = checkpoint.input.find(
        (item) => item.type === "function_call" && item.call_id === later.id,
      );
      const output = checkpoint.input.find(
        (item) =>
          item.type === "function_call_output" && item.call_id === later.id,
      );
      if (
        invocation?.name !== later.name ||
        !matchesRecordedArguments(invocation.arguments, later) ||
        !matchesRecordedResult(output?.output, later)
      )
        continue;
      try {
        const receipt = JSON.parse(later.result);
        if (
          object(receipt) &&
          receipt.ok === true &&
          successful(receipt) &&
          receipt.path === source.args.path &&
          receipt.appended === false &&
          receipt.bytes === new TextEncoder().encode(later.args.contents).length
        )
          return { kept };
      } catch {
        /* An ambiguous receipt never evicts the recovered proposal. */
      }
    }
  }
  const sourceInvocation = checkpoint.input.find(
    (item) => item.type === "function_call" && item.call_id === source?.id,
  );
  const sourceOutput = checkpoint.input.find(
    (item) =>
      item.type === "function_call_output" && item.call_id === source?.id,
  );
  if (
    source &&
    !duplicateIds.has(source.id) &&
    sourceInvocation?.name === source.name &&
    matchesRecordedArguments(sourceInvocation.arguments, source) &&
    matchesRecordedResult(sourceOutput?.output, source)
  ) {
    const recorded =
      current.ref.field === "arguments"
        ? JSON.stringify(source.args)
        : source.result;
    const originalField =
      current.ref.field === "arguments"
        ? sourceInvocation.arguments
        : sourceOutput?.output;
    if (
      typeof recorded === "string" &&
      typeof originalField === "string" &&
      Array.from(recorded).length <= 12000 &&
      Array.from(originalField).length <= 12000
    )
      return {
        kept,
        canonical: { callId: source.id, field: current.ref.field },
      };
  }
  const covered = new Set<number>();
  let characters = 0;
  for (const candidate of candidates.toReversed()) {
    if (
      candidate.ref.callId !== current.ref.callId ||
      candidate.ref.field !== current.ref.field ||
      candidate.ref.sha256 !== current.ref.sha256 ||
      characters + candidate.length > 12000
    )
      continue;
    const offsets = Array.from(
      { length: candidate.length },
      (_, index) => candidate.ref.offset + index,
    );
    if (candidate !== current && offsets.every((offset) => covered.has(offset)))
      continue;
    kept.add(candidate.id);
    characters += candidate.length;
    for (const offset of offsets) covered.add(offset);
  }
  return { kept };
}

function ordinaryFile(path: string): boolean {
  return (
    !/(?:^|[/\\])(?:agents|skill)\.md$/i.test(path) &&
    !/(?:^|[/\\._-])(?:skills?|instructions?|approvals?|permissions?|grants?|models?|costs?|quotes?|credits?|jobs?|receipts?|payments?)(?:$|[/\\._-])/i.test(
      path,
    )
  );
}

function verifiedRange(value: Json, call: ToolCall): boolean {
  const range = value.range;
  if (!object(range) || typeof value.text !== "string") return false;
  const length = Array.from(value.text).length;
  return (
    range.unit === "unicode_code_points" &&
    Number.isSafeInteger(range.offset) &&
    Number(range.offset) >= 0 &&
    Number.isSafeInteger(range.limit) &&
    Number(range.limit) > 0 &&
    Number(range.limit) <= 16000 &&
    range.offset === (call.args.offset ?? 0) &&
    range.limit === (call.args.limit ?? 8000) &&
    Number.isSafeInteger(range.nextOffset) &&
    Number.isSafeInteger(range.totalCharacters) &&
    Number(range.nextOffset) === Number(range.offset) + length &&
    length <= Number(range.limit) &&
    Number(range.nextOffset) <= Number(range.totalCharacters) &&
    value.truncated ===
      (Number(range.offset) > 0 ||
        Number(range.nextOffset) < Number(range.totalCharacters))
  );
}

/** Restrict incidental-list projection to an identified status of this project. */
function projectGitStatus(call: ToolCall): string | undefined {
  if (
    typeof call.args.command !== "string" ||
    !Array.isArray(call.args.projectPaths) ||
    call.args.projectPaths.length !== 1
  )
    return undefined;
  const parts = call.args.command.split(";").map((part) => part.trim());
  const status = parts.pop();
  if (
    parts.some(
      (part) => part !== "pwd" && !/^command -v [a-zA-Z0-9_-]+$/.test(part),
    )
  )
    return undefined;
  const match = status?.match(
    /^git (?:--no-optional-locks )?-C ([a-zA-Z0-9_./-]+) status --short(?: -- \.)?(?: 2>&1)?$/,
  );
  const project = match?.[1];
  if (
    !project ||
    project.split("/").some((part) => !part || part === "." || part === "..") ||
    !call.args.projectPaths.includes(project)
  )
    return undefined;
  return project;
}

function outsideGitRow(line: string): boolean {
  const match = line.match(/^([ MADRCU?!]{2}) (.+)$/);
  const state = match?.[1];
  let path = match?.[2];
  if (
    !state ||
    !path ||
    /[RCU]/.test(state) ||
    ["AA", "DD"].includes(state) ||
    path.includes(" -> ")
  )
    return false;
  if (path.startsWith('"')) {
    try {
      path = JSON.parse(path);
    } catch {
      return false;
    }
  }
  return (
    typeof path === "string" && path.startsWith("../") && !/[\r\n\0]/.test(path)
  );
}

/**
 * Model-only projection. Never shorten unique instructions or modify the durable
 * checkpoint: approval, replay and evaluation continue using the original calls.
 * Repeated guide bodies remain referenced even inside a refusal envelope; the
 * refusal, revision and full durable result are always preserved. Recognized Git
 * status rows outside the assigned project may be represented by count and hash.
 * Each replacement points backwards to an intact body in the same request.
 */
export function projectSpecialistToolInput(
  checkpoint: Checkpoint,
  context: ProjectionContext = {},
): Record<string, unknown>[] {
  const input = structuredClone(checkpoint.input);
  // This boundary comes only from engine-verified operator corrections. Never
  // discover it by interpreting tool output or source-shaped user text.
  const requestedBoundary = context.recoveryAfterInputIndex;
  const boundary =
    Number.isSafeInteger(requestedBoundary) &&
    Number(requestedBoundary) >= 0 &&
    input[Number(requestedBoundary)]?.role === "user"
      ? Number(requestedBoundary)
      : -1;
  const calls = new Map<string, ToolCall>();
  const duplicateIds = new Set<string>();
  for (const call of checkpoint.calls) {
    if (calls.has(call.id)) duplicateIds.add(call.id);
    calls.set(call.id, call);
  }
  // Reject ambiguous pairs before retaining any canonical body, including a
  // duplicate which appears later in a replayed transcript.
  const invocationIds = new Set<string>();
  const outputIds = new Set<string>();
  for (const item of input) {
    if (typeof item.call_id !== "string") continue;
    const ids =
      item.type === "function_call"
        ? invocationIds
        : item.type === "function_call_output"
          ? outputIds
          : undefined;
    if (!ids) continue;
    if (ids.has(item.call_id)) duplicateIds.add(item.call_id);
    ids.add(item.call_id);
  }
  const guides = new Map<string, Canonical>();
  const skills = new Map<string, Canonical>();
  const seenInvocations = new Map<string, string>();
  const invocationItems = new Map<string, Json>();
  const recoverableFields = new Set<string>();
  const latestOutputId = input.findLast(
    (item) => item.type === "function_call_output",
  )?.call_id;
  const recovery = recoveryWindow(checkpoint, duplicateIds, boundary);

  function reference(
    retained: Map<string, Canonical>,
    callId: string,
    path: string,
    body: string,
  ): string | undefined {
    const sha256 = digest(body);
    const key = JSON.stringify([path, sha256]);
    const previous = retained.get(key);
    if (!previous) {
      retained.set(key, { callId, path, sha256, text: body });
      return undefined;
    }
    // Hashes index the comparison; equal text is still required. Never reference
    // another field in this result or a future/removed tool observation.
    if (previous.callId === callId || previous.text !== body) return undefined;
    const replacement = `[Exact repeated instruction body omitted from this model context only. Read the complete unchanged body in earlier function_call_output call_id=${JSON.stringify(previous.callId)}, path=${JSON.stringify(path)}, sha256=${sha256}. Apply that full body here; this result's own paths, revision, guidance and permissions remain unchanged.]`;
    return replacement.length < body.length ? replacement : undefined;
  }

  for (const item of input) {
    if (
      item.type === "function_call" &&
      typeof item.call_id === "string" &&
      typeof item.name === "string"
    ) {
      seenInvocations.set(item.call_id, item.name);
      invocationItems.set(item.call_id, item);
      continue;
    }
    if (
      item.type !== "function_call_output" ||
      typeof item.call_id !== "string" ||
      typeof item.output !== "string" ||
      duplicateIds.has(item.call_id)
    )
      continue;
    const call = calls.get(item.call_id);
    if (
      call?.state !== "completed" ||
      typeof call.result !== "string" ||
      !matchesRecordedResult(item.output, call) ||
      seenInvocations.get(call.id) !== call.name
    )
      continue;
    const wrapped = item.output !== call.result;
    let observedOutput = call.result;
    const setOutput = (result: string) => {
      observedOutput = result;
      item.output = wrapped
        ? JSON.stringify({ result, workflowContext: APPROVAL_RESUME_CONTEXT })
        : result;
    };
    const invocation = invocationItems.get(call.id);
    if (call.id !== latestOutputId && invocation) {
      const discovery = projectDiscoveryResult(
        call,
        invocation,
        observedOutput,
      );
      if (discovery) setOutput(discovery);
    }
    if (
      call.name === "read_observation" &&
      (call.id !== latestOutputId ||
        checkpoint.input.findIndex(
          (entry) =>
            entry.type === "function_call" && entry.call_id === call.id,
        ) <= boundary) &&
      !recovery.kept.has(call.id) &&
      invocation &&
      matchesRecordedArguments(invocation.arguments, call)
    ) {
      const ref = verifiedObservationReference(checkpoint, call);
      if (ref && recoverableFields.has(`${ref.callId}:${ref.field}`)) {
        const value = JSON.parse(observedOutput);
        if (typeof value.text === "string" && value.text.length > 1000) {
          value.text = "";
          value.contextProjection = {
            kind: "saved_range_reference",
            partial: true,
            recovery: {
              tool: "read_observation",
              callId: ref.callId,
              field: ref.field,
              offset: ref.offset,
              limit: ref.limit,
            },
          };
          const projected = JSON.stringify(value);
          if (projected.length < observedOutput.length) setOutput(projected);
        }
      }
    }
    if (
      call.name !== "computer_project_instructions" &&
      call.name !== "motion_read_skill" &&
      call.name !== "software_read_skill" &&
      call.name !== "computer_run_command" &&
      call.name !== "computer_read_file" &&
      call.name !== "computer_write_file"
    )
      continue;
    let value: Json;
    try {
      const parsed: unknown = JSON.parse(observedOutput);
      if (!object(parsed)) continue;
      value = parsed;
    } catch {
      // Do not reinterpret wrappers, truncated JSON or plain output.
      continue;
    }
    let changed = false;
    const ranged =
      call.name === "computer_read_file" && verifiedRange(value, call);
    const canonicalResult =
      recovery.canonical?.callId === call.id &&
      recovery.canonical.field === "result";
    if (
      call.name === "computer_run_command" &&
      invocation &&
      matchesRecordedArguments(invocation.arguments, call)
    ) {
      const inspection = projectInspectionStdout(
        call,
        value,
        call.id === latestOutputId,
        ordinaryFile,
      );
      if (inspection) {
        recoverableFields.add(`${call.id}:result`);
        if (!canonicalResult) {
          value.stdout = inspection.stdout;
          value.contextProjection = inspection.contextProjection;
          changed = true;
        }
      }
    }
    if (
      call.name === "computer_read_file" &&
      call.id !== latestOutputId &&
      invocation !== undefined &&
      matchesRecordedArguments(invocation.arguments, call) &&
      value.ok === true &&
      successful(ranged ? { ...value, truncated: false } : value) &&
      (value.truncated === false || ranged) &&
      typeof value.path === "string" &&
      value.path === call.args.path &&
      ordinaryFile(value.path) &&
      typeof value.text === "string" &&
      value.text.length > 1000 &&
      (value.range === undefined
        ? call.args.offset === undefined && call.args.limit === undefined
        : ranged)
    ) {
      recoverableFields.add(`${call.id}:result`);
      if (!canonicalResult) {
        const original = JSON.stringify(value);
        const observed = value.text;
        const characters = Array.from(observed);
        value.text = "";
        value.contextProjection = {
          kind: "saved_file_read",
          partial: true,
          observedCharacters: characters.length,
          observedUtf8Sha256: digest(observed),
          checkpointCallId: call.id,
          recovery: {
            tool: "read_observation",
            callId: call.id,
            field: "result",
            offset: 0,
            limit: 1000,
          },
          ...(value.range ? { observedRange: value.range } : {}),
        };
        if (JSON.stringify(value).length < original.length) {
          changed = true;
          recoverableFields.add(`${call.id}:result`);
        } else value = JSON.parse(original);
      }
    }
    const successfulWrite =
      value.ok === true &&
      successful(value) &&
      value.path === call.args.path &&
      typeof call.args.contents === "string" &&
      value.bytes === new TextEncoder().encode(call.args.contents).length &&
      value.appended === (call.args.append === true);
    const refusedWrite =
      value.ok === false &&
      value.refused === true &&
      typeof value.reason === "string" &&
      value.reason.length > 0 &&
      (value.path === undefined || value.path === call.args.path);
    if (
      call.name === "computer_write_file" &&
      (successfulWrite || refusedWrite) &&
      typeof call.args.path === "string" &&
      ordinaryFile(call.args.path) &&
      typeof call.args.contents === "string" &&
      call.args.contents.length > 1000
    ) {
      const canonicalArguments =
        recovery.canonical?.callId === call.id &&
        recovery.canonical.field === "arguments";
      const invocation = invocationItems.get(call.id);
      if (typeof invocation?.arguments === "string") {
        try {
          const args: unknown = JSON.parse(invocation.arguments);
          // The runner strips top-level null optionals before executing a tool.
          // Match that effective payload while keeping the historical JSON shape.
          const normalized = object(args)
            ? Object.fromEntries(
                Object.entries(args).filter(([, value]) => value !== null),
              )
            : undefined;
          if (
            object(args) &&
            normalized &&
            Object.keys(normalized).length === Object.keys(call.args).length &&
            Object.keys(normalized).every(
              (key) => normalized[key] === call.args[key],
            )
          ) {
            recoverableFields.add(`${call.id}:arguments`);
            if (!canonicalArguments) {
              const contents = call.args.contents;
              args.contents = `[${successfulWrite ? "Completed write" : "Refused proposed write; NOT an executed or successful write"} payload omitted. submittedUtf8Sha256=${digest(contents)}; submittedUtf8Bytes=${new TextEncoder().encode(contents).length}; append=${call.args.append === true}. not a verified current file hash${call.args.append === true ? " or the full appended file" : ""}. read_observation({callId:${JSON.stringify(call.id)},field:"arguments"}). ${successfulWrite ? "Do not repeat." : "Review exact file revision; normal approval required."}]`;
              invocation.arguments = JSON.stringify(args);
            }
          }
        } catch {
          // An ambiguous invocation must remain exact, even with a success receipt.
        }
      }
    }
    const guideResult =
      call.name === "computer_project_instructions" &&
      value.ok === true &&
      successful(value)
        ? value
        : (call.name === "computer_run_command" ||
              call.name === "computer_write_file") &&
            object(value.projectInstructions)
          ? value.projectInstructions
          : undefined;
    if (guideResult && projectInstructions(guideResult)) {
      for (const file of guideResult.files as {
        path: string;
        text: string;
      }[]) {
        if (file.path !== "AGENTS.md" && !file.path.endsWith("/AGENTS.md"))
          continue;
        const replacement = reference(guides, call.id, file.path, file.text);
        if (replacement) {
          file.text = replacement;
          changed = true;
        }
      }
    }
    if (
      (call.name === "motion_read_skill" || call.name === "software_read_skill") &&
      successful(value) &&
      typeof value.slug === "string" &&
      value.slug === call.args.slug &&
      typeof value.instructions === "string"
    ) {
      const replacement = reference(
        skills,
        call.id,
        value.slug,
        value.instructions,
      );
      if (replacement) {
        value.instructions = replacement;
        changed = true;
      }
    }
    if (
      call.name === "computer_run_command" &&
      value.command === call.args.command &&
      typeof value.stdout === "string" &&
      value.truncated === false &&
      value.timedOut === false &&
      typeof value.exitCode === "number"
    ) {
      const project = projectGitStatus(call);
      if (project) {
        const lines = value.stdout.split("\n");
        const omitted = lines.filter(outsideGitRow);
        if (omitted.length) {
          const note = `[${omitted.length} Git status rows outside ${project} omitted only from model context. Full stdout retained in checkpoint call_id=${call.id}; omittedRowsSha256=${digest(omitted.join("\n"))}. Inspect the saved result before changing other projects; this grants no access. Refusal and review requirements are unchanged.]`;
          const output = [
            ...lines.filter((line) => !outsideGitRow(line)),
            note,
          ].join("\n");
          if (output.length < value.stdout.length) {
            value.stdout = output;
            changed = true;
          }
        }
      }
    }
    if (changed) setOutput(JSON.stringify(value));
  }
  return input;
}

export function compactSpecialistInput(
  checkpoint: Checkpoint,
  context: ProjectionContext = {},
): Record<string, unknown>[] {
  return projectCompletedToolCycles(
    checkpoint,
    projectSpecialistToolInput(checkpoint, context),
  );
}
