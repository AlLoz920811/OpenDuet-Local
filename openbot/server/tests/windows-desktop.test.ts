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

test("a single approved focus waits for native control, checks the window again and switches only once", async () => {
  const entry = {
    id: 123,
    pid: 321,
    exe: "notepad.exe",
    title: "Ficha",
    foreground: false,
    rect: [0, 0, 500, 500] as [number, number, number, number],
  };
  const calls: string[] = [];
  let state = "user";
  const adapter = createWindowsDesktopAdapter("owner", {
    windows: async () => [{ ...entry }],
    call: async (name) => {
      calls.push(name);
      if (name === "ControlStatus") {
        const snapshot = { state, wait_seconds: 0 };
        if (state === "user") state = "ready";
        return { text: JSON.stringify(snapshot) };
      }
      if (name === "App") entry.foreground = true;
      return {
        text:
          name === "Snapshot"
            ? 'UI Tree:\nwindow "Ficha"\n(100,120) edit "nota"'
            : "ok",
      };
    },
    close: async () => {},
  });
  const args = { windowId: 123 };
  const connection = { actorId: "owner", botId: "openduet" };
  expect((await adapter.call(connection, "focus_window", args)).isError).toBe(
    false,
  );
  expect(calls).toEqual(["ControlStatus", "ControlStatus", "App", "Snapshot"]);
  calls.length = 0;
  state = "takeover_pending";
  expect((await adapter.call(connection, "focus_window", args)).isError).toBe(
    true,
  );
  expect(calls).toEqual(["ControlStatus"]);
});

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
test("Word, Excel, Chrome and VS Code accept input in the observed window only", async () => {
  for (const [app, executable, className, args] of [
    ["word", "WINWORD.EXE", "OpusApp", ["/w"]],
    ["excel", "EXCEL.EXE", "XLMAIN", ["/x"]],
    [
      "chrome",
      "chrome.exe",
      "Chrome_WidgetWin_1",
      ["--new-window", "about:blank"],
    ],
    ["vscode", "Code.exe", "Chrome_WidgetWin_1", ["--new-window"]],
  ] as const) {
    const oldWindow = {
      id: 1,
      pid: 51,
      exe: executable,
      title: "Ventana anterior",
      className,
      foreground: false,
      rect: [0, 0, 600, 400] as [number, number, number, number],
    };
    const newWindow = {
      ...oldWindow,
      id: 2,
      pid: 52,
      title: "Ventana nueva",
      foreground: true,
    };
    const calls: { name: string; args: Record<string, unknown> }[] = [];
    const path = `C:\\Program Files\\Example\\${executable}`;
    const adapter = createWindowsDesktopAdapter(
      "owner",
      {
        async windows() {
          return calls.length
            ? [
                oldWindow,
                newWindow,
                { ...newWindow, id: 3, exe: "unknown.exe" },
                { ...newWindow, id: 4, className: "#32770" },
              ]
            : [oldWindow];
        },
        async call(name, args) {
          calls.push({ name, args });
          return {
            text:
              name === "Snapshot"
                ? 'UI Tree:\nwindow "Ventana nueva"\n(100,120) edit "Prueba"'
                : "Action sent",
          };
        },
        async close() {},
      },
      Date.now,
      async (requested) => (requested === app ? path : undefined),
    );
    const connection = { actorId: "owner", botId: "openduet" };
    expect(
      (await adapter.call(connection, "open_app", { app, args: ["override"] }))
        .isError,
    ).toBe(true);
    expect(calls).toEqual([]);
    const opened = await adapter.call(connection, "open_app", { app });
    expect(opened.isError).toBe(false);
    expect(JSON.parse(opened.text)).toMatchObject({
      app,
      launched: true,
      windows: [newWindow],
    });
    const listed = await adapter.call(connection, "list_windows", { app });
    expect(JSON.parse(listed.text).windows).toEqual([oldWindow, newWindow]);
    expect(
      (await adapter.call(connection, "snapshot", { windowId: 3 })).isError,
    ).toBe(true);
    expect(
      (await adapter.call(connection, "snapshot", { windowId: 4 })).isError,
    ).toBe(true);
    const observed = await adapter.call(connection, "snapshot", {
      windowId: 2,
    });
    expect(observed.isError).toBe(false);
    let snapshotId = JSON.parse(observed.text).snapshotId;
    for (const [tool, input] of [
      ["click", { x: 100, y: 120 }],
      ["type_text", { x: 100, y: 120, text: "Prueba" }],
      ["press_key", { key: "end" }],
    ] as const) {
      const action = await adapter.call(connection, tool, {
        ...input,
        windowId: 2,
        snapshotId,
      });
      expect(action.isError).toBe(false);
      const next = JSON.parse(action.text).snapshotId;
      expect(next).not.toBe(snapshotId);
      snapshotId = next;
    }
    expect(calls.filter(({ name }) => name !== "Snapshot")).toEqual([
      {
        name: "App",
        args: { mode: "launch_executable", executable: path, args },
      },
      { name: "Click", args: { loc: [100, 120], button: "left", clicks: 1 } },
      {
        name: "Type",
        args: {
          loc: [100, 120],
          text: "Prueba",
          clear: false,
          press_enter: false,
        },
      },
      { name: "Shortcut", args: { shortcut: "end" } },
    ]);
  }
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

test("Word rechecks the exact click target when unrelated scroll controls disappear", async () => {
  const calls: string[] = [];
  const window = {
    id: 2,
    pid: 3,
    exe: "winword.exe",
    className: "OpusApp",
    title: "Document1 - Word",
    foreground: true,
    rect: [0, 0, 800, 600] as [number, number, number, number],
  };
  const adapter = createWindowsDesktopAdapter("owner", {
    async windows() {
      return [window];
    },
    async call(name) {
      calls.push(name);
      const tree =
        calls.length === 1
          ? '├── (240,180) document "Document1" [focused]\n└── pane "Vertical"'
          : '└── (240,180) document "Document1" [focused]';
      return {
        text:
          name === "Snapshot"
            ? `UI Tree:\nwindow "Document1 - Word"\n${tree}`
            : "Clicked",
      };
    },
    async close() {},
  });
  const connection = { actorId: "owner", botId: "openduet" };
  const before = await adapter.call(connection, "snapshot", { windowId: 2 });
  const result = await adapter.call(connection, "click", {
    windowId: 2,
    snapshotId: JSON.parse(before.text).snapshotId,
    x: 240,
    y: 180,
  });
  expect(JSON.parse(result.text).action).toBe("Clicked");
  expect(calls).toEqual(["Snapshot", "Snapshot", "Click", "Snapshot"]);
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
