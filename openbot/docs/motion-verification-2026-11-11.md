# Verificación de Motion Creative — 11 de noviembre de 2026

## Alcance

Implementación local de los once perfiles de Motion Creative en el bot `openduet`, con modelos, herramientas y skills por rol. No modifica ni publica el sitio Memorial y no ejecuta generaciones pagadas de medios.

La asignación completa se encuentra en [motion-graphics-agents.md](motion-graphics-agents.md) y en `server/src/openduet/multiagent/motion.ts`. El orquestador principal administra el DAG; los especialistas no crean otros agentes.

## Instalación comprobada

- Cuatro skills privadas registradas y concedidas a `openduet`: `cinematic-storyboard`, `blender-motion-graphics`, `cinematic-media-pipeline` y `scroll-film-runtime`.
- Entrega `embedded-text`: instrucciones y recursos de texto con sus nombres y hashes. No se afirma que los scripts estén copiados al equipo del bot.
- Once perfiles con todas sus skills asignadas disponibles en la consulta del runtime.
- Blender local registrado con `status`, `create_scene`, `inspect_scene` y `render_preview`; ver [límites de Blender local](blender-local.md).
- Equipo administrado activo en el puerto 4100, navegador Chromium y terminal controlada por el gateway. Host Access nativo es una capacidad diferente.
- FFmpeg y FFprobe 6.1.1-3ubuntu5 instalados en el contenedor activo. Dockerfile actualizado para futuros builds; imagen no reconstruida ni publicada durante esta tarea.

## Evidencia de ejecución

### Blender

Creación, inspección y render reales de una escena aislada con esfera verde, suelo y cámara animada. Archivo `.blend`: 109,085 bytes, 24 fotogramas a 24 fps. Preview PNG: 320 × 180, 62,029 bytes. El preview fue inspeccionado visualmente. No equivale a un video completo.

Evidencia local: `data/motion-blender-verification/bc38b505ac67042959bd3889/4890879c-d3dd-4d0a-afa4-1d2fe11e8d9d/`.

### FFmpeg

Video sintético de dos segundos, 48 fotogramas a 24 fps, H.264/yuv420p. Versión 640 × 360 de 240,939 bytes convertida a 320 × 180 de 22,664 bytes. Reducción del 90.59% con reducción de resolución; no es una comparación a calidad o resolución idénticas. Decodificación completa y posición `faststart` verificadas.

Informe: `output/motion-verification/ffmpeg-report.json`. No se reinició el contenedor para la instalación.

### Delegación real

Workflow: `578f3e47-d61d-43c3-8b47-bfcfefb24aae`.

Conversación local: `http://localhost:3010/channel/channel_2e7895bb-2c03-45c2-9fdb-129759246783`.

Se solicitó una propuesta textual controlada con seis roles y tres referencias hipotéticas, sin archivos fuente, generación, comandos, publicaciones ni contactos externos. El orquestador creó el DAG real y persistió los estados en PostgreSQL.

La primera ejecución aceptó Auxiliar, Director, Guionista, Artista y Programador. Las llamadas reales `motion_list_skills` y `motion_read_skill` quedaron registradas. Auditor falló al iniciar con un HTTP 400 del proveedor, sin llamadas a herramientas; se conservan los cinco resultados aceptados y la respuesta final que informa el fallo.

Tres pruebas acotadas posteriores con Astra respondieron, pero no reprodujeron la transformación completa del catálogo. El primer reintento real identificó `invalid_function_parameters` en `tools[11].parameters`: la conversión JSON Schema → Zod → JSON Schema duplicaba el patrón UUID de `blender-local/inspect_scene` dentro de `allOf`, que el proveedor rechazó. La compatibilidad debe verificarse sobre el esquema que realmente recibe el modelo, manteniendo la validación original en el servidor.

La normalización compatible elimina únicamente conjunciones redundantes/compatibles, expresa tuplas homogéneas con longitud exacta y deja los valores por defecto en el validador del servidor. Pasaron las comprobaciones reales del esquema transformado con Astra (inspección) y Sol (creación/preview, sin ejecutar herramientas).

El segundo reintento terminó el workflow en `completed`: seis tareas aceptadas. Auditor quedó en intento 3, mientras Auxiliar, Director, Guionista, Artista y Programador conservaron exactamente sus resultados, evaluaciones e intento 1. Las llamadas propias de Auditor `motion_list_skills` y `motion_read_skill` quedaron completadas en PostgreSQL. Su informe distingue propuestas de evidencia visual y señala una ambigüedad menor sobre la integración de la sombra de la persona.

El observador comprobó el mismo workflow y `sourceRunId`, historial preservado y ausencia de nuevos eventos en las cinco tareas ya aceptadas. El cierre definitivo exige `RUN_FINISHED` y `TEXT_MESSAGE_END` del mismo turno y relee los mensajes después: la respuesta persistida de 929 caracteres coincide exactamente con los 59 fragmentos de texto. Resultado: `replyPersisted:true`, `chatCompletion.confirmed:true`, `accepted:true`, `recovery.ok:true`, `violations:[]` y `ok:true`; código de salida 0. El run del cierre es `23865fb5-54ba-45eb-93ee-1a7f41d92e5d`.

Evidencia: `output/motion-verification/2026-11-11T11-37-54-930Z/`.

Evidencia definitiva: `recovery-2026-11-11T11-54-23-564Z-a0dee4b2/recovery-2026-11-11T12-16-02-422Z-09782f45/` dentro de esa carpeta; consultar `chat-completion.json`, `summary.json` y `reply.txt`. Una observación anterior terminó al recibir el primer fragmento del chat: se conserva y queda reemplazada como prueba de cierre por este informe con eventos terminales. Los informes de los fallos previos permanecen intactos.

## Verificaciones de código e interfaz

- Runtime, recuperación, presupuestos, asignaciones, compatibilidad de esquemas y Blender: 88 pruebas aprobadas, 1,129 aserciones. Son pruebas automatizadas con transportes simulados; se distinguen de los probes y la delegación reales anteriores.
- Panel de Agentes: 10 pruebas y 53 aserciones aprobadas.
- Observador de delegación: 21 pruebas y 48 comprobaciones aprobadas, incluida la distinción entre fragmentos persistidos y respuesta final confirmada.
- Storyboard: siete regresiones del validador; ejemplo y cuatro skills validados.
- Typecheck de servidor y aplicación aprobados. Compilación Vite de la aplicación aprobada.
- Chrome mediante Playwright: 11 perfiles de Motion Creative visibles junto a los perfiles previos; apertura real de configuración, skills, herramientas y detalle del workflow. Sin nombres `undefined` ni desbordamiento horizontal en 1440 × 1000 y 390 × 844. La comprobación móvil es emulación, no un dispositivo físico.
- Capturas: `output/playwright/motion-agents-desktop.png`, `motion-agents-mobile.png` y `motion-workflow-mobile.png`.

En la primera ejecución conjunta de tests, un fixture excedió cinco segundos porque usaba el espaciado real por defecto de 20 RPM. Se aisló su transporte simulado con una política temporal propia; no se ampliaron timeouts ni límites de producción. La suite conjunta posterior aprobó los 88 tests.

## Fronteras

- Skills de Higgsfield e imagegen disponibles como instrucciones; conector nativo y cuenta de generación no configurados en OpenDuet. Las conexiones de Codex no se transfieren automáticamente.
- La prueba de delegación evalúa propuestas y contratos; no acredita un sitio producido, rendimiento en dispositivos ni una publicación.
- La integración Blender crea escenas declarativas nuevas y previews. No ofrece Python arbitrario, edición de la escena interactiva ni render de video completo.
- Cualquier publicación o generación pagada requiere el destino, herramientas y autorización correspondientes.
