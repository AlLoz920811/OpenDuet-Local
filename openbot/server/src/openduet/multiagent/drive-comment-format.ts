import { isDeepStrictEqual } from "node:util";
import { driveCommentContent } from "../../plugins/drive-comment-content";
import { receiptObject as result } from "./receipt";
import type { TaskState, ToolCall } from "./contracts";

export type DriveCommentFormatEvidence = {
  fileId: string;
  commentId: string;
  location: string;
  quote: string;
  message: string;
  expectedContent: string;
};
export type DriveCommentFormatAllowance = DriveCommentFormatEvidence & {
  kind: "google-drive-comment-v1";
  reason: string;
};

type JsonObject = Record<string, unknown>;
function object(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
function text(value: unknown, max: number): string | undefined {
  if (typeof value !== "string") return;
  return value.trim() && value.length <= max ? value : undefined;
}
function quoteValue(value: unknown): unknown {
  if (!object(value) || typeof value.value !== "string") return;
  // Google can return plain quotes as HTML entities; this does not remove markup.
  return value.value.replace(
    /&(#\d+|#x[0-9a-f]+|amp|lt|gt|quot|apos);/gi,
    (entity, name: string) => {
      if (!name.startsWith("#"))
        return (
          (
            { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" } as Record<
              string,
              string
            >
          )[name.toLowerCase()] ?? entity
        );
      const code =
        name[1].toLowerCase() === "x"
          ? Number.parseInt(name.slice(2), 16)
          : Number.parseInt(name.slice(1), 10);
      return code >= 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : entity;
    },
  );
}
function pages(calls: ToolCall[], fileId: string): JsonObject[] | undefined {
  if (!calls.length) return;
  const comments: JsonObject[] = [];
  const tokens = new Set<string>();
  const ids = new Set<string>();
  let expected: string | undefined;
  for (let i = 0; i < calls.length; i++) {
    const call = calls[i];
    if (
      call.args.fileId !== fileId ||
      (call.args.pageToken ?? undefined) !== expected
    )
      return;
    const page = result(call);
    if (!page || !Array.isArray(page.comments)) return;
    for (const comment of page.comments) {
      if (
        !object(comment) ||
        typeof comment.id !== "string" ||
        ids.has(comment.id)
      )
        return;
      ids.add(comment.id);
      comments.push(comment);
    }
    const next = page.nextPageToken;
    if (next !== undefined && next !== null && typeof next !== "string") return;
    expected = typeof next === "string" && next ? next : undefined;
    if (expected) {
      if (tokens.has(expected)) return;
      tokens.add(expected);
    }
    if (!expected && i !== calls.length - 1) return;
  }
  return expected ? undefined : comments;
}

/** A proof of the existing connector format, never permission to create or alter a comment. */
export function observedDriveCommentFormat(
  task: TaskState,
): DriveCommentFormatEvidence | undefined {
  const calls = task.checkpoint?.calls;
  if (
    !calls?.length ||
    new Set(calls.map((c) => c.id)).size !== calls.length ||
    calls.some((c) => !result(c))
  )
    return;
  const creates = calls.filter(
    (c) => c.name === "mcp__google-drive__create_comment",
  );
  if (creates.length !== 1 || creates[0].resumedFromApprovalWait !== true)
    return;
  const create = creates[0];
  const fileId = text(create.args.fileId, 256);
  const location = text(create.args.location, 500);
  const quote = text(create.args.quote, 4000);
  const message = text(create.args.content, 10000);
  if (!fileId || !location || !quote || !message) return;
  const expectedContent = driveCommentContent(location, quote, message);
  const created = result(create);
  if (!created) return;
  const commentId = created.id;
  if (
    typeof commentId !== "string" ||
    !commentId ||
    created.content !== expectedContent ||
    quoteValue(created.quotedFileContent) !== quote
  )
    return;
  const index = calls.indexOf(create);
  const beforeCalls = calls.slice(0, index);
  const afterCalls = calls.slice(index + 1);
  const lists = (items: ToolCall[]) =>
    items.filter((c) => c.name === "mcp__google-drive__list_comments");
  const before = pages(lists(beforeCalls), fileId);
  const after = pages(lists(afterCalls), fileId);
  if (
    !before ||
    !after ||
    after.length !== before.length + 1 ||
    before.some(
      (c) =>
        c.id === commentId ||
        (typeof c.content === "string" && c.content.includes(message)),
    )
  )
    return;
  const read = after.filter((c) => c.id === commentId);
  if (
    read.length !== 1 ||
    read[0].content !== expectedContent ||
    quoteValue(read[0].quotedFileContent) !== quote
  )
    return;
  if (
    !before.every((prior) =>
      isDeepStrictEqual(
        prior,
        after.find((c) => c.id === prior.id),
      ),
    )
  )
    return;
  const docs = (items: ToolCall[]) =>
    items
      .filter(
        (c) =>
          c.name === "mcp__google-drive__get_document" &&
          c.args.fileId === fileId,
      )
      .map((c) => result(c))
      .filter((doc): doc is JsonObject => doc !== undefined);
  const initial = docs(beforeCalls).at(-1);
  const final = docs(afterCalls).at(-1);
  if (
    !initial ||
    !final ||
    initial.documentId !== fileId ||
    final.documentId !== fileId ||
    (!initial.tabs && !initial.body)
  )
    return;
  const withoutRevision = ({ revisionId: _revision, ...doc }: JsonObject) =>
    doc;
  if (!isDeepStrictEqual(withoutRevision(initial), withoutRevision(final)))
    return;
  return { fileId, commentId, location, quote, message, expectedContent };
}

export function verifiedDriveCommentAllowance(
  task: TaskState,
  allowance: DriveCommentFormatAllowance | undefined,
): DriveCommentFormatAllowance | undefined {
  if (
    allowance?.kind !== "google-drive-comment-v1" ||
    !text(allowance.reason, 1000)
  )
    return;
  const observed = observedDriveCommentFormat(task);
  if (!observed) return;
  const { kind: _kind, reason: _reason, ...proof } = allowance;
  return isDeepStrictEqual(proof, observed)
    ? { ...observed, kind: "google-drive-comment-v1", reason: allowance.reason }
    : undefined;
}
