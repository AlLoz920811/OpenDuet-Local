import { isAbsolute, relative, resolve, sep } from "node:path";

const PATH_SYSCALLS = [
  "open",
  "openat",
  "openat2",
  "creat",
  "truncate",
  "mkdir",
  "mkdirat",
  "rmdir",
  "unlink",
  "unlinkat",
  "rename",
  "renameat",
  "renameat2",
  "link",
  "linkat",
  "symlink",
  "symlinkat",
  "mknod",
  "mknodat",
  "chdir",
  "fchdir",
  "clone",
  "clone3",
  "fork",
  "vfork",
];
const OPEN = /^(open|openat|openat2)$/;
const WRITE_FLAGS = /O_(?:WRONLY|RDWR|CREAT|TRUNC|TMPFILE|APPEND)\b/;
const FILE_ARGUMENT =
  /(?:(?:AT_FDCWD|\d+)<((?:\\x[\da-f]{2})+)>, )?"((?:\\x[\da-f]{2})*)"/gi;

function decode(encoded: string): string {
  return Buffer.from(encoded.replaceAll("\\x", ""), "hex").toString("utf8");
}

/** The trace pipe belongs to strace. Shell stdout and stderr are never treated as write evidence. */
export function createProjectShellTrace(
  workspace: string,
  directories: string[],
  command: string,
) {
  const blocked = new Set<string>();
  const workingDirectories = new Map<number, string>();
  const pending = new Map<number, string>();
  let chunk = "";
  const root = resolve(workspace);

  function line(text: string) {
    const record = /^(\d+)\s+(.*)$/.exec(text);
    if (!record) return;
    const pid = Number(record[1]);
    let call = record[2] ?? "";
    if (call.endsWith(" <unfinished ...>")) {
      pending.set(pid, call.slice(0, -" <unfinished ...>".length));
      return;
    }
    if (call.startsWith("<... ")) {
      const first = pending.get(pid);
      pending.delete(pid);
      if (!first) return;
      call = first + call.slice(call.indexOf(" resumed>") + " resumed>".length);
    }
    const event = /^(\w+)\((.*)\)\s+=\s+(.*)$/.exec(call);
    if (!event) return;
    const [, syscall = "", args = "", result = ""] = event;
    const cwd = workingDirectories.get(pid) ?? root;
    if (/^(clone3?|v?fork)$/.test(syscall) && /^[1-9]\d*$/.test(result)) {
      workingDirectories.set(Number(result), cwd);
      return;
    }
    if (syscall === "fchdir" && result === "0") {
      const fdPath = /<((?:\\x[\da-f]{2})+)>/i.exec(args)?.[1];
      if (fdPath) workingDirectories.set(pid, decode(fdPath));
      return;
    }
    const operands = [...args.matchAll(FILE_ARGUMENT)];
    if (syscall === "chdir" && result === "0") {
      const path = operands[0]?.[2];
      if (path) workingDirectories.set(pid, resolve(cwd, decode(path)));
      return;
    }
    if (
      blocked.size >= 21 ||
      !/^-1 (?:EACCES|EPERM|EXDEV)\b/.test(result) ||
      (OPEN.test(syscall) && !WRITE_FLAGS.test(args))
    )
      return;

    // The first argument of symlink() names what the link points to, not the write destination.
    for (const [, base, encoded] of syscall.startsWith("symlink")
      ? operands.slice(1)
      : operands) {
      if (!encoded) continue;
      const path = resolve(base ? decode(base) : cwd, decode(encoded));
      const within = relative(root, path);
      if (
        within &&
        !isAbsolute(within) &&
        within !== ".." &&
        !within.startsWith(`..${sep}`)
      )
        blocked.add(within);
    }
  }

  return {
    args: [
      "-f",
      "-qq",
      "-y",
      "-xx",
      "-s",
      "4096",
      "-e",
      `trace=${PATH_SYSCALLS.map((name) => `?${name}`).join(",")}`,
      "-o",
      "|/bin/cat >&3",
      "--",
      "/usr/bin/python3",
      "-I",
      "-S",
      resolve(import.meta.dir, "project-shell-lock.py"),
      root,
      JSON.stringify(directories),
      command,
    ],
    add(data: Buffer) {
      const lines = (chunk + data.toString("utf8")).split("\n");
      chunk = (lines.pop() ?? "").slice(0, 32_768);
      for (const entry of lines) line(entry);
    },
    paths() {
      if (chunk) line(chunk);
      return [...blocked];
    },
  };
}
