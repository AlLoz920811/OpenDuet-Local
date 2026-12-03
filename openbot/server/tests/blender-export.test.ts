import { expect, test } from "bun:test";
import {
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  createBlenderAdapter,
  createLocalBlenderBackend,
  localBlenderConfig,
} from "../src/plugins/blender-local";
import {
  exportJobId,
  exportPaths,
  fileHash,
  processExport,
  readExportState,
  registerQueued,
  verifyExport,
} from "../src/plugins/blender-export";
import { serveBlenderExport } from "../src/plugins/blender-jobs";

test("a replay of one scene in the same turn has one export identity", () => {
  const id = exportJobId("owner", "thread", "turn", "scene");
  expect(id).toBe(exportJobId("owner", "thread", "turn", "scene"));
  expect(id).not.toBe(exportJobId("owner", "thread", "new turn", "scene"));
  expect(id).not.toBe(exportJobId("other", "thread", "turn", "scene"));
});

test("a different owner cannot open the status or video", async () => {
  for (const video of [false, true]) {
    const result = await serveBlenderExport(
      "another-owner",
      crypto.randomUUID(),
      crypto.randomUUID(),
      video,
      null,
    );
    expect(result.status).toBe(404);
  }
});

const installed = localBlenderConfig();
test.skipIf(!installed.blenderPath || !process.env.OPENDUET_BLENDER_FFMPEG)(
  "recover after losing the worker, reuse valid frames, repair corruption and reject mismatched media",
  async () => {
    const workspace = await mkdtemp(join(tmpdir(), "openduet-animation-test-"));
    const config = { ...installed, ownerId: "fixture", workspace };
    try {
      const adapter = createBlenderAdapter(
        config,
        createLocalBlenderBackend(config),
      );
      const owner = { actorId: config.ownerId, botId: "openduet" };
      const created = await adapter.call(owner, "create_scene", {
        title: "Isolated recovery test",
        width: 128,
        height: 128,
        fps: 12,
        frames: 9,
        objects: [
          {
            name: "Cube",
            shape: "cube",
            location: [0, 0, 0],
            scale: [1, 1, 1],
            color: [0.25, 0.5, 0.75, 1],
          },
        ],
        camera: { location: [3, -4, 3], target: [0, 0, 0] },
      });
      expect(created.isError).toBe(false);
      const { sceneId, blendPath } = JSON.parse(created.text);
      const job = {
        actorId: owner.actorId,
        botId: "openduet" as const,
        threadId: "fixture",
        sceneId,
        jobId: crypto.randomUUID(),
        fingerprint: await fileHash(blendPath),
      };
      await Promise.all([
        registerQueued(config, job),
        registerQueued(config, job),
      ]);
      const p = await exportPaths(config, sceneId, job.jobId);
      expect((await readExportState(p.state))?.phase).toBe("queued");
      const count = async () =>
        Object.keys((await readExportState(p.state))?.frames ?? {}).length;
      await expect(
        processExport(config, job, async () => (await count()) < 8),
      ).rejects.toThrow("LEASE_LOST");
      expect(await count()).toBe(8);
      const kept = join(p.work, "frame-0001.png"),
        damaged = join(p.work, "frame-0002.png");
      const savedTime = new Date(1600000000000);
      await utimes(kept, savedTime, savedTime);
      await writeFile(damaged, "broken");
      let checkedRecovery = false;
      const state = await processExport(config, job, async () => {
        if ((await count()) === 9 && !checkedRecovery) {
          expect((await stat(kept)).mtimeMs).toBe(savedTime.getTime());
          expect((await readFile(damaged)).subarray(1, 4).toString()).toBe(
            "PNG",
          );
          checkedRecovery = true;
        }
        return true;
      });
      expect(state.error).toBeUndefined();
      expect(state.phase).toBe("verified");
      expect(checkedRecovery).toBe(true);
      expect(state.verdict).toMatchObject({
        frames: 9,
        width: 128,
        height: 128,
        fps: 12,
        seconds: 0.75,
      });
      const videoMtime = (await stat(p.video)).mtimeMs;
      await registerQueued(config, job);
      const again = await processExport(config, job, async () => {
        throw Error("unexpected new render");
      });
      expect(again.verdict?.sha256).toBe(state.verdict?.sha256);
      expect((await stat(p.video)).mtimeMs).toBe(videoMtime);
      expect((await readdir(p.work)).filter((n) => n.endsWith(".mp4"))).toEqual(
        ["animacion.mp4"],
      );
      await expect(
        verifyExport(
          process.env.OPENDUET_BLENDER_FFMPEG!,
          p,
          p.video,
          { ...state.scene!, last: 10 },
          () => 15000,
        ),
      ).rejects.toThrow("comprobación");
    } finally {
      if (dirname(workspace) === tmpdir())
        await rm(workspace, { recursive: true, force: true });
    }
  },
  180000,
);
