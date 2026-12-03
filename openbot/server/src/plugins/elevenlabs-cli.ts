import { mkdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { resultText, type ListedTool } from "./mcp";

export const elevenCliReads = ["list_models", "list_voices"] as const;
export const elevenCliWrites = ["text_to_dialogue"] as const;
const voices = z.object({ search: z.string().trim().max(100).optional() }).strict();
const models = z.object({}).strict();
const dialogue = z.object({
  inputs: z.array(z.object({
    text: z.string().min(1),
    voice_id: z.string().regex(/^[a-zA-Z0-9_-]{6,80}$/),
  }).strict()).min(1).max(10),
}).strict().refine((value) => value.inputs.reduce((count, entry) => count + entry.text.length, 0) <= 2000,
  "Divide la locución en fragmentos de hasta 2 000 caracteres.");
const definition = (name: string, description: string, schema: z.ZodType): ListedTool =>
  ({ name, description, inputSchema: z.toJSONSchema(schema) as ListedTool["inputSchema"] });

export const listNeedsCredential = false;

export async function listTools() {
  return [
    definition("list_models", "Consulta la disponibilidad de Eleven v4 en la sesión autorizada.", models),
    definition("list_voices", "Busca las voces disponibles. Devuelve los IDs para identificar la voz correcta.", voices),
    definition("text_to_dialogue", "Genera una locución con Eleven v4 y voces por ID. Guarda el MP3 en el directorio de audio de Motion Creative.", dialogue),
  ];
}

function cliCommand() {
  if (process.platform !== "win32") return ["elevenlabs"];
  return ["node", join(process.env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "npm", "node_modules", "@elevenlabs", "cli", "bin", "cli.js")];
}

async function elevenCli(args: string[], body?: string) {
  const proc = Bun.spawn([...cliCommand(), ...args, "--no-retry"], {
    stdin: body === undefined ? "ignore" : new Blob([body]),
    stdout: "pipe",
    stderr: "ignore",
    signal: AbortSignal.timeout(60_000),
  });
  const [code, stdout] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
  if (code !== 0) throw new Error("La CLI de ElevenLabs devolvió un error. Verifica la sesión, los permisos y el estado del trabajo antes de reintentar.");
  return stdout;
}

export async function callTool(connection: { token?: string; actorId?: string }, name: string, args: Record<string, unknown>) {
  const binding = z.object({ ownerId: z.string().min(1) }).parse(JSON.parse(connection.token ?? "{}"));
  if (binding.ownerId !== connection.actorId) throw new Error("La sesión local de voz pertenece al propietario configurado.");
  let data: unknown;
  if (name === "list_models") {
    models.parse(args);
    data = JSON.parse(await elevenCli(["models", "list", "--format", "json", "--query", "[?model_id=='eleven_v4'].{id:model_id,name:name}"]));
  } else if (name === "list_voices") {
    const { search } = voices.parse(args);
    data = JSON.parse(await elevenCli(["voices", "search", "--page-size", "10", ...(search ? ["--search=" + search] : []), "--format", "json", "--query", "{voices:voices[].{id:voice_id,name:name},has_more:has_more,next_page_token:next_page_token}"]));
  } else if (name === "text_to_dialogue") {
    const request = dialogue.parse(args);
    const workspace = process.env.OPENDUET_BLENDER_WORKSPACE;
    if (!workspace || !isAbsolute(workspace)) throw new Error("Falta el directorio local de Motion Creative.");
    const folder = join(workspace, "audio");
    await mkdir(folder, { recursive: true });
    const file = join(folder, "locucion-" + randomUUID() + ".mp3");
    await elevenCli(["text-to-dialogue", "convert", "--json", "-", "--output-format", "mp3_44100_128", "--output", file],
      JSON.stringify({ model_id: "eleven_v4", inputs: request.inputs }));
    const info = await stat(file);
    if (!info.isFile() || info.size === 0) throw new Error("ElevenLabs no devolvió un archivo de audio válido.");
    data = { file, mimeType: "audio/mpeg", size: info.size };
  } else {
    throw new Error("Operación de ElevenLabs fuera del catálogo.");
  }
  return { ...resultText([], data), isError: false };
}
