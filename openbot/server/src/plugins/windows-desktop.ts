import { stat } from "node:fs/promises";
import { dirname, join, win32 } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { z } from "zod";
import { type McpCallResult, type McpTool, resultText } from "./mcp";

const systemApps = {
  calculator: "calc.exe",
  notepad: "notepad.exe",
  paint: "mspaint.exe",
} as const;
const installedApps = {
  word: {
    executable: "WINWORD.EXE",
    folders: ["Microsoft Office\\root\\Office16", "Microsoft Office\\Office16"],
    windowClass: "OpusApp",
    args: ["/w"],
  },
  excel: {
    executable: "EXCEL.EXE",
    folders: ["Microsoft Office\\root\\Office16", "Microsoft Office\\Office16"],
    windowClass: "XLMAIN",
    args: ["/x"],
  },
  chrome: {
    executable: "chrome.exe",
    folders: ["Google\\Chrome\\Application"],
    windowClass: "Chrome_WidgetWin_1",
    args: ["--new-window", "about:blank"],
  },
  vscode: {
    executable: "Code.exe",
    folders: ["Microsoft VS Code", "Programs\\Microsoft VS Code"],
    windowClass: "Chrome_WidgetWin_1",
    args: ["--new-window"],
  },
} as const;
const appSchema = z.enum([
  "calculator",
  "notepad",
  "paint",
  "word",
  "excel",
  "chrome",
  "vscode",
]);
type InstalledApp = keyof typeof installedApps;

function isInstalledApp(app: z.infer<typeof appSchema>): app is InstalledApp {
  return Object.hasOwn(installedApps, app);
}

async function findInstalledExecutable(app: InstalledApp) {
  const { executable, folders } = installedApps[app];
  const roots = new Set([
    process.env.ProgramW6432,
    process.env.ProgramFiles,
    process.env["ProgramFiles(x86)"],
    process.env.LOCALAPPDATA,
  ]);
  for (const root of roots) {
    if (!root || !/^[a-z]:[\\/]/i.test(root)) continue;
    for (const folder of folders) {
      const path = win32.join(root, folder, executable);
      if ((await stat(path).catch(() => undefined))?.isFile()) return path;
    }
  }
}
const windowSchema = z.object({
  id: z.number().int().positive(),
  pid: z.number().int().positive(),
  hostPid: z.number().int().positive().optional(),
  exe: z.string(),
  title: z.string(),
  className: z.string().optional(),
  foreground: z.boolean(),
  rect: z.tuple([z.number(), z.number(), z.number(), z.number()]),
  region: z.tuple([z.number(), z.number(), z.number(), z.number()]).optional(),
});
type Window = z.infer<typeof windowSchema>;
const target = { windowId: z.number().int().positive() };
const observed = { ...target, snapshotId: z.string().uuid() };
const point = { x: z.number().int(), y: z.number().int() };
const schemas = {
  list_windows: z.strictObject({ app: appSchema.optional() }),
  open_app: z.strictObject({ app: appSchema }),
  focus_window: z.strictObject(target),
  snapshot: z.strictObject(target),
  click: z.strictObject({ ...observed, ...point }),
  type_text: z.strictObject({
    ...observed,
    ...point,
    text: z.string().min(1).max(4000),
  }),
  press_key: z.strictObject({ ...observed, key: z.string().min(1).max(40) }),
  press_keys: z.strictObject({
    ...observed,
    keys: z.array(z.string().min(1).max(40)).min(1).max(16),
  }),
  scroll: z.strictObject({
    ...observed,
    ...point,
    direction: z.enum(["up", "down", "left", "right"]),
    amount: z.number().int().min(1).max(5),
  }),
};
const descriptions: Record<keyof typeof schemas, string> = {
  list_windows:
    "Lista ventanas reales de Windows, opcionalmente de una sola aplicación autorizada.",
  open_app:
    "Abre una app de Windows por ID: calculator, notepad, paint, word, excel, chrome o vscode. Confirma la ventana con windows o list_windows antes de observarla. No admite comandos, rutas, archivos ni URLs.",
  focus_window:
    "Activa la ventana exacta y lee su árbol de accesibilidad en la misma operación. Para una inspección usa el título, texto y hora de este recibo.",
  snapshot:
    "Observa la ventana Windows activa autorizada. Devuelve árbol de accesibilidad con coordenadas de pantalla y snapshotId. Lee el resultado antes de actuar. Cada entrada revalida el árbol inmediatamente y se omite si cambió.",
  click:
    "Un clic dentro de la ventana recién observada, en las coordenadas exactas del árbol. Consume snapshotId y devuelve observación nueva.",
  type_text:
    "Escribe texto literal en el campo observado indicado por coordenadas. No envía Enter ni guarda archivos. Consume snapshotId y devuelve observación nueva.",
  press_key:
    "Pulsa una tecla permitida en la ventana observada. Ejemplos: 7, *, 8, enter, escape, tab. No admite Win, terminales ni cambio de app. Consume snapshotId y devuelve observación nueva.",
  press_keys:
    "Envía una secuencia breve y determinista de hasta 16 teclas permitidas (ejemplo Calculadora: [7,*,8,enter], como strings). Revalida la interfaz antes y comprueba ventana y foco después de cada tecla. Reduce llamadas al modelo; no permite atajos de sistema. Consume snapshotId. Una secuencia incompleta nunca debe repetirse automáticamente.",
  scroll:
    "Desplaza la ventana observada desde un punto de su contenido y devuelve observación nueva.",
};
export const WINDOWS_TOOLS: McpTool[] = Object.entries(schemas).map(
  ([name, schema]) => ({
    name,
    description: descriptions[name as keyof typeof schemas],
    inputSchema: z.toJSONSchema(schema),
  }),
);
export const WINDOWS_READ_TOOLS = ["list_windows", "snapshot"];
export const WINDOWS_WRITE_TOOLS = Object.keys(schemas).filter(
  (n) => !WINDOWS_READ_TOOLS.includes(n),
);
export const listNeedsCredential = false;
export async function listTools() {
  return WINDOWS_TOOLS.map((t) => ({ ...t }));
}

const interactiveExecutables = {
  calculator: ["calculatorapp.exe", "calculator.exe", "calc.exe"],
  notepad: ["notepad.exe"],
  paint: ["mspaint.exe"],
};
const allowedExecutables = new Set(
  Object.values(interactiveExecutables).flat(),
);
function isAppWindow(window: Window, app: z.infer<typeof appSchema>) {
  if (!allowedWindow(window)) return false;
  const executable = window.exe.toLowerCase();
  return isInstalledApp(app)
    ? executable === installedApps[app].executable.toLowerCase()
    : interactiveExecutables[app].includes(executable);
}

const installedWindowClasses = new Map(
  Object.values(installedApps).map(({ executable, windowClass }) => [
    executable.toLowerCase(),
    windowClass,
  ]),
);
const blockedWindowTitle =
  /sign.?in|iniciar sesi[oó]n|password|contrase[nñ]a|guardar como|save as|abrir archivo|open file/i;
export function allowedWindow(window: Window) {
  const executable = window.exe.toLowerCase();
  const windowClass = installedWindowClasses.get(executable);
  return (
    (windowClass
      ? window.className === windowClass
      : allowedExecutables.has(executable)) &&
    Boolean(window.title.trim()) &&
    window.className !== "#32770" &&
    !blockedWindowTitle.test(window.title)
  );
}
export function permittedKey(key: string) {
  return /^(?:[a-z0-9]|[+*/%=.,-]|enter|escape|tab|backspace|delete|left|right|up|down|home|end|ctrl\+(?:a|c|z|y)|shift\+(?:left|right|up|down|home|end))$/i.test(
    key,
  );
}
const nativeKey = (key: string) => (key === "+" ? "ADD" : key);
type Backend = {
  windows(): Promise<Window[]>;
  call(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ text: string; isError?: boolean }>;
  close(): Promise<void>;
};
type Observation = {
  id: string;
  actor: string;
  bot: string;
  window: Window;
  at: number;
  text: string;
};
function observedControls(text: string, point?: { x: number; y: number }) {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.replace(/^[\s│├└─]+/u, ""));
  return lines.filter((line) =>
    point
      ? line.startsWith(`(${point.x},${point.y}) `)
      : /\[focused\](?:\s|$)/.test(line),
  );
}

function sameInputTarget(
  before: string,
  after: string,
  point?: { x: number; y: number },
) {
  if (before === after) return true;
  const previous = observedControls(before, point);
  const current = observedControls(after, point);
  return (
    previous.length === 1 && current.length === 1 && previous[0] === current[0]
  );
}
function desktopTree(raw: string, title: string) {
  let text = raw;
  try {
    const parsed = JSON.parse(raw);
    if (
      Array.isArray(parsed) &&
      parsed.every((part) => typeof part === "string")
    )
      text = parsed.join("\n");
  } catch {
    /* A plain MCP text block needs no decoding. */
  }
  const start = text.indexOf("UI Tree:");
  if (start < 0)
    throw new Error(
      "Windows MCP no devolvió un árbol de accesibilidad verificable.",
    );
  // Snapshot.region clips geometry, but Windows MCP still traverses overlapping
  // windows. Keep only the exact window branch; never return their contents or
  // accept their coordinates as targets. Its text format has no HWND, so an
  // absent or duplicate caption must fail closed.
  const lines = text.slice(start + "UI Tree:".length).split(/\r?\n/);
  const headers = lines.flatMap((line, index) => {
    const match = /^([ │]*)([├└]── )?window "(.*)"\s*$/u.exec(line);
    return match
      ? [
          {
            index,
            prefix: match[1].length,
            semantic: Boolean(match[2]),
            title: match[3],
          },
        ]
      : [];
  });
  const matches = headers.filter((entry) => entry.title === title);
  if (/[\r\n]/.test(title) || matches.length !== 1)
    throw new Error(
      "El árbol no identifica una única ventana con el título esperado. Observa de nuevo.",
    );
  const selected = matches[0];
  const nextHeader = headers.find((entry) => entry.index > selected.index);
  const children = lines.slice(selected.index + 1, nextHeader?.index);
  // Normalize the outer connector: an unrelated window appearing or vanishing
  // can change ├── to └── without changing the inspected application at all.
  const branch = selected.semantic
    ? children.map((line) => {
        if (!line.trim()) return "";
        const prefixLength = selected.prefix + 4;
        // UIA names and values can contain unindented continuation lines.
        if (!/^[ │]*$/u.test(line.slice(0, prefixLength))) return line;
        return line.slice(prefixLength);
      })
    : children;
  return `UI Tree:\nwindow "${title}"\n${branch.join("\n").trimEnd()}`;
}
export function createWindowsDesktopAdapter(
  ownerId: string,
  backend: Backend,
  now = Date.now,
  findExecutable = findInstalledExecutable,
) {
  let observation: Observation | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  const getWindow = async (id: number) => {
    const matches = (await backend.windows()).filter(
      (w) => w.id === id && allowedWindow(w),
    );
    if (matches.length !== 1)
      throw new Error(
        "Ventana ausente o fuera del alcance autorizado. Lista las ventanas de nuevo.",
      );
    return matches[0];
  };
  const requireForeground = (w: Window) => {
    if (!w.foreground)
      throw new Error(
        "La ventana perdió el foco. Actívala y observa de nuevo antes de actuar.",
      );
  };
  const observe = async (w: Window, actor: string, bot: string) => {
    observation = undefined;
    requireForeground(w);
    const result = await backend.call("Snapshot", {
      use_vision: false,
      use_dom: false,
      use_annotation: false,
      region: w.region ?? w.rect,
    });
    if (
      result.isError ||
      /error capturing|no elements found/i.test(result.text)
    )
      throw new Error("No se pudo observar la ventana de Windows.");
    const after = await getWindow(w.id);
    requireForeground(after);
    if (
      JSON.stringify(after.rect) !== JSON.stringify(w.rect) ||
      after.title !== w.title ||
      after.pid !== w.pid
    )
      throw new Error(
        "La ventana cambió durante la observación. Observa de nuevo.",
      );
    const tree = desktopTree(result.text, after.title);
    const text = tree.slice(0, 14000);
    observation = {
      id: crypto.randomUUID(),
      actor,
      bot,
      window: after,
      at: now(),
      text,
    };
    return {
      snapshotId: observation.id,
      window: after,
      observedAt: new Date(now()).toISOString(),
      text,
      truncated: tree.length > text.length,
    };
  };
  const run = async (
    connection: { actorId?: string; botId?: string },
    name: string,
    raw: Record<string, unknown>,
  ) => {
    if (
      !ownerId ||
      connection.actorId !== ownerId ||
      connection.botId !== "openduet"
    )
      throw new Error(
        "Windows local requiere el propietario y el agente OpenDuet autorizados.",
      );
    const schema = schemas[name as keyof typeof schemas];
    if (!schema) throw new Error("Herramienta Windows desconocida.");
    const args = schema.parse(raw) as Record<string, unknown>;
    if (name === "list_windows") {
      const app = appSchema.optional().parse(args.app);
      return {
        apps: appSchema.options,
        windows: (await backend.windows()).filter((window) =>
          app ? isAppWindow(window, app) : allowedWindow(window),
        ),
      };
    }
    if (name === "open_app") {
      observation = undefined;
      const app = appSchema.parse(args.app);
      const installed = isInstalledApp(app);
      const executable = installed
        ? await findExecutable(app)
        : win32.join(
            process.env.SystemRoot ?? "C:\\Windows",
            "System32",
            systemApps[app],
          );
      if (!executable)
        throw new Error(
          `No se encontró ${app} en sus carpetas de instalación habituales.`,
        );
      const before = installed
        ? new Set((await backend.windows()).map((window) => window.id))
        : undefined;
      const result = await backend.call("App", {
        mode: "launch_executable",
        executable,
        ...(installed ? { args: installedApps[app].args } : {}),
      });
      if (result.isError) throw new Error(result.text);
      if (before) {
        for (let attempt = 0; attempt < 24; attempt++) {
          const windows = (await backend.windows()).filter(
            (window) => !before.has(window.id) && isAppWindow(window, app),
          );
          if (windows.length) return { app, launched: true, windows };
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
        return {
          app,
          launched: true,
          windows: [],
          next: "Windows aceptó el lanzamiento. No se confirmó una ventana nueva; consulta list_windows para esta app antes de reintentar.",
        };
      }
      return {
        action: result.text,
        apps: appSchema.options,
        windows: (await backend.windows()).filter(allowedWindow),
        next: "Si aún no aparece, lista ventanas. Activa la ventana para obtener su observación.",
      };
    }
    let w = await getWindow(Number(args.windowId));
    // ControlStatus is the native controller's read-only ownership check. Keep
    // a recent click on the approval button from consuming the one focus attempt.
    if (name === "focus_window") {
      const deadline = performance.now() + 12_000;
      for (;;) {
        const status = await backend.call("ControlStatus", {});
        const owner = status.isError
          ? undefined
          : z
              .object({
                state: z.string(),
                wait_seconds: z.number().nonnegative(),
              })
              .safeParse(JSON.parse(status.text));
        if (owner?.success && ["ready", "ai"].includes(owner.data.state)) break;
        const waitMs =
          owner?.success && owner.data.state === "user"
            ? Math.max(50, Math.ceil(owner.data.wait_seconds * 1000) + 50)
            : 0;
        if (!waitMs || performance.now() + waitMs > deadline)
          throw new Error(
            "El escritorio no está disponible para activar la ventana.",
          );
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
      const current = await getWindow(w.id);
      if (
        current.pid !== w.pid ||
        current.title !== w.title ||
        current.exe !== w.exe
      )
        throw new Error(
          "La ventana autorizada cambió mientras esperaba el escritorio.",
        );
      w = current;
      observation = undefined;
      if (w.foreground) return observe(w, connection.actorId, connection.botId);
      const matches = (await backend.windows()).filter(
        (entry) => entry.title === w.title && allowedWindow(entry),
      );
      if (
        matches.length !== 1 ||
        matches[0].id !== w.id ||
        matches[0].pid !== w.pid
      )
        throw new Error(
          "Título ambiguo. No se puede activar una ventana con seguridad.",
        );
      const result = await backend.call("App", {
        mode: "switch",
        name: w.title,
      });
      if (result.isError) throw new Error(result.text);
      // Windows can acknowledge the switch just before foreground state becomes visible.
      // Switch only once. Re-check the same handle and process under the desktop lock.
      for (let attempt = 0; attempt < 5; attempt++) {
        const current = await getWindow(w.id);
        if (current.pid !== w.pid || current.title !== w.title) break;
        if (current.foreground)
          return observe(current, connection.actorId, connection.botId);
        if (attempt < 4)
          await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error(
        "Windows no confirmó el foco en la aplicación autorizada.",
      );
    }
    if (name === "snapshot")
      return observe(w, connection.actorId, connection.botId);
    requireForeground(w);
    const previous = observation;
    observation = undefined; // Single use, including failed/unknown outcomes. Never replay input automatically.
    if (
      !previous ||
      previous.id !== args.snapshotId ||
      previous.actor !== connection.actorId ||
      previous.bot !== connection.botId ||
      previous.window.id !== w.id ||
      previous.window.pid !== w.pid ||
      now() - previous.at > 600_000 ||
      JSON.stringify(previous.window.rect) !== JSON.stringify(w.rect)
    )
      throw new Error(
        "Snapshot ausente, vencido, consumido o de otra ventana. Observa de nuevo.",
      );
    const inputPoint =
      "x" in args ? { x: Number(args.x), y: Number(args.y) } : undefined;
    if (inputPoint) {
      const { x, y } = inputPoint;
      if (
        x <= w.rect[0] + 8 ||
        x >= w.rect[2] - 8 ||
        y <= w.rect[1] + 32 ||
        y >= w.rect[3] - 8 ||
        observedControls(previous.text, inputPoint).length === 0
      )
        throw new Error(
          "Usa coordenadas de contenido devueltas por la última observación.",
        );
    }
    if (name === "press_key" && !permittedKey(String(args.key)))
      throw new Error(
        "Tecla no permitida. No se admiten atajos de sistema, ejecución, cambio de app ni guardado.",
      );
    if (name === "press_keys" && !(args.keys as string[]).every(permittedKey))
      throw new Error("La secuencia contiene una tecla no permitida.");
    // Revalidate the target even when an unrelated toolbar or scrollbar changes during approval.
    const current = await observe(w, connection.actorId, connection.botId);
    const targetUnchanged = installedWindowClasses.has(w.exe.toLowerCase())
      ? sameInputTarget(previous.text, current.text, inputPoint)
      : current.text === previous.text;
    if (!targetUnchanged)
      return {
        actionSkipped: true,
        reason:
          "La interfaz cambió. No se envió ninguna entrada; revisa la observación nueva antes de decidir.",
        ...current,
      };
    observation = undefined;
    if (name === "press_keys") {
      let confirmed = 0;
      let last = current;
      try {
        for (const key of args.keys as string[]) {
          observation = undefined;
          const live = await getWindow(w.id);
          requireForeground(live);
          if (
            live.pid !== w.pid ||
            JSON.stringify(live.rect) !== JSON.stringify(w.rect)
          )
            throw new Error("La ventana cambió durante la secuencia.");
          const result = await backend.call("Shortcut", {
            shortcut: nativeKey(key),
          });
          if (result.isError) throw new Error(result.text);
          last = await observe(
            await getWindow(w.id),
            connection.actorId,
            connection.botId,
          );
          confirmed += 1;
        }
        return { confirmedKeys: confirmed, ...last };
      } catch {
        observation = undefined;
        throw new Error(
          `Secuencia interrumpida: ${confirmed} teclas confirmadas; el siguiente paso podría haberse enviado. No repitas la secuencia. Observa y continúa solo con lo pendiente.`,
        );
      }
    }
    const loc = [args.x, args.y];
    const mapped =
      name === "click"
        ? ["Click", { loc, button: "left", clicks: 1 }]
        : name === "type_text"
          ? ["Type", { loc, text: args.text, clear: false, press_enter: false }]
          : name === "press_key"
            ? ["Shortcut", { shortcut: nativeKey(String(args.key)) }]
            : [
                "Scroll",
                {
                  loc,
                  type: ["left", "right"].includes(String(args.direction))
                    ? "horizontal"
                    : "vertical",
                  direction: args.direction,
                  wheel_times: args.amount,
                },
              ];
    const result = await backend.call(
      mapped[0] as string,
      mapped[1] as Record<string, unknown>,
    );
    if (result.isError)
      throw new Error(
        `Acción no confirmada; observa antes de reintentar. ${result.text}`,
      );
    return {
      action: result.text,
      ...(await observe(
        await getWindow(w.id),
        connection.actorId,
        connection.botId,
      )),
    };
  };
  return {
    async call(
      connection: { actorId?: string; botId?: string },
      name: string,
      args: Record<string, unknown>,
    ): Promise<McpCallResult> {
      const pending = queue.then(() => run(connection, name, args));
      queue = pending.catch(() => {});
      try {
        return {
          text: JSON.stringify(await pending),
          isError: false,
          truncated: false,
        };
      } catch (error) {
        return {
          text: error instanceof Error ? error.message : "Error Windows MCP.",
          isError: true,
          truncated: false,
        };
      }
    },
  };
}

let adapter: ReturnType<typeof createWindowsDesktopAdapter> | undefined;
let clientPromise: Promise<Client> | undefined;
async function mcpClient() {
  if (!clientPromise)
    clientPromise = (async () => {
      const command = process.env.OPENDUET_WINDOWS_MCP_COMMAND;
      const python = process.env.OPENDUET_WINDOWS_PYTHON;
      if (!command || !python)
        throw new Error(
          "Configura el intérprete base de Windows MCP y su entorno 0.8.8 instalado.",
        );
      const transport = new StdioClientTransport({
        command,
        args: [
          fileURLToPath(
            new URL("./windows-desktop-server.py", import.meta.url),
          ),
          "--site-packages",
          join(dirname(dirname(python)), "Lib", "site-packages"),
        ],
        env: {
          ANONYMIZED_TELEMETRY: "false",
          POSTHOG_API_KEY: "",
        },
        stderr: "pipe",
      });
      transport.stderr?.on("data", () => {}); // Drain; native application contents never enter server logs.
      const client = new Client({
        name: "openduet-windows-desktop",
        version: "1.0.0",
      });
      client.onclose = () => {
        clientPromise = undefined;
      };
      try {
        await client.connect(transport, { timeout: 30000 });
        return client;
      } catch (error) {
        await transport.close();
        clientPromise = undefined;
        throw error;
      }
    })();
  return clientPromise;
}
export async function callTool(
  connection: { actorId?: string; botId?: string },
  name: string,
  args: Record<string, unknown>,
): Promise<McpCallResult> {
  const owner = process.env.OPENDUET_WINDOWS_OWNER_ID ?? "";
  if (
    process.platform !== "win32" ||
    !owner ||
    owner !== connection.actorId ||
    connection.botId !== "openduet"
  )
    return {
      text: "Windows MCP requiere el servidor Windows local y su propietario configurado.",
      isError: true,
      truncated: false,
    };
  if (!adapter)
    adapter = createWindowsDesktopAdapter(owner, {
      async windows() {
        const python = process.env.OPENDUET_WINDOWS_PYTHON;
        if (!python) throw new Error("Falta OPENDUET_WINDOWS_PYTHON.");
        const child = Bun.spawn(
          [
            python,
            fileURLToPath(
              new URL("./windows-desktop-state.py", import.meta.url),
            ),
          ],
          { stdout: "pipe", stderr: "pipe" },
        );
        const timer = setTimeout(() => child.kill(), 5000);
        try {
          const [out, code] = await Promise.all([
            new Response(child.stdout).text(),
            child.exited,
          ]);
          if (code !== 0)
            throw new Error(
              "Inventario Windows no disponible; no se enviaron entradas.",
            );
          return z.array(windowSchema).parse(JSON.parse(out));
        } finally {
          clearTimeout(timer);
        }
      },
      async call(name, args) {
        const client = await mcpClient();
        try {
          const result = await client.callTool(
            { name, arguments: args },
            undefined,
            { timeout: 30000 },
          );
          return {
            ...resultText(result.content, result.structuredContent),
            isError: Boolean(result.isError),
          };
        } catch (error) {
          await client.close().catch(() => {});
          clientPromise = undefined;
          throw error;
        }
      },
      async close() {
        if (clientPromise) await (await clientPromise).close();
        clientPromise = undefined;
      },
    });
  return adapter.call(connection, name, args);
}
