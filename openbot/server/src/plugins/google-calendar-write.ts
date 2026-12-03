import type { McpCallResult, McpTool } from "./mcp";

const eventFields = {
  summary: { type: "string", description: "Título del evento." },
  description: { type: "string" },
  location: { type: "string" },
  start: {
    type: "string",
    description: "RFC3339 con zona, o YYYY-MM-DD para día completo.",
  },
  end: {
    type: "string",
    description: "Final exclusivo; mismo formato que start.",
  },
  timeZone: {
    type: "string",
    description: "Zona IANA, por ejemplo America/Mexico_City.",
  },
};
const requestId = {
  type: "string",
  description:
    "ID idempotente: 5 a 1024 caracteres 0-9 y a-v; sirve un UUID sin guiones.",
};
export const CALENDAR_CREATE_MEET = "calendar_create_meet_event";

export const calendarTools: McpTool[] = [
  {
    name: "calendar_get_event",
    description:
      "Lee un evento del calendario principal y su etag antes de editarlo.",
    inputSchema: {
      type: "object",
      properties: { eventId: { type: "string" } },
      required: ["eventId"],
      additionalProperties: false,
    },
  },
  {
    name: "calendar_create_event",
    description:
      "Crea un evento personal en el calendario principal. No invita participantes ni envía avisos. Requiere aprobación de escritura. Reutiliza el mismo requestId ante una respuesta incierta.",
    inputSchema: {
      type: "object",
      properties: {
        ...eventFields,
        requestId,
      },
      required: ["summary", "start", "end", "requestId"],
      additionalProperties: false,
    },
  },
  {
    name: CALENDAR_CREATE_MEET,
    description:
      "Programa una reunión personal de Google Meet en tu calendario principal. Requiere hora de inicio y fin con zona explícita y aprobación de escritura. No añade invitados ni envía avisos. Si el enlace está pendiente, consulta el evento con calendar_get_event usando el ID devuelto.",
    inputSchema: {
      type: "object",
      properties: { ...eventFields, requestId },
      required: ["summary", "start", "end", "requestId"],
      additionalProperties: false,
    },
  },
  {
    name: "calendar_update_event",
    description:
      "Modifica solo los campos indicados de un evento personal. Lee primero calendar_get_event y proporciona su etag para proteger cambios concurrentes. No envía avisos ni cambia invitados.",
    inputSchema: {
      type: "object",
      properties: {
        ...eventFields,
        eventId: { type: "string" },
        etag: { type: "string" },
      },
      required: ["eventId", "etag"],
      additionalProperties: false,
    },
  },
];
const result = (value: unknown, isError = false): McpCallResult => ({
  text: typeof value === "string" ? value : JSON.stringify(value),
  isError,
  truncated: false,
});
const fail = (text: string) => result(text, true);
const text = (args: Record<string, unknown>, key: string) =>
  typeof args[key] === "string" ? (args[key] as string).trim() : "";

type Conference = {
  hangoutLink?: unknown;
  conferenceData?: {
    entryPoints?: { entryPointType?: string; uri?: string }[];
    conferenceSolution?: { key?: { type?: string } };
    createRequest?: {
      conferenceSolutionKey?: { type?: string };
      status?: { statusCode?: string };
    };
  };
};

export function calendarMeetDetails(event: Conference, requested = false) {
  const conference = event.conferenceData;
  const provider =
    conference?.conferenceSolution?.key?.type ??
    conference?.createRequest?.conferenceSolutionKey?.type;
  if (provider && provider !== "hangoutsMeet")
    return requested ? { meetStatus: "unconfirmed" } : {};
  const video = Array.isArray(conference?.entryPoints)
    ? conference.entryPoints.find((entry) => entry?.entryPointType === "video")
        ?.uri
    : undefined;
  const status = conference?.createRequest?.status?.statusCode;
  if (status === "failure") return { meetStatus: "failed" };
  if (status === "pending") return { meetStatus: "pending" };
  for (const candidate of [event.hangoutLink, video]) {
    const url = typeof candidate === "string" ? URL.parse(candidate) : null;
    if (
      url?.origin === "https://meet.google.com" &&
      !url.username &&
      !url.password &&
      url.pathname !== "/"
    )
      return { meetUrl: url.href, meetStatus: "ready" };
  }
  return requested ? { meetStatus: "unconfirmed" } : {};
}

function eventTime(value: string, timeZone: string) {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(value);
  if (
    !day &&
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(
      value,
    )
  )
    throw new Error(
      "Usa una fecha YYYY-MM-DD o fecha y hora RFC3339 con zona explícita.",
    );
  if (
    !Number.isFinite(Date.parse(value)) ||
    new Date(value.slice(0, 10)).toISOString().slice(0, 10) !==
      value.slice(0, 10)
  )
    throw new Error("La fecha no es válida.");
  return day
    ? { date: value }
    : { dateTime: value, ...(timeZone ? { timeZone } : {}) };
}

export async function callCalendarTool(
  connection: { url: string; token?: string },
  name: string,
  args: Record<string, unknown>,
): Promise<McpCallResult> {
  if (!connection.token)
    return fail("Conecta Google Calendar antes de usarlo.");
  if (!calendarTools.some((t) => t.name === name))
    return fail("Herramienta de Calendar desconocida.");
  const isMeet = name === CALENDAR_CREATE_MEET;
  const isCreate = name === "calendar_create_event" || isMeet;
  const isRead = name === "calendar_get_event";
  const eventId = text(args, "eventId");
  if (!isCreate && !eventId) return fail("Falta eventId.");
  const etag = text(args, "etag");
  if (!isCreate && !isRead && (!etag || /[\r\n]/.test(etag)))
    return fail("Lee primero el evento y proporciona su etag.");
  const body: Record<string, unknown> = {};
  if (!isRead) {
    const allowed = new Set([
      ...Object.keys(eventFields),
      ...(isCreate ? ["requestId"] : ["eventId", "etag"]),
    ]);
    if (Object.keys(args).some((key) => !allowed.has(key)))
      return fail(
        "Campo no permitido; esta herramienta no cambia invitados, permisos ni notificaciones.",
      );
    for (const key of ["summary", "description", "location"]) {
      if (args[key] !== undefined) {
        if (
          typeof args[key] !== "string" ||
          (args[key] as string).length > 8000
        )
          return fail(`${key} debe ser texto de hasta 8000 caracteres.`);
        body[key] = args[key];
      }
    }
    if (isCreate && !text(args, "summary")) return fail("Falta el título.");
    const start = text(args, "start"),
      end = text(args, "end"),
      timeZone = text(args, "timeZone");
    if (
      isCreate ||
      args.start !== undefined ||
      args.end !== undefined ||
      args.timeZone !== undefined
    ) {
      if (!start || !end) return fail("Proporciona start y end juntos.");
      if (isMeet && (start.length === 10 || end.length === 10))
        return fail(
          "Google Meet requiere hora de inicio y fin con zona explícita.",
        );
      try {
        if (timeZone) new Intl.DateTimeFormat("es", { timeZone }).format();
        body.start = eventTime(start, timeZone);
        body.end = eventTime(end, timeZone);
        if (
          (start.length === 10) !== (end.length === 10) ||
          Date.parse(end) <= Date.parse(start)
        )
          return fail(
            "El final debe ser posterior al inicio y usar el mismo tipo de fecha.",
          );
      } catch (error) {
        return fail(
          error instanceof Error ? error.message : "Fecha o zona inválida.",
        );
      }
    }
    if (isCreate) {
      const id = text(args, "requestId");
      if (!/^[0-9a-v]{5,1024}$/.test(id))
        return fail("requestId debe tener de 5 a 1024 caracteres 0-9 y a-v.");
      body.id = id;
      body.reminders = { useDefault: false };
      if (isMeet) {
        body.conferenceData = {
          createRequest: {
            requestId: id,
            conferenceSolutionKey: { type: "hangoutsMeet" },
          },
        };
      }
    } else if (!Object.keys(body).length)
      return fail("Indica al menos un campo que modificar.");
  }
  const path = `/calendar/v3/calendars/primary/events${isCreate ? "" : `/${encodeURIComponent(eventId)}`}`;
  const url = new URL(connection.url.replace(/\/+$/, "") + path);
  if (!isRead) url.searchParams.set("sendUpdates", "none");
  if (isMeet) url.searchParams.set("conferenceDataVersion", "1");
  try {
    const response = await fetch(url, {
      method: isRead ? "GET" : isCreate ? "POST" : "PATCH",
      headers: {
        authorization: `Bearer ${connection.token}`,
        ...(!isRead ? { "content-type": "application/json" } : {}),
        ...(!isCreate && !isRead ? { "if-match": etag } : {}),
      },
      body: isRead ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    const data = (await response.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;
    if (!response.ok)
      return fail(
        response.status === 412
          ? "El evento cambió. Vuelve a leerlo antes de editar; no se sobrescribió."
          : `Google Calendar rechazó la operación (${response.status}). ${response.status === 403 ? "Revisa el permiso calendar.events.owned y que seas propietario del calendario." : response.status === 409 ? "Ese requestId ya existe; consulta el evento antes de repetir." : ""}`,
      );
    if (!data || typeof data.id !== "string")
      return fail(
        "Google no devolvió un evento válido; verifica el resultado antes de repetir.",
      );
    const {
      id,
      etag: version,
      summary,
      description,
      location,
      start,
      end,
      status,
      htmlLink,
      attendees,
    } = data;
    return result({
      id,
      etag: version,
      summary,
      description,
      location,
      start,
      end,
      status,
      htmlLink,
      ...calendarMeetDetails(data, isMeet),
      ...(isRead ? { attendees } : {}),
    });
  } catch (error) {
    const detail = (
      error instanceof Error
        ? `${error.name}: ${error.message}`
        : "Error de transporte"
    )
      .replaceAll(connection.token, "[credencial]")
      .slice(0, 300);
    return fail(
      `No se pudo confirmar la respuesta de Calendar. Consulta el evento antes de volver a escribir. ${detail}`,
    );
  }
}
