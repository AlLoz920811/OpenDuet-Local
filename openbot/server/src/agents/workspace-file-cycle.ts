import { AbstractAgent, type BaseEvent, EventType, type RunAgentInput } from "@ag-ui/client";
import { createHash } from "node:crypto";
import { PROJECT_INSTRUCTIONS_TOOL } from "@openbot/shared/project-instructions";
import { pilotExecution } from "@openbot/shared/pilot-execution";
import { selectedSkillSlugs } from "@openbot/shared/selected-skills";
import { readTaskBrief, readTaskFrame } from "@openbot/shared/task-brief";
import { from } from "rxjs";

const commandTool = "computer_run_command";
const name = "[a-z0-9][a-z0-9_-]{0,63}\\.txt";
const requestPattern = new RegExp(
  "^En el workspace (?:de OpenDuet, )?mide cuatro operaciones sobre un archivo temporal llamado (" + name + ")" +
  ": cr[eé]alo vac[ií]o, escribe «([^«»\\r\\n]{1,256})», lee y verifica su contenido y elim[ií]nalo\\." +
  " (?:Devuelve|Indica|Dime) el tiempo de cada operaci[oó]n en milisegundos\\.?$",
  "iu",
);
const steps = ["Crear el archivo vacío", "Escribir el texto", "Leer el texto", "Eliminar el archivo"];
const time = new Intl.NumberFormat("es-MX", { minimumFractionDigits: 3, maximumFractionDigits: 3 });

export function workspaceFileCycle(text: string) {
  const match = requestPattern.exec((readTaskBrief(text) ?? text).trim());
  return match ? { filename: match[1]!, contents: match[2]! } : undefined;
}

// Data is passed in separate shell arguments. Exclusive creation makes a retry safe even
// if a same-named file existed or a previous run was interrupted before removing its file.
const program = `import base64, json, os, sys, time
path, encoded = sys.argv[1:]
expected = base64.b64decode(encoded, validate=True)
timings = []
owner = None
def measure(operation):
    start = time.perf_counter_ns()
    result = operation()
    timings.append(time.perf_counter_ns() - start)
    return result
def identity(info):
    return (info.st_dev, info.st_ino)
def create():
    global owner
    fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
    try:
        owner = identity(os.fstat(fd))
    finally:
        os.close(fd)
def verify_owner(info):
    if identity(info) != owner:
        raise OSError("file changed during the test")
def write():
    with os.fdopen(os.open(path, os.O_WRONLY | os.O_NOFOLLOW), "wb") as file:
        verify_owner(os.fstat(file.fileno()))
        file.write(expected)
def read():
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), "rb") as file:
        verify_owner(os.fstat(file.fileno()))
        return file.read(len(expected) + 1)
def remove():
    verify_owner(os.lstat(path))
    os.unlink(path)
try:
    measure(create)
    measure(write)
    if measure(read) != expected:
        raise OSError("readback mismatch")
    measure(remove)
    if os.path.lexists(path):
        raise OSError("file still present")
    print(json.dumps({"timingsNs": timings, "bytes": len(expected), "verified": True}))
except OSError:
    print(json.dumps({"completed": len(timings), "existed": owner is None and os.path.lexists(path)}))
finally:
    if owner is not None and os.path.lexists(path) and identity(os.lstat(path)) == owner:
        remove()`;

function commandFor(path: string, contents: string) {
  const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
  return "/usr/bin/python3 -I -B -c " + [program, path, Buffer.from(contents).toString("base64")].map(quote).join(" ");
}

function object(content: string | undefined): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(content ?? "");
    if (value && typeof value === "object" && !Array.isArray(value))
      return value as Record<string, unknown>;
  } catch { /* Tool refusals can be plain text. */ }
}

export function fileCycleAgent(
  identity: { agentId: string; description: string },
  input: RunAgentInput,
  folder: string | undefined,
): AbstractAgent | undefined {
  const user = input.messages.findLast(message => message.role === "user");
  if (!user || selectedSkillSlugs(input.context).length) return;
  const content = typeof user.content === "string" ? user.content :
    user.content?.length === 1 && user.content[0]?.type === "text" ? user.content[0].text : "";
  const request = workspaceFileCycle(content);
  if (!request || !folder || !/^[a-z0-9][a-z0-9 _-]{0,127}$/i.test(folder) ||
      ![commandTool, PROJECT_INSTRUCTIONS_TOOL].every(name => input.tools.some(tool => tool.name === name)))
    return;
  const path = folder + "/" + request.filename;
  const frame = readTaskFrame(content);
  // A queue retry changes the run/message ID. The thread's initial brief and a reply's accepted
  // input ID survive it, even when no tool result made it into the conversation.
  const inputKey = frame?.inputId ?? (frame?.kind === "brief" ? "initial-brief" : user.id);
  const key = createHash("sha256").update(JSON.stringify([input.threadId, inputKey, path, request.contents])).digest("hex");
  return new WorkspaceFileCycleAgent(identity, path, request.contents, key);
}

class WorkspaceFileCycleAgent extends AbstractAgent {
  constructor(
    identity: { agentId: string; description: string },
    private readonly path: string,
    private readonly contents: string,
    private readonly operationKey: string,
  ) { super(identity); }

  run(input: RunAgentInput) {
    const { messages, threadId, runId } = input;
    const history = messages.slice(messages.findLastIndex(message => message.role === "user") + 1);
    const command = commandFor(this.path, this.contents);
    const events: BaseEvent[] = [{ type: EventType.RUN_STARTED, threadId, runId }];
    const resultOf = (tool: string, match: (args: Record<string, unknown>) => boolean) => {
      const call = history.flatMap(message => message.role === "assistant" ? message.toolCalls ?? [] : [])
        .find(call => call.function.name === tool && match(object(call.function.arguments) ?? {}));
      const result = call && history.find(message => message.role === "tool" && message.toolCallId === call.id);
      return { call, data: result?.role === "tool" && typeof result.content === "string" ? object(result.content) : undefined };
    };
    const invoke = (name: string, args: Record<string, unknown>) => {
      const toolCallId = crypto.randomUUID();
      events.push(
        { type: EventType.TOOL_CALL_START, toolCallId, toolCallName: name },
        { type: EventType.TOOL_CALL_ARGS, toolCallId, delta: JSON.stringify(args) },
        { type: EventType.TOOL_CALL_END, toolCallId },
      );
    };
    const reply = (text: string, phase: "completed" | "failed" = "failed") => {
      pilotExecution.getStore()?.recordWorkflowResult?.(phase, text);
      const messageId = crypto.randomUUID();
      events.push(
        { type: EventType.TEXT_MESSAGE_START, messageId, role: "assistant" },
        { type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta: text },
        { type: EventType.TEXT_MESSAGE_END, messageId },
      );
    };
    const result = resultOf(commandTool, args => args.command === command);
    const guides = resultOf(PROJECT_INSTRUCTIONS_TOOL, args =>
      args.shell === true && Array.isArray(args.paths) && args.paths.length === 1 && args.paths[0] === this.path);
    if (result.call) {
      const report = result.data?.ok === true && result.data.exitCode === 0 && !result.data.truncated &&
        typeof result.data.stdout === "string" ? object(result.data.stdout) : undefined;
      const ns = report?.timingsNs;
      if (report?.verified === true && report.bytes === Buffer.byteLength(this.contents) &&
          Array.isArray(ns) && ns.length === steps.length && ns.every(value => Number.isSafeInteger(value) && value >= 0)) {
        const rows = steps.map((step, i) => "| " + step + " | " + time.format(ns[i] / 1e6) + " ms |").join("\n");
        const total = time.format(ns.reduce((sum, value) => sum + value, 0) / 1e6);
        reply("Completé la prueba en el workspace. Verifiqué los " + report.bytes + " bytes y que el archivo desapareciera.\n\n" +
          "| Operación | Tiempo |\n|---|---:|\n" + rows + "\n| **Total** | **" + total + " ms** |", "completed");
      } else if (result.data?.operationUncertain === true) {
        reply("La ejecución anterior pudo haber modificado el archivo y su resultado no quedó registrado. Dejé la operación detenida para evitar repetirla.");
      } else if (report?.existed === true) {
        reply("El archivo indicado ya existía. Lo dejé intacto. Usa otro nombre para la prueba.");
      } else if (typeof report?.completed === "number") {
        reply("Completé " + report.completed + " de las cuatro operaciones. La prueba se detuvo antes de poder verificarla.");
      } else {
        reply("La herramienta no confirmó la prueba. Revisa su resultado antes de volver a intentarla.");
      }
    } else if (guides.call) {
      const revision = guides.data?.revision;
      const files = guides.data?.files;
      if (guides.data?.ok === true && typeof revision === "string" && /^[a-f0-9]{64}$/.test(revision) &&
          Array.isArray(files) && files.every(file => file?.path === "AGENTS.md"))
        invoke(commandTool, { command, operationKey: this.operationKey, projectPaths: [this.path], instructionsRevision: revision });
      else reply("No pude confirmar las directivas del workspace para esta prueba.");
    } else if (input.resume?.length || history.length) {
      reply("No encontré un resultado verificable para continuar la prueba.");
    } else {
      invoke(PROJECT_INSTRUCTIONS_TOOL, { paths: [this.path], shell: true });
    }
    events.push({ type: EventType.RUN_FINISHED, threadId, runId });
    return from(events);
  }
}
