import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createShell } from "../src/shell";

test.skipIf(process.platform !== "linux" || !existsSync("/usr/bin/strace"))(
  "Bash redirects and Python writes respect the kernel scope, including dynamically chosen destinations",
  async () => {
    const workspace = await mkdtemp(join(tmpdir(), "project-shell-"));
    try {
      await mkdir(join(workspace, "repo/src"), { recursive: true });
      await mkdir(join(workspace, "repo/private"));
      const target = join(workspace, "repo/src/code.ts");
      const privateFile = join(workspace, "repo/private/code.ts");
      await writeFile(target, "original\n");
      await writeFile(privateFile, "untouched\n");
      const shell = createShell(workspace);
      const run = (command: string, projectWriteDirectories: string[]) =>
        shell.run({ command, projectWriteDirectories, timeoutMs: 10_000 });

      const read = await run("cd repo/src && cat code.ts", []);
      expect(read.stdout).toBe("original\n");
      expect(read.exitCode).toBe(0);

      const redirect = await run(
        'cd repo/src; name=code; printf changed > "$name.ts"; true',
        [],
      );
      expect(redirect.projectWritePaths).toEqual(["repo/src/code.ts"]);
      expect(await readFile(target, "utf8")).toBe("original\n");

      const child = await run(
        'cd repo/src && python3 -c \'from pathlib import Path; Path("code" + ".ts").write_text("changed")\'',
        [],
      );
      expect(child.projectWritePaths).toEqual(["repo/src/code.ts"]);
      expect(await readFile(target, "utf8")).toBe("original\n");

      const allowed = await run(
        "cd repo/src && sed -i s/original/edited/ code.ts",
        ["repo/src"],
      );
      expect(allowed.exitCode).toBe(0);
      expect(await readFile(target, "utf8")).toBe("edited\n");

      const sibling = await run(
        'cd repo/src; folder=private; printf changed > ../"$folder"/code.ts',
        ["repo/src"],
      );
      expect(sibling.projectWritePaths).toEqual(["repo/private/code.ts"]);
      expect(await readFile(privateFile, "utf8")).toBe("untouched\n");
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  },
);
