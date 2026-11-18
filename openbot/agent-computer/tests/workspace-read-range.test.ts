import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { FILE_READ_RANGE_MAX_BYTES } from "../../shared/file-read";
import {
  createWorkspace,
  DEFAULT_WORKSPACE_LIMITS,
  WorkspaceFileError,
  WorkspaceFileTooLargeError,
  WorkspacePathError,
} from "../src/workspace";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "openbot-read-range-"));
});
afterEach(async () => {
  if (
    !resolve(root).startsWith(`${resolve(tmpdir())}${sep}openbot-read-range-`)
  )
    throw new Error("Unexpected fixture path");
  await rm(root, { recursive: true, force: true });
});

test("default preview is unchanged and ranges recover content beyond its byte limit", async () => {
  const text = `${"a".repeat(64000)}tail🌳`;
  await writeFile(join(root, "large.txt"), text);
  const ws = createWorkspace(root);
  expect(await ws.read("large.txt")).toEqual({
    path: "large.txt",
    text: "a".repeat(64000),
    bytes: Buffer.byteLength(text),
    truncated: true,
  });
  const read = await ws.read("large.txt", { offset: 64000, limit: 5 });
  expect(read.text).toBe("tail🌳");
  expect(read.range).toEqual({
    offset: 64000,
    limit: 5,
    nextOffset: 64005,
    totalCharacters: 64005,
    unit: "unicode_code_points",
  });
});

test("Unicode pages preserve emoji, combining characters, BOM and streamed UTF-8 boundaries", async () => {
  const text = "\uFEFFA🌳e\u0301中\n";
  await writeFile(join(root, "unicode.txt"), text);
  const ws = createWorkspace(root);
  let offset = 0;
  let combined = "";
  for (;;) {
    const read = await ws.read("unicode.txt", { offset, limit: 1 });
    expect(Array.from(read.text)).toHaveLength(1);
    combined += read.text;
    offset = read.range!.nextOffset;
    if (offset === read.range!.totalCharacters) break;
  }
  expect(combined).toBe(text);
  await writeFile(join(root, "boundary.txt"), `${"a".repeat(65535)}🌳é中`);
  const boundary = await ws.read("boundary.txt", { offset: 65534, limit: 4 });
  expect(boundary.text).toBe("a🌳é中");
  expect(boundary.range!.totalCharacters).toBe(65538);
});

test("range defaults and exact EOF are explicit; beyond EOF is refused", async () => {
  await writeFile(join(root, "small.txt"), "abc");
  await writeFile(join(root, "empty.txt"), "");
  const ws = createWorkspace(root);
  expect((await ws.read("small.txt", { limit: 2 })).range).toMatchObject({
    offset: 0,
    nextOffset: 2,
  });
  expect((await ws.read("small.txt", { offset: 1 })).range).toMatchObject({
    limit: 8000,
    nextOffset: 3,
  });
  expect((await ws.read("small.txt", { offset: 3 })).text).toBe("");
  expect(
    (await ws.read("empty.txt", { offset: 0 })).range!.totalCharacters,
  ).toBe(0);
  await expect(ws.read("small.txt", { offset: 4 })).rejects.toThrow(
    "exceeds the file length",
  );
});

test("invalid ranges never become silent full-file reads", async () => {
  await writeFile(join(root, "small.txt"), "abc");
  const ws = createWorkspace(root);
  for (const offset of [
    -1,
    0.5,
    NaN,
    Infinity,
    Number.MAX_SAFE_INTEGER + 1,
    "0",
    null,
  ])
    await expect(ws.read("small.txt", { offset })).rejects.toThrow(
      WorkspaceFileError,
    );
  for (const limit of [0, -1, 16001, 0.5, Infinity, "1", null])
    await expect(ws.read("small.txt", { limit })).rejects.toThrow(
      WorkspaceFileError,
    );
});

test("range output observes existing byte limits without splitting characters", async () => {
  await writeFile(join(root, "small.txt"), "a🌳z");
  const ws = createWorkspace(root, {
    ...DEFAULT_WORKSPACE_LIMITS,
    readBytes: 4,
  });
  const first = await ws.read("small.txt", { offset: 0, limit: 3 });
  expect(first.text).toBe("a");
  const second = await ws.read("small.txt", {
    offset: first.range!.nextOffset,
    limit: 3,
  });
  expect(second.text).toBe("🌳");
  expect(second.range!.nextOffset).toBe(2);
  const tooSmall = createWorkspace(root, {
    ...DEFAULT_WORKSPACE_LIMITS,
    readBytes: 1,
  });
  await expect(tooSmall.read("small.txt", { offset: 1 })).rejects.toThrow(
    "cannot fit",
  );
});

test("oversized files and existing path errors remain bounded and refused", async () => {
  await writeFile(join(root, "huge.txt"), "");
  await truncate(join(root, "huge.txt"), FILE_READ_RANGE_MAX_BYTES + 1);
  await mkdir(join(root, "folder"));
  const ws = createWorkspace(root);
  await expect(ws.read("huge.txt", { limit: 1 })).rejects.toThrow(
    WorkspaceFileTooLargeError,
  );
  await expect(ws.read("../outside.txt", { limit: 1 })).rejects.toThrow(
    WorkspacePathError,
  );
  await expect(ws.read("missing.txt", { limit: 1 })).rejects.toThrow(
    WorkspaceFileError,
  );
  await expect(ws.read("folder", { limit: 1 })).rejects.toThrow(
    WorkspaceFileError,
  );
});
