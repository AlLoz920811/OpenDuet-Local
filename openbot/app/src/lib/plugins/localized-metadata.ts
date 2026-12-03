/** Spanish presentation of unchanged built-in defaults. Never writes back to storage. */
type Copy = {
  originalTitle: string;
  originalSummary: string;
  title: string;
  summary: string;
};
const skills: Record<string, Copy> = {
  "check-a-claim": {
    originalTitle: "Check a claim against a source",
    originalSummary:
      "Take a statement and check it against what the documents actually say.",
    title: "Verificar una afirmación",
    summary: "Comprueba una afirmación contra el contenido de los documentos.",
  },
  "find-a-document": {
    originalTitle: "Find a document",
    originalSummary:
      "Search the connected document sources for a file and read what it says.",
    title: "Buscar un documento",
    summary:
      "Busca un archivo en las fuentes de documentos conectadas y lee su contenido.",
  },
  "find-a-notion-page": {
    originalTitle: "Find a Notion page",
    originalSummary: "Search Notion for a page and read what it says.",
    title: "Buscar una página de Notion",
    summary: "Busca una página en Notion y lee su contenido.",
  },
  "first-day": {
    originalTitle: "Get to know you",
    originalSummary:
      "Learn what you do from your recent mail and this week's calendar, and say how it can help.",
    title: "Conocerte mejor",
    summary:
      "Conoce tu trabajo a partir de tus correos recientes y el calendario de esta semana para sugerir cómo ayudarte.",
  },
  "bot-creator": {
    originalTitle: "Make a coworker",
    originalSummary:
      "Work out what a new coworker should be, then put it in front of you to create.",
    title: "Crear un asistente",
    summary:
      "Define contigo un nuevo asistente y presenta su configuración para crearlo.",
  },
  "morning-brief": {
    originalTitle: "Morning brief",
    originalSummary:
      "What needs you today, what can wait, and today's calendar, from your mail and calendar.",
    title: "Resumen del día",
    summary:
      "Lo que requiere tu atención, lo que puede esperar y tu agenda de hoy, a partir de tu correo y calendario.",
  },
  "reply-to-an-email": {
    originalTitle: "Reply to an email",
    originalSummary:
      "Read a message and draft a reply that goes out only after you approve it.",
    title: "Responder un correo",
    summary:
      "Lee un mensaje y prepara una respuesta que solo se enviará después de tu aprobación.",
  },
  "research-public-web": {
    originalTitle: "Research the public web",
    originalSummary: "Search current public sources and write a cited brief.",
    title: "Investigar en la web",
    summary:
      "Consulta fuentes públicas actuales y prepara un resumen con referencias.",
  },
  "whats-changed": {
    originalTitle: "What changed recently",
    originalSummary:
      "List recently changed documents and say who changed them and when.",
    title: "Revisar cambios recientes",
    summary:
      "Lista los documentos modificados recientemente e indica quién los cambió y cuándo.",
  },
  "who-owns-this": {
    originalTitle: "Who owns this",
    originalSummary: "Find who owns a document and when they last touched it.",
    title: "Identificar al responsable",
    summary:
      "Encuentra al propietario de un documento y cuándo lo modificó por última vez.",
  },
  "skill-creator": {
    originalTitle: "Write a skill",
    originalSummary:
      "Interview me about a skill I want, write it, and save it as a new `/` command.",
    title: "Crear una habilidad",
    summary:
      "Define contigo una habilidad, redacta sus instrucciones y guárdala como un nuevo comando «/».",
  },
};
const connectors: Record<string, Copy> = {
  parallel: {
    originalTitle: "Parallel Search",
    originalSummary:
      "Public-web search and source extraction. Free anonymous access for light use.",
    title: "Parallel Search",
    summary:
      "Búsqueda y extracción de fuentes en la web pública. Acceso anónimo gratuito para uso ligero.",
  },
  "parallel-authenticated": {
    originalTitle: "Parallel Search (API key)",
    originalSummary:
      "Public-web search and extraction using this deployment's Parallel API key.",
    title: "Parallel Search (clave API)",
    summary:
      "Búsqueda y extracción en la web pública con la clave API de Parallel de esta instalación.",
  },
  exa: {
    originalTitle: "Exa Search",
    originalSummary:
      "Public-web search and page reading. Free rate-limited access without a key.",
    title: "Exa Search",
    summary:
      "Búsqueda y lectura de páginas públicas. Acceso gratuito sin clave con límites de uso.",
  },
  "exa-authenticated": {
    originalTitle: "Exa Search (API key)",
    originalSummary:
      "Public-web search and page reading using this deployment's Exa API key.",
    title: "Exa Search (clave API)",
    summary:
      "Búsqueda y lectura de páginas públicas con la clave API de Exa de esta instalación.",
  },
  firecrawl: {
    originalTitle: "Firecrawl",
    originalSummary:
      "Public-web search and page scraping. Free access without a key offers search, scrape and parse.",
    title: "Firecrawl",
    summary:
      "Búsqueda y extracción de páginas públicas. El acceso gratuito sin clave permite buscar, extraer y analizar contenido.",
  },
  "firecrawl-authenticated": {
    originalTitle: "Firecrawl (API key)",
    originalSummary:
      "Public-web search and page scraping using this deployment's Firecrawl API key.",
    title: "Firecrawl (clave API)",
    summary:
      "Búsqueda y extracción de páginas públicas con la clave API de Firecrawl de esta instalación.",
  },
  "google-drive": {
    originalTitle: "Google Drive",
    originalSummary: "Files in the Drive of whoever is asking.",
    title: "Google Drive",
    summary: "Archivos de Google Drive de la persona que realiza la consulta.",
  },
  "google-workspace": {
    originalTitle: "Gmail and Google Calendar",
    originalSummary: "Mail and calendar of whoever is asking.",
    title: "Gmail y Google Calendar",
    summary: "Correo, calendario y reuniones de Google Meet de la persona que realiza la consulta.",
  },
  notion: {
    originalTitle: "Notion",
    originalSummary: "Pages and databases of whoever is asking.",
    title: "Notion",
    summary: "Páginas y bases de datos de la persona que realiza la consulta.",
  },
  routines: {
    originalTitle: "Routines",
    originalSummary:
      "Standing instructions a Bot runs on a schedule, as whoever scheduled them.",
    title: "Rutinas",
    summary:
      "Instrucciones que un asistente ejecuta periódicamente en nombre de quien las programó.",
  },
};
function localized<T extends { title: string; summary: string }>(
  item: T,
  copy: Copy | undefined,
): T {
  // A renamed or edited item belongs to its author, even if it retains a built-in id.
  if (
    !copy ||
    item.title !== copy.originalTitle ||
    item.summary !== copy.originalSummary
  )
    return item;
  return { ...item, title: copy.title, summary: copy.summary };
}
export function localizedSkill<
  T extends {
    slug: string;
    title: string;
    summary: string;
    origin?: string;
    ownerUserId?: string | null;
  },
>(item: T): T {
  if (item.ownerUserId || (item.origin && item.origin !== "catalogue"))
    return item;
  return localized(
    item,
    Object.hasOwn(skills, item.slug) ? skills[item.slug] : undefined,
  );
}
export function localizedConnector<
  T extends {
    key?: string;
    id?: string;
    title: string;
    summary: string;
    provenance?: string;
  },
>(item: T): T {
  if (item.provenance && item.provenance !== "first-party") return item;
  const key = item.key ?? item.id ?? "";
  return localized(
    item,
    Object.hasOwn(connectors, key) ? connectors[key] : undefined,
  );
}

/** Human-facing explanations; tool ids, schemas and model instructions stay canonical. */
const toolDescriptions: Record<string, string> = {
  "google-workspace/calendar_create_meet_event":
    "Programa una reunión personal de Google Meet en tu calendario principal y devuelve el enlace cuando Google lo confirma. Requiere aprobación.",
  "google-workspace/calendar_list_events":
    "Consulta los eventos de tu calendario principal entre dos fechas. Por defecto muestra los de hoy, en la zona horaria del calendario.",
  "google-workspace/gmail_read_message":
    "Lee un mensaje de Gmail por su identificador, incluidos su contenido y encabezados.",
  "google-workspace/gmail_search_messages":
    "Busca correos con la sintaxis de Gmail. Devuelve remitentes, destinatarios, asunto, fecha, resumen y etiquetas. Por defecto consulta el último día de la bandeja de entrada.",
  "google-workspace/gmail_send_reply":
    "Envía una respuesta de texto en un hilo de Gmail, en tu nombre. Esta acción modifica datos y requiere los permisos correspondientes.",
  "routines/create_routine":
    "Programa una instrucción periódica. Requiere una expresión cron de cinco campos y una zona horaria IANA; por defecto usa UTC. El intervalo mínimo es de 15 minutos. Publica el resultado en la conversación elegida y actúa como quien la programó.",
  "routines/update_routine":
    "Modifica una rutina propia: instrucciones, horario, zona horaria, conversación o estado. Los campos omitidos conservan su valor.",
  "routines/delete_routine":
    "Elimina una rutina propia de forma permanente. Para conservarla y detenerla temporalmente, desactívala con update_routine.",
  "routines/list_routines":
    "Lista tus rutinas, sus horarios, zonas horarias, próximas ejecuciones y resultados recientes.",
  "routines/create_trigger":
    "Agrega un activador por eventos a una tarea. Puede usar webhooks, correo, GitHub, Linear, Sentry, PagerDuty o Slack. Configura las credenciales desde la página de la tarea; nunca las pegues en el chat.",
  "routines/delete_trigger":
    "Elimina un activador de forma permanente. Su URL deja de funcionar y se revoca su clave.",
  "routines/list_triggers":
    "Lista los activadores de tus tareas, los eventos que escuchan, su estado y su dirección. No muestra claves.",
  "routines/pause_trigger":
    "Pausa un activador: recibe los eventos, pero no inicia tareas hasta que lo reanudes.",
  "routines/resume_trigger": "Reanuda un activador pausado.",
};
export function localizedTool<T extends { name: string; description: string }>(
  server: { id: string; provenance: string },
  tool: T,
): T {
  const key = `${server.id}/${tool.name}`;
  if (
    server.provenance !== "first-party" ||
    !Object.hasOwn(toolDescriptions, key)
  )
    return tool;
  return { ...tool, description: toolDescriptions[key] };
}
