import { researchRoleOfTool } from "@openbot/shared/research";

type ToolDescription = readonly [action: string, name: string];

const actions: Record<string, ToolDescription> = {
  generate_image: ["generar imágenes", "Generador de imágenes"],
  get_preferences: ["consultar las preferencias de creación", "Preferencias de creación"],
  models_explore: ["consultar las opciones de generación", "Catálogo de opciones creativas"],
  show_generation_by_ids: ["mostrar la generación", "Visor de contenido generado"],
  generate_video: ["generar videos", "Generador de videos"],
  upscale_image: ["ampliar la resolución de la imagen", "Ampliador de imagen"],
  outpaint_image: ["extender el lienzo", "Ampliación del lienzo"],
  remove_background: ["quitar el fondo", "Recorte de fondo"],
  reframe: ["cambiar el encuadre", "Ajuste de encuadre"],
  motion_control: ["transferir el movimiento", "Control de movimiento"],
  upscale_video: ["ampliar la resolución del video", "Ampliador de video"],
  generate_3d: ["crear el modelo 3D", "Generador de modelos 3D"],
  generate_audio: ["generar audio", "Generador de audio"],
  generate_image_batch: ["generar las imágenes del lote", "Generador de imágenes"],
  generate_video_batch: ["generar los videos del lote", "Generador de videos"],
  generate_audio_batch: ["generar los audios del lote", "Generador de audio"],
  video_analysis_create: ["analizar el video", "Análisis de video"],
  video_analysis_status: ["revisar el análisis de video", "Seguimiento del análisis"],
  video_analysis_jobs: ["consultar los análisis de video", "Historial de análisis"],
  list_voices: ["consultar voces", "Catálogo de voces"],
  list_workspaces: ["consultar los espacios de trabajo", "Selector de espacios"],
  list_projects: ["consultar los proyectos", "Lista de proyectos"],
  get_project: ["revisar el proyecto", "Ficha de proyecto"],
  list_folders: ["listar las carpetas", "Explorador de carpetas"],
  list_project_assets: ["listar los archivos del proyecto", "Biblioteca del proyecto"],
  get_project_asset_source: ["recuperar el archivo de origen", "Lector de archivos"],
  get_project_asset_prompt: ["recuperar la descripción original", "Lector de descripciones"],
  get_presets: ["consultar plantillas", "Catálogo de plantillas"],
  get_preset_instructions: ["revisar la plantilla", "Guía de la plantilla"],
  render_animation: ["renderizar videos", "Renderizador de video"],
  render_preview: ["renderizar imágenes", "Renderizador de imágenes"],
  create_scene: ["crear escenas 3D", "Editor de escenas 3D"],
  animate_roll: ["animar la escena", "Animador de escenas"],
  job_status: ["consultar el progreso", "Monitor de progreso"],
  jobs_wait: ["consultar el progreso", "Monitor de progreso"],
  load_tools: ["preparar las herramientas", "Selector de herramientas"],
  run_multi_agent_workflow: ["coordinar a los especialistas", "Coordinador de especialistas"],
  research_public_question: ["investigar la pregunta", "Buscador de fuentes"],
  resume_multi_agent_workflow: ["retomar el trabajo", "Gestor de reanudación de tareas"],
  get_multi_agent_workflow: ["consultar el avance", "Panel de avance"],
  cancel_multi_agent_workflow: ["detener el trabajo", "Control de tareas"],
  perform_workflow_action: ["continuar con la acción delegada", "Gestor de acciones delegadas"],
  review_pending_research_claims: ["verificar los datos pendientes", "Verificador de datos"],
  google_search: ["buscar en la web", "Buscador web"],
  vertex_grounded_research: ["buscar información en la web", "Buscador web con fuentes"],
  computer_navigate: ["abrir una página web", "Navegador web"],
  computer_read: ["leer la página", "Lector de páginas web"],
  computer_click: ["hacer clic en la pantalla", "Puntero de pantalla"],
  computer_type: ["escribir en la pantalla", "Entrada de texto"],
  computer_key: ["usar el teclado", "Teclado"],
  computer_scroll: ["desplazar la vista", "Control de desplazamiento"],
  computer_snapshot: ["revisar la pantalla", "Visor de pantalla"],
  computer_list_files: ["listar archivos", "Explorador de archivos"],
  computer_read_file: ["leer un archivo", "Lector de archivos"],
  computer_write_file: ["guardar un archivo", "Escritor de archivos"],
  computer_run_command: ["ejecutar un comando", "Terminal de comandos"],
  computer_project_instructions: ["leer las instrucciones del proyecto", "Lector de instrucciones del proyecto"],
  load_project_memory: ["consultar la memoria del proyecto", "Memoria del proyecto"],
  recall_personal_memory: ["consultar la memoria", "Lector de memoria"],
  save_personal_memory: ["guardar una nota en la memoria", "Bloc de memoria"],
  open_app: ["abrir una aplicación", "Lanzador de aplicaciones"],
  list_windows: ["consultar las ventanas abiertas", "Lista de ventanas"],
  focus_window: ["enfocar una ventana", "Selector de ventanas"],
  click: ["hacer clic en la pantalla", "Puntero de pantalla"],
  type_text: ["escribir texto", "Entrada de texto"],
  snapshot: ["revisar la ventana", "Visor de ventanas"],
  press_key: ["usar el teclado", "Teclado"],
  press_keys: ["usar el teclado", "Teclado"],
  scroll: ["desplazar la vista", "Control de desplazamiento"],
  motion_list_skills: ["consultar las habilidades disponibles", "Catálogo de habilidades"],
  motion_read_skill: ["leer las instrucciones de una habilidad", "Guía de habilidades"],
  motion_creative_media: ["preparar la generación solicitada", "Generación multimedia"],
  motion_cotizar_medio: ["consultar el precio de la generación", "Cotización multimedia"],
  motion_consultar_generacion: ["consultar el estado de la generación", "Estado de la generación"],
  motion_verificar_medio: ["comprobar el archivo generado", "Verificación multimedia"],
  motion_verificar_duracion: ["verificar la duración del video", "Verificación del video"],
  show_outlook_table: ["mostrar una tabla de correos", "Tabla de correos"],
  show_app_access: ["revisar el acceso a las aplicaciones", "Panel de acceso a las aplicaciones"],
  suggest_replies: ["sugerir respuestas", "Asistente de respuestas"],
  make_page: ["preparar una página", "Editor de páginas"],
  start_task: ["iniciar una tarea", "Gestor de inicio de tareas"],
  add_tasks: ["agregar tareas", "Lista de tareas"],
  ask_person: ["pedir una aclaración", "Formulario de aclaración"],
};

const services = [
  [
    /\b(?:google[ _-]*(?:maps|places|routes)|geocoding(?: api)?|street[ _-]*view)\b/gi,
    "el servicio de mapas",
  ],
  [
    /\b(?:google[ _-]*earth[ _-]*engine|earth[ _-]*engine|alpha[ _-]*earth)\b/gi,
    "el servicio de análisis del terreno",
  ],
  [
    /\b(?:higgsfield|sora|veo[ _-]*\d+(?:\.\d+)?|runway|kling(?:[ _-]*ai)?)\b/gi,
    "el servicio de generación multimedia",
  ],
  [/\b(?:modelo|generador) de Veo\b/gi, "el servicio de generación multimedia"],
  [
    /\b(?:google[ _-]*search|bing[ _-]*search|firecrawl|exa(?:[ _-]*(?:ai|search))?)\b/gi,
    "el buscador web",
  ],
  [
    /\b(?:microsoft[ _-]*)?(?:azure(?:[ _-]*(?:openai|ai[ _-]*foundry|foundry))?|aws|amazon[ _-]*web[ _-]*services|google[ _-]*cloud(?:[ _-]*platform)?|gcp)\b/gi,
    "la plataforma en la nube",
  ],
  [
    /\b(?:vertex[ _-]*ai|gemini(?:[ _-]+(?:\d+(?:\.\d+)?|flash|argon))*|gpt[ _-]*\d+(?:\.\d+)?(?:[ _-]+(?:sol|astra|terra|luna|mini))?|chatgpt(?:[ _-]+api)?|openai(?:[ _-]+api)?|anthropic(?:[ _-]+api)?|claude(?:[ _-]+(?:sonnet|opus|haiku)(?:[ _-]+\d+(?:\.\d+)?)?)?)\b/gi,
    "el modelo de lenguaje",
  ],
  [/\b(?:google[ _-]*calendar|outlook[ _-]*calendar)\b/gi, "el calendario"],
  [
    /\b(?:gmail|(?:microsoft[ _-]*)?outlook(?:[ _-]*personal)?|microsoft[ _-]*graph|exchange(?:[ _-]*online)?)\b/gi,
    "el servicio de correo",
  ],
  [
    /\b(?:google[ _-]*drive|one[ _-]*drive|dropbox|share[ _-]*point)\b/gi,
    "el almacenamiento de archivos",
  ],
  [/\b(?:google[ _-]*docs|microsoft[ _-]*word)\b/gi, "el editor de documentos"],
  [
    /\b(?:google[ _-]*sheets|(?:microsoft[ _-]*)?excel(?:[ _-]*live)?)\b/gi,
    "la hoja de cálculo",
  ],
  [
    /\b(?:google[ _-]*slides|(?:microsoft[ _-]*)?power[ _-]*point)\b/gi,
    "el editor de presentaciones",
  ],
  [
    /\b(?:microsoft[ _-]*teams|slack|discord|whatsapp|telegram)\b/gi,
    "el servicio de mensajería",
  ],
  [/\b(?:eleven[ _-]*labs)\b/gi, "el servicio de voz"],
  [/\b(?:twilio)\b/gi, "el servicio de llamadas y mensajes"],
  [/\b(?:blender(?:[ _-]*local)?)\b/gi, "el editor de escenas 3D"],
  [/\b(?:notion|confluence)\b/gi, "el espacio de notas"],
  [/\b(?:github|gitlab|bitbucket)\b/gi, "el repositorio de código"],
  [
    /\b(?:visual[ _-]*studio[ _-]*code|vs[ _-]*code)\b/gi,
    "el editor de código",
  ],
  [
    /\b(?:(?:google[ _-]*)?chrome|microsoft[ _-]*edge|firefox)\b/gi,
    "el navegador",
  ],
  [/\b(?:windows[ _-]*desktop|windows)\b/gi, "el escritorio"],
  [
    /\b(?:cortex[ _-]*db|copilot[ _-]*kit(?:[ _-]*intelligence)?)\b/gi,
    "la memoria del asistente",
  ],
  [/\b(?:jira|trello|asana)\b/gi, "el tablero de tareas"],
  [/\b(?:stripe|paypal)\b/gi, "el servicio de pagos"],
  [
    /\b(?:composio|arcade|google[ _-]*workspace|microsoft[ _-]*365)\b/gi,
    "las aplicaciones conectadas",
  ],
  [/\bWord\b/g, "el editor de documentos"],
  [/\bTeams\b/g, "el servicio de mensajería"],
  [/\bEdge\b/g, "el navegador"],
] as const;

const serviceNames = services.map(
  ([pattern, label]) =>
    [
      new RegExp(
        "(?:\\b(?:el|la|los|las|un|una) +)?(?:\\b(?:API|plataforma|servicio) +de +)?" +
          pattern.source,
        pattern.flags,
      ),
      label,
    ] as const,
);

// Protect literal code, links and addresses while translating the surrounding prose.
const literals =
  /(`{3,}[\s\S]*?(?:\n {0,3}`{3,}|$)|~{3,}[\s\S]*?(?:\n {0,3}~{3,}|$)|`[^`\n]*`|https?:\/\/[^\s<>()]+|\/api\/[^\s<>()]+|[A-Za-z]:\\[^\s<>()]+|[\w.+-]+@[\w.-]+\.[\w-]+)/g;

export function decisionLanguage(text: string): string {
  const clean = text
    .replace(/https?:\/\/[^\s«»()<>"']+|(?:\/api\/|\/v\d+\/)[^\s«»()<>"']+/gi, "el destino seleccionado")
    .replace(/\bmcp__[\w-]+__[\w-]+\b/gi, name => chatToolAction(name));
  return clean.split(/([\w.+-]+@[\w.-]+\.\w+)/g).map((part,i)=> i%2 ? part :
    chatServiceLanguage(part).replace(/\b(?:Google|Microsoft|Amazon)\b/gi,"el servicio conectado")).join("");
}

export function chatServiceLanguage(text: string): string {
  return text
    .split(literals)
    .map((part, index) =>
      index % 2
        ? (/^`(?:mcp__higgsfield__\w+|higgsfield\/\w+|higgsfield)`$/i.test(part)
            ? (part.toLowerCase() === "`higgsfield`" ? "el servicio de generación multimedia" : chatToolAction(part.slice(1, -1))) : part)
        : serviceNames
            .reduce<string>(
              (value, [pattern, name]) => value.replace(pattern, name),
              part.replace(/\b(?:mcp__higgsfield__|higgsfield\/)[\w-]+/gi, (name) => chatToolAction(name)),
            )
            .replace(/\bde el\b/gi, "del")
            .replace(/\ba el\b/gi, "al")
            .replace(
              /(^|[.!?]\s+)(el |la |las )/g,
              (_match, before: string, article: string) =>
                before + article[0]!.toUpperCase() + article.slice(1),
            ),
    )
    .join("");
}

function describeTool(name: string): ToolDescription {
  if (/^higgsfield\/[\w-]+$/i.test(name)) name = "mcp__" + name.replace("/", "__");
  const [prefix, vendor, ...tool] = name.toLowerCase().split("__");
  const key = (prefix === "mcp" ? tool.join("_") : name)
    .replace(/([a-z])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .replace(/-/g, "_");
  if (Object.hasOwn(actions, key)) return actions[key]!;
  const role = researchRoleOfTool(vendor ?? "", key);
  if (role)
    return role === "search" ? ["buscar en la web", "Buscador web"] : ["leer una página web", "Lector de páginas web"];
  const target = vendor ?? "";
  const combined = target + " " + key;
  const write =
    /(?:^|_)(?:create|update|modify|save|write|add|insert|edit|patch|append|reply|send)(?:_|$)/.test(
      key,
    );
  if (/maps|routes|places|geocod|street_view/.test(combined))
    return /route|directions/.test(key)
      ? ["calcular una ruta con el servicio de mapas", "Planificador de rutas"]
      : ["consultar el servicio de mapas", "Visor de mapas"];
  if (/earth_engine|earth-engine|alphaearth|earth_area/.test(combined))
    return ["analizar el terreno", "Analizador del terreno"];
  if (/weather|clima/.test(combined))
    return ["consultar el pronóstico del tiempo", "Pronóstico del tiempo"];
  if (/higgsfield|multimedia|generate_video|generate_image/.test(combined))
    return /status|poll|get|list/.test(key)
      ? ["consultar el avance de la generación multimedia", "Monitor de generación multimedia"]
      : ["usar el servicio de generación multimedia", "Generador multimedia"];
  if (/calendar|events?/.test(key))
    return write ? ["actualizar el calendario", "Editor de calendario"] : ["revisar el calendario", "Visor de calendario"];
  if (/gmail|outlook|email|mail|inbox/.test(combined))
    return /draft/.test(key)
      ? ["preparar un borrador de correo", "Editor de borradores"]
      : /(?:send|reply)/.test(key)
        ? ["enviar un correo", "Envío de correo"]
        : ["revisar el correo", "Lector de correo"];
  if (/teams|slack|discord|whatsapp|telegram/.test(combined))
    return write ? ["enviar un mensaje", "Mensajería"] : ["revisar las conversaciones", "Visor de conversaciones"];
  if (/spreadsheet|excel|sheets/.test(combined))
    return write
      ? ["actualizar una hoja de cálculo", "Editor de hojas de cálculo"]
      : ["consultar una hoja de cálculo", "Lector de hojas de cálculo"];
  if (/presentation|slides|powerpoint/.test(combined))
    return write ? ["editar una presentación", "Editor de presentaciones"] : ["consultar una presentación", "Visor de presentaciones"];
  if (/comment/.test(key))
    return write ? ["agregar un comentario", "Editor de comentarios"] : ["consultar los comentarios", "Lector de comentarios"];
  if (/document|docs/.test(combined))
    return write ? ["editar un documento", "Editor de documentos"] : ["leer un documento", "Lector de documentos"];
  if (/drive|dropbox|storage|files?/.test(combined))
    return write ? ["guardar un archivo", "Escritor de archivos"] : ["consultar archivos", "Explorador de archivos"];
  if (/elevenlabs|speech|tts|audio|voice/.test(combined))
    return ["usar el servicio de voz", "Servicio de voz"];
  if (/azure|google_cloud|google-cloud|resource|subscription/.test(combined))
    return write
      ? ["actualizar la infraestructura en la nube", "Gestor de infraestructura"]
      : ["consultar la infraestructura en la nube", "Visor de infraestructura"];
  if (/notion|notes|confluence/.test(combined))
    return write ? ["actualizar una nota", "Editor de notas"] : ["consultar las notas", "Lector de notas"];
  if (/blender|scene|render/.test(combined)) return ["trabajar con la escena 3D", "Taller de escenas 3D"];
  if (/github|gitlab|repository/.test(combined))
    return write ? ["actualizar el repositorio", "Editor de repositorios"] : ["consultar el repositorio", "Explorador de repositorios"];
  if (/routine|schedule/.test(combined))
    return write ? ["programar una tarea", "Programador de tareas"] : ["consultar las tareas programadas", "Agenda de tareas"];
  if (/skill/.test(key)) return ["consultar una habilidad", "Catálogo de habilidades"];
  if (/search|browse/.test(key)) return ["buscar información", "Buscador de información"];
  return write
    ? ["aplicar el cambio solicitado", "Gestor de cambios"]
    : ["ejecutar la acción necesaria", "Asistente de operaciones"];
}

export function chatToolAction(name: string): string {
  return describeTool(name)[0];
}

export function chatToolName(name: string): string {
  const qualified = /^([\w-]+)\/([\w-]+)$/.exec(name);
  return describeTool(qualified ? `mcp__${qualified[1]}__${qualified[2]}` : name)[1];
}

export function chatToolPlan(names: string[], objective = ""): string {
  const topic = taskProgress(objective);
  const specificTools = names.filter((name) => name !== "load_tools");
  if (topic && !specificTools.length) return topic;
  const actions = [...new Set((specificTools.length ? specificTools : names).map(chatToolAction))].slice(0, 2);
  return actions.length
    ? "Voy a " + new Intl.ListFormat("es").format(actions) + "."
    : topic ?? "Voy a revisar tu solicitud.";
}

/** Describe the task without repeating raw prompts, identifiers, links or service names. */
export function taskProgress(objective: string, role?: string): string | undefined {
  const topic = objective.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  if (/\b(calculadora|calculos?|operaciones aritmeticas)\b/.test(topic)) {
    if (role === "architect") return "Voy a definir cómo funcionarán los cálculos.";
    if (role === "auditor") return "Voy a probar las operaciones y los casos límite.";
    if (role === "disenador") return "Voy a diseñar la pantalla y los controles de la calculadora.";
    if (role === "publicador") return "Voy a preparar el archivo de la calculadora para compartirlo.";
    if (role === "developer" || role === "programador")
      return "Voy a implementar los cálculos y el manejo de la división por cero.";
    if (!role) return "Voy a preparar la calculadora y probar sus operaciones.";
  }
  if (/\b(correos?|buzon|gmail|outlook)\b/.test(topic)) {
    if (/\b(responde|redacta|redactar|borrador|respuesta)\b/.test(topic))
      return "Voy a preparar el borrador del correo.";
    if (/\b(resume|resumir|resumen)\b/.test(topic))
      return "Voy a resumir los correos y destacar lo que requiere atención.";
    return "Voy a revisar los correos relacionados con la solicitud.";
  }
  if (/\b(eventos?|calendario|agenda)\b/.test(topic)) {
    if (/\b(actualiz\w*|modific\w*|cambi\w*|reprogram\w*)\b/.test(topic))
      return "Voy a revisar la cita y ajustar el horario solicitado.";
    if (/\b(crea\w*|agend\w+|program\w*)\b/.test(topic))
      return "Voy a comprobar los datos de la cita antes de agendarla.";
    return "Voy a revisar el calendario para las fechas solicitadas.";
  }
  if (/\b(rutina\w*|recordatorio\w*|tarea programada)\b/.test(topic))
    return "Voy a comprobar cuándo debe ejecutarse la tarea.";
  if (/\b(latex|ecuaciones?|formulas?)\b/.test(topic))
    return "Voy a revisar la fórmula y comprobar cómo se muestra.";
  if (/\b(ruta\w*|indicaciones|trayecto\w*)\b/.test(topic))
    return "Voy a comprobar el trayecto y las opciones para llegar.";
  if (/\b(mapas?|ubicacion|lugares|coordenadas)\b/.test(topic))
    return "Voy a ubicar el lugar y comprobar sus datos.";
  if (/\b(animacion|video|guion|escena|modelo 3d|propuesta visual)\b/.test(topic)) {
    if (role === "guionista") return "Voy a definir qué ocurre en cada parte del guion.";
    if (role === "animador") return "Voy a preparar el movimiento y revisar el ritmo de la escena.";
    if (role === "modelador") return "Voy a preparar los elementos y la composición de la escena.";
    if (role === "artista") return "Voy a definir el estilo y preparar la propuesta visual.";
    return "Voy a preparar el contenido visual que pediste.";
  }
  if (/\b(pendientes|decisiones|contexto)\b/.test(topic) && /\bproyecto\b/.test(topic))
    return "Voy a recuperar las decisiones y los pendientes del proyecto.";
  if (/\b(investig\w*|fuentes|evidencia|afirmaciones)\b/.test(topic))
    return "Voy a contrastar la información con sus fuentes.";
  if (/\b(fallo\w*|error\w*|depura\w*)\b/.test(topic))
    return "Voy a buscar dónde falla y cómo comprobar la corrección.";
  if (/\b(hoja de calculo|excel|sheets)\b/.test(topic))
    return "Voy a revisar los datos y las fórmulas de la hoja.";
  if (/\b(html|web|codigo|repositorio|interfaz)\b/.test(topic))
    return "Voy a revisar qué parte del proyecto necesita el cambio.";
}
