import { expect, test } from "bun:test";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  BLENDER_TOOLS,
  type BlenderConfig,
  blenderSchemas,
  createBlenderAdapter,
  ownedScenePath,
  sceneProgram,
} from "../src/plugins/blender-local";
import { catalogueEntry, classifyTool } from "../src/plugins/catalogue";

const minimal = {
  title: "Fixture",
  objects: [
    {
      name: "Cube",
      shape: "cube",
      location: [0, 0, 0],
      scale: [1, 1, 1],
      color: [0.1, 0.5, 0.2, 1],
    },
  ],
  camera: { location: [5, -7, 4], target: [0, 0, 0] },
};

test("camera vectors and material colors expose one item schema with a fixed length", () => {
  const tool = BLENDER_TOOLS.find((entry) => entry.name === "create_scene")!;
  expect(tool.inputSchema).toMatchObject({
    properties: {
      camera: { properties: { location: {
        type: "array", minItems: 3, maxItems: 3, items: { type: "number" },
      } } },
      objects: { items: { properties: { color: {
        type: "array", minItems: 4, maxItems: 4, items: { type: "number" },
      } } } },
    },
  });
  expect(blenderSchemas.create_scene.safeParse({
    ...minimal, camera: { ...minimal.camera, location: [1, 2] },
  }).success).toBe(false);
});

test("Blender write tools remain approval-gated and arbitrary Python is not offered", () => {
  const entry = catalogueEntry("blender-local");
  expect(entry).toBeDefined();
  expect(classifyTool(entry, "create_scene", true)).toBe("write");
  expect(classifyTool(entry, "render_preview", true)).toBe("write");
  expect(classifyTool(entry, "render_animation", true)).toBe("write");
  expect(classifyTool(entry, "inspect_scene", true)).toBe("read");
  expect(
    blenderSchemas.create_scene.safeParse({ ...minimal, code: "import os" })
      .success,
  ).toBe(false);
  expect(
    blenderSchemas.inspect_scene.safeParse({ sceneId: "../outside.blend" })
      .success,
  ).toBe(false);
  expect(
    blenderSchemas.create_scene.safeParse({
      ...minimal,
      objects: Array(33).fill(minimal.objects[0]),
    }).success,
  ).toBe(false);
});

test("Blender owner gate rejects other bots/users before touching the backend", async () => {
  let called = false;
  const config: BlenderConfig = {
    ownerId: "owner",

    blenderPath: "",
    workspace: "",
  };
  const adapter = createBlenderAdapter(config, {
    async create() {
      called = true;
    },
    async execute() {
      called = true;
    },
  });
  expect(
    (
      await adapter.call(
        { actorId: "other", botId: "openduet" },
        "create_scene",
        minimal,
      )
    ).isError,
  ).toBe(true);
  expect(
    (
      await adapter.call(
        { actorId: "owner", botId: "your-agent" },
        "create_scene",
        minimal,
      )
    ).isError,
  ).toBe(true);
  expect(
    (
      await adapter.call(
        { actorId: "owner", botId: "openduet" },
        "execute_blender_code_for_cli",
        {},
      )
    ).isError,
  ).toBe(true);
  expect(called).toBe(false);
});

test("Blender scene creates uniquely; inspect resolves only owned scene IDs", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "openduet-blender-test-"));
  const config: BlenderConfig = {
    ownerId: "owner",

    blenderPath: "",
    workspace,
  };
  const calls: string[] = [];
  const adapter = createBlenderAdapter(config, {
    async create(path) {
      calls.push(path);
      await writeFile(path, "fixture".repeat(100));
    },
    async execute(path) {
      calls.push(path);
      return { camera: "Motion Camera" };
    },
  });
  const owner = { actorId: "owner", botId: "openduet" };
  try {
    const created = await adapter.call(owner, "create_scene", minimal);
    expect(created.isError).toBe(false);
    const value = JSON.parse(created.text);
    const inspected = await adapter.call(owner, "inspect_scene", {
      sceneId: value.sceneId,
    });
    expect(inspected.isError).toBe(false);
    expect(calls[0]).toBe(calls[1]);
    const other = createBlenderAdapter(
      { ...config, ownerId: "other" },
      {
        async create() {},
        async execute() {
          throw new Error("Must not execute");
        },
      },
    );
    expect(
      (
        await other.call(
          { actorId: "other", botId: "openduet" },
          "inspect_scene",
          { sceneId: value.sceneId },
        )
      ).isError,
    ).toBe(true);
    expect(
      (
        await adapter.call(owner, "create_scene", {
          ...minimal,
          frames: 1,
          cameraKeyframes: [{ frame: 2, ...minimal.camera }],
        })
      ).isError,
    ).toBe(true);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test("Blender rejects a symlink workspace before executing any code", async () => {
  const temp = await mkdtemp(join(tmpdir(), "openduet-blender-links-"));
  try {
    await symlink(
      temp,
      join(temp, "escape"),
      process.platform === "win32" ? "junction" : "dir",
    );
    await expect(
      ownedScenePath(
        {
          ownerId: "owner",

          blenderPath: "",
          workspace: join(temp, "escape"),
        },
        crypto.randomUUID(),
        true,
      ),
    ).rejects.toThrow();
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
});

test("Blender names are inert JSON payload, not Python interpolation", () => {
  const input = blenderSchemas.create_scene.parse({
    ...minimal,
    title: "x'); __import__('os').system('bad') #",
  });
  const code = sceneProgram(input, "C:\\owned\\scene.blend");
  expect(code).toContain("json.loads(");
  expect(code).toContain("scene['openduet_title'] = p['title']");
});
