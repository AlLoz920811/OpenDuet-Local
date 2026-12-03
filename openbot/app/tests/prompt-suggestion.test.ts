import type { Message } from "@ag-ui/core";
import { expect, test } from "bun:test";
import { promptSuggestion } from "@/components/channels/prompt-suggestion";
import { USER_STOP_ACTIVITY } from "@/components/channels/transcript-messages";

const user = (id: string, content: string): Message => ({ role: "user", id, content });
const reply = (id: string, content: string): Message => ({ role: "assistant", id, content });

test("a suggested request cites the reported answer", () => {
  const prompt = "Calcula 37 × 12.";
  for (const answer of ["37 × 12 = 444.", "El resultado es **444**.", "444"]) {
    expect(promptSuggestion([user("q", prompt), reply("a", answer)])).toContain("37 × 12 da 444");
  }
  expect(promptSuggestion([user("q", "Compara los materiales"), reply("a", "La madera absorbe humedad. Conviene secarla antes de pintarla.")])).toContain("La madera absorbe humedad");
});

test("follows the current topic and the outcome of the last answer", () => {
  const prior = [user("u1", "Revisa mi correo"), reply("a1", "Revisado.")];
  const latest: Message = { id: "u2", role: "user", content: [{ type: "text", text: "Revisa este código HTML" }] };
  expect(promptSuggestion([...prior, latest])).toBeUndefined();
  expect(promptSuggestion([...prior, latest, reply("a2", "Funciona.")])).toContain("caso límite");
  const blocked = promptSuggestion([...prior, latest, reply("a2", "No pude ejecutar la prueba.")]);
  expect(blocked).toContain("la implementación");
  expect(blocked).toContain("bloqueo");
});

test("a follow-up can retrieve the subject two questions back and uses concrete terms from the answer", () => {
  const prior = [user("u1", "¿Qué es la fotosíntesis?"), reply("a1", "Las plantas usan luz."), user("u2", "¿Y después?"), reply("a2", "Se forman azúcares.")];
  const next = promptSuggestion([...prior, user("u3", "Dame otro ejemplo"), reply("a3", "Un ejemplo es la **clorofila** en las hojas.")]);
  expect(next).toContain("clorofila");
  expect(next).toContain("fotosíntesis");
  expect(next?.endsWith("?")).toBe(true);
  const changed = promptSuggestion([...prior, user("u4", "Ordena mi calendario"), reply("a4", "Listo.")]);
  expect(changed).toContain("agenda");
  expect(changed).not.toContain("fotosíntesis");
});

test("uses the project named by the user and does not repeat an already submitted suggestion", () => {
  const first = [user("1", "Resume los pendientes del proyecto SOMMER"), reply("2", "Tenemos tareas por priorizar.")];
  const next = promptSuggestion(first)!;
  expect(next).toContain("SOMMER");
  const followUp = promptSuggestion([...first, user("3", next), reply("4", "Empieza por lo más urgente.")]);
  expect(followUp).not.toBe(next);
  expect(followUp).toContain("SOMMER");
});

test("an empty chat has no suggestion, and follow-ups omit private input and tool results", () => {
  expect(promptSuggestion([])).toBeUndefined();
  const messages: Message[] = [user("u", "Busca el correo de ana@example.com"), { id: "tool", role: "tool", toolCallId: "t", content: "**Identificador privado**" }, reply("a", "Listo.")];
  expect(promptSuggestion(messages)).toContain("correos");
  expect(promptSuggestion(messages)).not.toMatch(/ana@|Identificador/);
});

test("intermediate text followed by a tool or a stopped turn does not count as a final reply", () => {
  const question = user("q", "Calcula 37 × 12.");
  const interim = reply("a", "Estoy comprobando el resultado.");
  const call: Message = { role: "assistant", id: "tool", toolCalls: [{
    id: "calculation", type: "function", function: { name: "calculate", arguments: "{}" },
  }] };
  const result: Message = { role: "tool", id: "result", toolCallId: "calculation", content: "444" };
  expect(promptSuggestion([question, interim, call])).toBeUndefined();
  expect(promptSuggestion([question, interim, call, result])).toBeUndefined();
  expect(promptSuggestion([question, interim, {
    role: "activity", id: "stopped", activityType: USER_STOP_ACTIVITY, content: {},
  }])).toBeUndefined();
  expect(promptSuggestion([question, interim, call, result, reply("final", "37 × 12 = 444.")]))
    .toContain("37 × 12 da 444");
});

test("a completed reply may have suggestion chips after the final text", () => {
  const call: Message = { role: "assistant", id: "chips", toolCalls: [{
    id: "chip", type: "function", function: { name: "suggest_replies", arguments: "{}" },
  }] };
  const result: Message = { role: "tool", id: "result", toolCallId: "chip", content: "Opciones listas." };
  expect(promptSuggestion([
    user("q", "Calcula 37 × 12."), reply("a", "37 × 12 = 444."), call, result,
  ])).toContain("37 × 12 da 444");
});
