import { expect, test } from "bun:test";
import { roleAllowsTool } from "../src/openduet/multiagent/runners";
import { catalogueEntry, classifyTool } from "../src/plugins/catalogue";
import { toolNameFor } from "../src/plugins/plugin-store/model";
import {
  allowedWindow,
  createWindowsDesktopAdapter,
  permittedKey,
  WINDOWS_TOOLS,
} from "../src/plugins/windows-desktop";

function fixture() {
  let time = 100000;
  let foreground = true;
  const calls: string[] = [];
  const window = {
    id: 123,
    pid: 321,
    exe: "CalculatorApp.exe",
    title: "Calculadora",
    foreground: true,
    rect: [0, 0, 500, 600] as [number, number, number, number],
  };
  const adapter = createWindowsDesktopAdapter(
    "owner",
    {
      async windows() {
        return [{ ...window, foreground }];
      },
      async call(name) {
        calls.push(name);
        return {
          text:
            name === "Snapshot"
              ? 'UI Tree:\nwindow "Calculadora"\n(100,100) button "Siete"\n(100,140) button "Igual"'
              : "Action sent",
        };
      },
      async close() {},
    },
    () => time,
  );
  const connection = { actorId: "owner", botId: "openduet" };
  const snapshot = async () =>
    JSON.parse(
      (await adapter.call(connection, "snapshot", { windowId: 123 })).text,
    );
  return {
    adapter,
    connection,
    snapshot,
    calls,
    advance: (ms = 600001) => {
      time += ms;
    },
    blur: () => {
      foreground = false;
    },
  };
}
test("desktop identity and exact bot scope are checked before native IO", async () => {
  const f = fixture();
  expect(
    (
      await f.adapter.call(
        { actorId: "other", botId: "openduet" },
        "open_app",
        { app: "calculator" },
      )
    ).isError,
  ).toBe(true);
  expect(
    (
      await f.adapter.call(
        { actorId: "owner", botId: "other" },
        "list_windows",
        {},
      )
    ).isError,
  ).toBe(true);
  expect(
    (await f.adapter.call(f.connection, "open_app", { app: "powershell" }))
      .isError,
  ).toBe(true);
  expect(f.calls).toEqual([]);
});
test("input consumes one observed snapshot and returns a new observation", async () => {
  const f = fixture();
  const before = await f.snapshot();
  const args = { windowId: 123, snapshotId: before.snapshotId, x: 100, y: 100 };
  const result = await f.adapter.call(f.connection, "click", args);
  expect(result.isError).toBe(false);
  expect(JSON.parse(result.text).snapshotId).not.toBe(before.snapshotId);
  expect((await f.adapter.call(f.connection, "click", args)).isError).toBe(
    true,
  );
  expect(f.calls).toEqual(["Snapshot", "Snapshot", "Click", "Snapshot"]);
});
test("expiry, changed focus and unobserved coordinates prevent native input", async () => {
  for (const change of ["expiry", "focus", "coordinates"]) {
    const f = fixture();
    const before = await f.snapshot();
    if (change === "expiry") f.advance();
    if (change === "focus") f.blur();
    const result = await f.adapter.call(f.connection, "click", {
      windowId: 123,
      snapshotId: before.snapshotId,
      x: change === "coordinates" ? 101 : 100,
      y: 100,
    });
    expect(result.isError).toBe(true);
    expect(f.calls).toEqual(["Snapshot"]);
  }
});
test("system shortcuts, command execution and save are not accepted", () => {
  for (const key of [
    "win+r",
    "Meta",
    "alt+tab",
    "ctrl+o",
    "ctrl+s",
    "ctrl+shift+esc",
    "f4",
    "a{enter}",
  ])
    expect(permittedKey(key)).toBe(false);
  for (const key of ["7", "*", "8", "enter", "escape"])
    expect(permittedKey(key)).toBe(true);
});
test("native mutations remain writes and only the visual specialist receives desktop tools", () => {
  const entry = catalogueEntry("windows-desktop");
  expect(entry).toBeDefined();
  expect(classifyTool(entry!, "press_key", true)).toBe("write");
  expect(classifyTool(entry!, "snapshot", true)).toBe("read");
  for (const tool of WINDOWS_TOOLS) {
    const ref = `windows-desktop/${tool.name}`;
    const name = toolNameFor(ref);
    expect(roleAllowsTool("visual", name, false, ref)).toBe(true);
    expect(roleAllowsTool("operator", name, false, ref)).toBe(false);
    expect(roleAllowsTool("productivity", name, true, ref)).toBe(false);
  }
});
test("native common file dialogs are excluded regardless of their language", () => {
  expect(
    allowedWindow({
      id: 1,
      pid: 2,
      exe: "notepad.exe",
      title: "Abrir",
      className: "#32770",
      foreground: true,
      rect: [0, 0, 600, 600],
    }),
  ).toBe(false);
});
test("an approval delay uses a fresh matching tree before sending input", async () => {
  const f = fixture();
  const before = await f.snapshot();
  f.advance(61000);
  expect(
    (
      await f.adapter.call(f.connection, "press_key", {
        windowId: 123,
        snapshotId: before.snapshotId,
        key: "7",
      })
    ).isError,
  ).toBe(false);
  expect(f.calls).toEqual(["Snapshot", "Snapshot", "Shortcut", "Snapshot"]);
});
test("a changed UI returns a new observation without sending the old action", async () => {
  const calls: string[] = [];
  const window = {
    id: 123,
    pid: 321,
    exe: "CalculatorApp.exe",
    title: "Calculadora",
    foreground: true,
    rect: [0, 0, 500, 600] as [number, number, number, number],
  };
  const adapter = createWindowsDesktopAdapter("owner", {
    async windows() {
      return [window];
    },
    async call(name) {
      calls.push(name);
      return {
        text: `UI Tree:\nwindow "Calculadora"\n(100,100) button "${calls.length === 1 ? "Siete" : "Nueva vista"}"`,
      };
    },
    async close() {},
  });
  const connection = { actorId: "owner", botId: "openduet" };
  const before = JSON.parse(
    (await adapter.call(connection, "snapshot", { windowId: 123 })).text,
  );
  const result = await adapter.call(connection, "click", {
    windowId: 123,
    snapshotId: before.snapshotId,
    x: 100,
    y: 100,
  });
  expect(result.isError).toBe(false);
  expect(JSON.parse(result.text).actionSkipped).toBe(true);
  expect(JSON.parse(result.text).snapshotId).not.toBe(before.snapshotId);
  expect(calls).toEqual(["Snapshot", "Snapshot"]);
});
test("a bounded key sequence observes each step and consumes its approval snapshot", async () => {
  const f = fixture();
  const before = await f.snapshot();
  const args = {
    windowId: 123,
    snapshotId: before.snapshotId,
    keys: ["7", "*", "8", "enter"],
  };
  const result = await f.adapter.call(f.connection, "press_keys", args);
  expect(result.isError).toBe(false);
  expect(JSON.parse(result.text).confirmedKeys).toBe(4);
  expect(f.calls.filter((name) => name === "Shortcut")).toHaveLength(4);
  expect(f.calls.filter((name) => name === "Snapshot")).toHaveLength(6);
  expect((await f.adapter.call(f.connection, "press_keys", args)).isError).toBe(
    true,
  );
});
test("one forbidden key rejects the entire sequence before input", async () => {
  const f = fixture();
  const before = await f.snapshot();
  expect(
    (
      await f.adapter.call(f.connection, "press_keys", {
        windowId: 123,
        snapshotId: before.snapshotId,
        keys: ["7", "win+r"],
      })
    ).isError,
  ).toBe(true);
  expect(f.calls).toEqual(["Snapshot"]);
});

function windowTreeFixture(trees: string[]) {
  let captured = 0;
  const calls: string[] = [];
  const window = {
    id: 123,
    pid: 321,
    exe: "notepad.exe",
    title: "Prueba - Bloc de notas",
    foreground: true,
    rect: [0, 0, 500, 600] as [number, number, number, number],
  };
  const connection = { actorId: "owner", botId: "openduet" };
  const adapter = createWindowsDesktopAdapter("owner", {
    async windows() {
      return [window];
    },
    async call(name) {
      calls.push(name);
      return {
        text:
          name === "Snapshot"
            ? JSON.stringify([
                "Focused Window: Prueba - Bloc de notas\nUI Tree:\n" +
                  trees[Math.min(captured++, trees.length - 1)],
              ])
            : "Action sent",
      };
    },
    async close() {},
  });
  return { adapter, connection, calls };
}

test("regional snapshots return only the exact application branch and reject foreign coordinates", async () => {
  // Same hierarchy and connectors as windows-mcp 0.8.8's semantic renderer.
  const f = windowTreeFixture([
    [
      "desktop",
      '    ├── window "Correo"',
      '    │   └── (150,150) edit "Contenido privado anterior"',
      '    ├── window "Prueba - Bloc de notas"',
      '    │   └── (100,100) edit "Texto de prueba" [value:"Primera línea',
      'Segunda línea"]',
      '    └── window "Navegador"',
      '        └── (200,200) edit "Contenido privado posterior"',
    ].join("\n"),
  ]);
  const result = await f.adapter.call(f.connection, "snapshot", {
    windowId: 123,
  });
  expect(result.isError).toBe(false);
  const snapshot = JSON.parse(result.text);
  expect(snapshot.text).toBe(
    'UI Tree:\nwindow "Prueba - Bloc de notas"\n└── (100,100) edit "Texto de prueba" [value:"Primera línea\nSegunda línea"]',
  );
  expect(result.text).not.toContain("Contenido privado");
  expect(
    (
      await f.adapter.call(f.connection, "click", {
        windowId: 123,
        snapshotId: snapshot.snapshotId,
        x: 200,
        y: 200,
      })
    ).isError,
  ).toBe(true);
  expect(f.calls).toEqual(["Snapshot"]);
});

test("missing, partial and ambiguous window captions fail without exposing another branch", async () => {
  for (const tree of [
    'desktop\n    └── window "Otra ventana"\n        └── (100,100) edit "Privado"',
    'desktop\n    └── window "Prueba - Bloc de notas adicional"\n        └── (100,100) edit "Privado"',
    [
      "desktop",
      '    ├── window "Prueba - Bloc de notas"',
      '    │   └── (100,100) edit "Privado"',
      '    └── window "Prueba - Bloc de notas"',
      '        └── (200,200) edit "Privado"',
    ].join("\n"),
  ]) {
    const f = windowTreeFixture([tree]);
    const result = await f.adapter.call(f.connection, "snapshot", {
      windowId: 123,
    });
    expect(result.isError).toBe(true);
    expect(result.text).toContain("única ventana");
    expect(result.text).not.toContain("Privado");
    expect(f.calls).toEqual(["Snapshot"]);
  }
});

test("changes to overlapping windows do not invalidate an unchanged target branch", async () => {
  const f = windowTreeFixture([
    [
      "desktop",
      '    ├── window "Prueba - Bloc de notas"',
      '    │   └── (100,100) edit "Texto de prueba"',
      '    └── window "Navegador"',
      '        └── (200,200) edit "Otro contenido"',
    ].join("\n"),
    [
      "desktop",
      '    └── window "Prueba - Bloc de notas"',
      '        └── (100,100) edit "Texto de prueba"',
    ].join("\n"),
  ]);
  const before = JSON.parse(
    (await f.adapter.call(f.connection, "snapshot", { windowId: 123 })).text,
  );
  const result = await f.adapter.call(f.connection, "type_text", {
    windowId: 123,
    snapshotId: before.snapshotId,
    x: 100,
    y: 100,
    text: "Prueba",
  });
  expect(result.isError).toBe(false);
  expect(JSON.parse(result.text).actionSkipped).toBeUndefined();
  expect(f.calls).toEqual(["Snapshot", "Snapshot", "Type", "Snapshot"]);
});
