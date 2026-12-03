import { UI_LOCALE } from "@/lib/locale";
import { chatToolAction } from "@/lib/plugins/chat-activity";
import { visualReassignmentRef, visualReassignmentQuestion } from "@openbot/shared/visual-reassignment";
import { avatarChargeQuestion } from "@openbot/shared/avatar-charge";
import { terraformApplyRef, terraformQuestion } from "@openbot/shared/terraform-approval";
import type { ApprovalRequest } from "./approvals";

/**
 * How an approval request reads on a card: a title in plain words, the app it is for, the fields a
 * person checks before saying yes (To, Subject), and the body. Built only from what the request
 * carries; anything it cannot place stays in the card's details.
 */
export type ApprovalView = {
  title: string;
  app: string | null;
  kind: "mail" | "browser" | "command" | "other";
  fields: { label: string; value: string }[];
  body: string | null;
};

const RECIPIENT =
  /^(to|recipients?|recipient_?emails?|to_?emails?|to_?address(es)?|email_?to|send_?to)$/i;
const SUBJECT = /^(subject|title)$/i;
const BODY = /^(body|text|message|content|message_?body|html|plain_?text)$/i;
/** Plumbing the person cannot act on: the Bot's own page references and ids. */
const HIDDEN =
  /^(ref|snapshot_?id|element_?ref|id|thread_?id|tool_?call_?id)$/i;
const MAX_FIELDS = 4;

const words = (text: string) =>
  text
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .split(/[\s_\-.]+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase());

const sentence = (parts: string[]) => {
  const text = parts.join(" ");
  const labels: Record<string, string> = {
    "send email": "Enviar correo electrónico",
    "send reply": "Enviar respuesta",
    "run command": "Ejecutar comando",
    "read file": "Leer archivo",
    "write file": "Escribir archivo",
    click: "Hacer clic",
    type: "Escribir",
    navigate: "Navegar",
    screenshot: "Captura de pantalla",
    element: "Elemento",
    command: "Comando",
    path: "Ruta",
    file: "Archivo",
    text: "Texto",
    url: "URL",
  };
  if (Object.hasOwn(labels, text)) return labels[text];
  return text ? text[0].toUpperCase() + text.slice(1) : text;
};

const display = (value: unknown): string | null => {
  if (typeof value === "string") return value.trim() || null;
  if (typeof value === "number" || typeof value === "boolean")
    return String(value);
  if (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((entry) => typeof entry === "string")
  )
    return value.join(", ");
  return null;
};

/** The ref the server's private-share check asks under (server/src/proactive/private-share.ts). */
const PRIVATE_SHARE = "openbot/share_private_information";

/** Apps a send can name as `<server id>: <recipients>`, in the words a person knows them by. */
const SENDING_APPS: Record<
  string,
  { app: string; kind: ApprovalView["kind"] }
> = {
  "google-workspace": { app: "Gmail", kind: "mail" },
  gmail: { app: "Gmail", kind: "mail" },
};

/**
 * A send to other people, as the private-share check asks about it.
 *
 * The check asks before the send itself, so its request carries the audience as `<server id>:
 * <recipients>` and the message in the parts its recipient sees: `to`, `cc`, `bcc`, `subject` and
 * the whole `body` (server/src/proactive/private-share.ts). Read as the message it is: the app, who
 * it goes to, the subject on its own line and the body under it. The content digest is how the
 * server matches a later send to this answer; it means nothing to the person and is left out.
 *
 * A request asked before the parts existed has only the audience and a `preview`, which was the
 * body's first 280 characters with the subject glued on; it is read the old way rather than not at
 * all, since it is already decided.
 */
function describeShare(args: Record<string, unknown>): ApprovalView {
  const audience = display(args.audience) ?? "";
  const split = audience.indexOf(": ");
  const server = split > 0 ? audience.slice(0, split) : "";
  const known = SENDING_APPS[server];
  const to =
    display(args.to) ?? (split > 0 ? audience.slice(split + 2) : audience);
  const fields: ApprovalView["fields"] = [];
  if (to) fields.push({ label: "Para", value: to });
  for (const [key, label] of [
    ["cc", "Cc"],
    ["bcc", "Cco"],
    ["subject", "Asunto"],
  ] as const) {
    const value = display(args[key]);
    if (value) fields.push({ label, value });
  }
  return {
    title:
      known?.kind === "mail"
        ? "Enviar correo electrónico"
        : "Enviar un mensaje",
    app: known?.app ?? (server ? sentence(words(server)) : null),
    kind: known?.kind ?? "other",
    fields,
    // Untrimmed: what is shown is what goes, to the last line break.
    body:
      typeof args.body === "string" && args.body.trim()
        ? args.body
        : display(args.preview),
  };
}

/**
 * Where an action happens, as a person reads it. The scope is the server's matching key, and for a
 * send to other people it carries the share check's `external:` marker, which is plumbing.
 */
export function approvalPlace(
  request: Pick<ApprovalRequest, "action">,
): string {
  return request.action.scope.replace(/^external:/, "");
}

/** Whether the person was asked about this request, rather than a saved rule deciding it. */
export function personWasAsked(
  request: Pick<ApprovalRequest, "action">,
): boolean {
  return (
    Boolean(request.action.policy) || request.action.toolRef === PRIVATE_SHARE
  );
}

export function describeApproval(
  request: Pick<ApprovalRequest, "action">,
): ApprovalView {
  const { toolRef, args } = request.action;
  if (toolRef === visualReassignmentRef)
    return { title: "Reasignar al Agente Visual", kind: "browser", app: null,
      fields: [{ label: "Alcance", value: "Una lectura de la página abierta" }], body: visualReassignmentQuestion };
  if (
    toolRef === PRIVATE_SHARE &&
    args &&
    typeof args === "object" &&
    !Array.isArray(args)
  )
    return describeShare(args as Record<string, unknown>);
  const segments = toolRef.split("/").filter(Boolean);
  const name = segments.at(-1) ?? toolRef;
  const prefix = segments.length > 1 ? segments[0] : null;
  const app =
    prefix && !["host", "bot", "computer"].includes(prefix.toLowerCase())
      ? sentence(words(prefix))
      : null;
  let parts = words(name.replace(/^computer_/, ""));
  // "gmail/GMAIL_SEND_EMAIL" reads "Send email", with Gmail as the app.
  if (prefix && parts[0] === prefix.toLowerCase() && parts.length > 1)
    parts = parts.slice(1);

  const kind: ApprovalView["kind"] = /^computer_/.test(name)
    ? "browser"
    : prefix === "host"
      ? "command"
      : /mail|message|send|reply/i.test(toolRef)
        ? "mail"
        : "other";

  const fields: ApprovalView["fields"] = [];
  let body: string | null = null;
  if (args && typeof args === "object" && !Array.isArray(args)) {
    const entries = Object.entries(args as Record<string, unknown>);
    const pick = (pattern: RegExp, label: string) => {
      for (const [key, value] of entries) {
        if (!pattern.test(key)) continue;
        const shown = display(value);
        if (shown) fields.push({ label, value: shown });
        return;
      }
    };
    pick(RECIPIENT, "Para");
    pick(/^cc$/i, "Cc");
    pick(/^bcc$/i, "Cco");
    pick(SUBJECT, "Asunto");
    for (const [key, value] of entries) {
      if (!BODY.test(key)) continue;
      body = display(value);
      if (body) break;
    }
    for (const [key, value] of entries) {
      if (fields.length >= MAX_FIELDS) break;
      if ([RECIPIENT, SUBJECT, BODY, HIDDEN].some((test) => test.test(key)))
        continue;
      if (/^b?cc$/i.test(key)) continue;
      const shown = display(value);
      if (shown) fields.push({ label: sentence(words(key)), value: shown });
    }
  }

  return { title: sentence(parts) || toolRef, app, kind, fields, body };
}

/** Put the operation and its target in the question, including the audience and content of a send. */
export function approvalQuestion(request: Pick<ApprovalRequest, "action">): string {
  const { toolRef, args, target, policy } = request.action;
  const manual = policy?.behaviour === "hand_off";
  const priceQuestion = avatarChargeQuestion(request.action);
  if (!manual && priceQuestion) return priceQuestion;
  if (!manual && toolRef === visualReassignmentRef) return visualReassignmentQuestion;
  if (!manual && toolRef === terraformApplyRef) return terraformQuestion(request.action.scope);
  const data = args && typeof args === "object" ? args as Record<string, unknown> : {};
  const dest = target && typeof target === "object" ? target as Record<string, unknown> : {};
  const quote = (s: string) => "«" + s + "»";
  const op = toolRef.split("/").at(-1) ?? toolRef;
  const view = describeApproval(request);
  const place = approvalPlace(request);
  const first = (...keys: string[]) => keys.map(k => display(data[k]) ?? display(dest[k])).find(Boolean);
  let action = chatToolAction(toolRef.includes("/") ? "mcp__" + toolRef.replace("/", "__") : toolRef);
  if (/^(?:delete|remove|trash)_/.test(op)) action = "eliminar " + (op.includes("file") ? "el archivo" : "el elemento");
  if (op === "rename_file") action = "cambiar el nombre del archivo";
  if (op === "create_scene") action = "crear la escena 3D";
  if (toolRef === visualReassignmentRef) action = "reasignar la inspección al Agente Visual";
  if (action === "ejecutar la acción necesaria" || action === "aplicar el cambio solicitado")
    action = /delete|remove|erase/.test(op) ? "eliminar el elemento seleccionado" :
      /update|edit|write|modify/.test(op) ? "guardar los cambios solicitados" :
      /send|publish|share/.test(op) ? "compartir el contenido seleccionado" :
      /read|inspect|list|get/.test(op) ? "consultar la información del trabajo" : "realizar este paso de tu solicitud";
  const command = first("command");
  const path = first("filePath", "path");
  if (toolRef === PRIVATE_SHARE || view.kind === "mail" && /send|reply|forward/.test(op.toLowerCase())) {
    const get = (label: string) => view.fields.find(f => f.label === label)?.value;
    const recipient = get("Para") || first("channelName", "channelId", "chatId", "audience") || place;
    const email = toolRef === PRIVATE_SHARE ? view.kind === "mail" : /mail|outlook/i.test(toolRef);
    action = email ? "enviar el correo" : "enviar el mensaje";
    if (recipient) action += " a " + recipient;
    if (get("Cc")) action += ", con copia a " + get("Cc");
    if (get("Cco")) action += ", con copia oculta a " + get("Cco");
    if (get("Asunto")) action += ", con el asunto " + quote(get("Asunto")!);
    if (view.body) action += " con el mensaje " + quote(view.body);
    if (data.alsoSent && typeof data.alsoSent === "object") {
      const extras = Object.keys(data.alsoSent);
      if (extras.length) action += " e incluir " + extras.join(", ");
    }
  } else if (command) {
    action = "ejecutar el comando " + quote(command) + (first("cwd", "workingDirectory") ? " en " + quote(first("cwd", "workingDirectory")!) : "");
  } else if (path) {
    const relative = path.replace(/^\/?(?:workspace\/)?OpenDuet--[\da-f-]{36}\//i, "");
    if (op === "computer_write_file" || op === "write_file") action = "guardar el archivo";
    action += " " + quote(relative) + (path !== relative ? " en la carpeta de este trabajo" : "");
  } else {
    const label = first("title", "fileName", "windowTitle", "app", "name", "instruction", "url", "workbook", "sceneId", "fileId", "windowId") || place;
    const range = first("range");
    const sheet = first("sheet");
    if (label) action += " " + quote(label);
    if (sheet || range) action += " en " + quote([sheet, range].filter(Boolean).join("!"));
    if (op === "rename_file" && first("fileId")) action = "cambiar el nombre del archivo " + quote(first("fileId")!) + " a " + quote(first("name") ?? "");
    if (first("runAt")) action += " para " + [first("runAt"), first("timezone")].filter(Boolean).join(" ");
    if (first("key")) action += " con la tecla " + quote(first("key")!);
    if (view.body) action += " con el texto " + quote(view.body);
  }
  const amount = first("amount", "price", "cost");
  if (amount) action += " por " + [amount, first("currency")].filter(Boolean).join(" ");
  return manual ? "¿Ya terminaste de " + action + " por tu cuenta?" : "¿Me autorizas a " + action + "?";
}

/** Who decided, in the person's words, for the line under a decided card. */
export function decisionReceipt(
  request: Pick<ApprovalRequest, "decision">,
): string | null {
  switch (request.decision) {
    case "allow_once":
      return "Autorizaste esta vez";
    case "allow_always":
      return "Siempre autorizado";
    case "deny":
      return "Rechazaste esta acción";
    case "handled":
      return "Lo completaste por tu cuenta";
    default:
      return null;
  }
}

/** How the action ended, as the pill on a decided card shows it. Nothing while it waits. */
export function approvalOutcome(
  request: Pick<ApprovalRequest, "status" | "result" | "action">,
): { label: string; tone: "green" | "red" | "amber" | "blue" } | null {
  switch (request.status) {
    case "completed":
      if (request.result?.error)
        return { label: "No funcionó.", tone: "amber" };
      return {
        label:
          describeApproval(request).kind === "mail" &&
          /send|reply/i.test(request.action.toolRef)
            ? "Enviado"
            : "Completada",
        tone: "green",
      };
    case "denied":
      return { label: "Rechazada", tone: "red" };
    case "approved":
    case "consumed":
      return { label: "Autorizada", tone: "blue" };
    default:
      return null;
  }
}

const timeFormat = new Intl.DateTimeFormat(UI_LOCALE, {
  hour: "numeric",
  minute: "2-digit",
});
const dayFormat = new Intl.DateTimeFormat(UI_LOCALE, {
  month: "short",
  day: "numeric",
});

/** "2:59 PM" today, "Oct 20" before that: the stamp on a card or a row. */
export function clockTime(iso: string, now = new Date()): string {
  const at = new Date(iso);
  if (!Number.isFinite(at.getTime())) return "";
  return at.toDateString() === now.toDateString()
    ? timeFormat.format(at)
    : dayFormat.format(at);
}
