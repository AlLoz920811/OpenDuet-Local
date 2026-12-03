# Motion Creative en OpenDuet

**Motion Creative** es el equipo creativo de OpenDuet. Sus especialistas se ejecutan dentro del flujo del bot `openduet`. La tabla registra la configuración heredada. Consulta `GET /api/multi-agent/models` para conocer los modelos y herramientas configurados en la instancia activa.

Cada trabajo nuevo usa Gemini 4 en Vertex AI. Si un modelo falla por facturación, credenciales, cuota u otro error de inferencia, el equipo pasa a GPT‑6.2 en Foundry y después a Claude en AWS Bedrock. La [tabla de Motion Creative](../../motion_creative_agents.md) recoge las asignaciones por especialista. El flujo guarda el nivel de respaldo con sus recibos, resultados y aprobaciones para continuar al reanudarse. Si se agotan los tres niveles, el orquestador responde «El equipo creativo no está disponible. Favor de contactar a soporte técnico.».

| Perfil | Modelo / esfuerzo | Trabajo | Herramientas permitidas por el perfil | Skills principales |
|---|---|---|---|---|
| Director | gpt-6.1-sol / high | Brief, capítulos, criterios y decisiones de integración | Lectura de archivos e instrucciones | cinematic-storyboard, codex-archify |
| Guionista | gpt-6.1-sol / high | Referencias, storyboard y continuidad | Lectura y escritura de archivos | cinematic-storyboard, codex-pdf-pdf |
| Artista | gpt-6.1-terra / high | Imágenes y coherencia visual | Archivos, navegador y escritorio; generación solamente si está conectada y concedida | cinematic-media-pipeline, codex-imagegen, Higgsfield importada |
| Modelador | gpt-6.1-sol / high | Geometría y cámaras Blender | Archivos, escritorio, Blender local y terminal del equipo compatible; Host Access cuando esté concedido | blender-motion-graphics, cinematic-storyboard |
| Animador | gpt-6.1-terra / high | Movimiento entre referencias | Archivos, navegador, escritorio, Blender y terminal del equipo compatible; otros conectores concedidos | cinematic-media-pipeline, blender-motion-graphics, Higgsfield importada |
| Optimizador | gpt-6.1-sol / medium | Decodificación, carga y fluidez | Archivos, navegador y terminal del equipo compatible, con FFmpeg/FFprobe verificados | scroll-film-runtime, cinematic-media-pipeline, codex-playwright |
| Programador | gpt-6.1-sol / xhigh | Runtime de scroll y reproducción | Archivos, navegador y terminal del equipo compatible; Host Access cuando esté concedido | scroll-film-runtime, codex-playwright |
| Diseñador | gpt-6.1-terra / high | UI adaptable y accesibilidad | Archivos, navegador y escritorio | codex-impeccable, codex-web-design-guidelines, scroll-film-runtime |
| Auditor | gpt-6-astra / high | Revisión independiente | Lectura y navegador; sin escritura ni terminal | codex-review-agent, codex-web-design-guidelines, codex-playwright, cinematic-storyboard |
| Publicador | gpt-6.1-sol / medium | Preparación, publicación autorizada y recuperación | Archivos, terminal del equipo compatible y consulta Azure; publicación solo mediante capacidad externa concedida | github-repo, codex-azure-resource-lookup, codex-azure-validate, codex-azure-deploy, codex-azure-storage |
| Auxiliar | gpt-6-luna / medium | Inventario y trazabilidad | Lectura de archivos e instrucciones | cinematic-storyboard, cinematic-media-pipeline |

Todos reciben `motion_list_skills` y `motion_read_skill`: únicamente muestran las skills asignadas al perfil que estén concedidas actualmente a OpenDuet. Los permisos del bot, la política del equipo y el alcance del usuario siguen aplicando. Un nombre de modelo configurado no acredita acceso: revisar el estado real de modelos antes de una ejecución.

## Paquete de generación multimedia

El [inventario de modelos creativos](../../creative_model_table.md) alimenta una selección por operación. Se mantienen los parámetros del encargo y el permiso de cada herramienta. El respaldo se activa por cada generación, con el conector y el esquema del modelo elegido.

| Operación | Primera opción | Respaldos compatibles |
|---|---|---|
| Imagen | Nano Banana 2 Lite para creación rápida y GPT Image 2.6 Sunburst para alta resolución o detalle | Nano Banana 2 Lite en otra conexión, GPT Image 2.5 Sunburst y Flare, Seedream 5.0 Flash y Z-Image Turbo según formato |
| Edición de imagen | GPT Image 2.6 Sunburst Edit | GPT Image 2.5 Sunburst Edit y Nano Banana 2 Lite Edit |
| Animación | Kling 3.0 Pro | Seedance 2.5, MiniMax H3 y Kling 3.0 Turbo Pro. Para video desde texto, Seedance 2.5 también tiene respaldo mediante Higgsfield |
| Avatar con locución | Kling Avatar v2 Pro | Kling Avatar v2 Standard con el mismo retrato y audio |
| Locución | Eleven v4 mediante la conexión directa de voz | Eleven v4 mediante WaveSpeedAI, con el mismo ID de voz |
| Audio generativo | Seed Audio 1.0 | Seed Audio 1.5 y Mirelo para audio que parte de texto |
| Transferencia de movimiento | Kling 3.0 Pro Motion Control | Kling 2.6 Pro Motion Control |
| Edición de video | Kling O3 Pro | Kling O3 Standard y MiniMax H3 según los requisitos de formato y sonido |
| Extensión de video | MiniMax H3 Video Extend | Seedance 2.5 Video Extend |

La cotización se guarda por modelo. Se omiten opciones incompatibles, inaccesibles o con saldo confirmado por debajo del precio. Una autorización corresponde al modelo y a los parámetros cotizados. La ejecución siguiente usa la autorización habitual de su propio conector. Un envío con resultado incierto queda pendiente hasta reconciliar el recibo. Los flujos de avatar con adjuntos privados mantienen la ruta de carga y aprobación asignada al chat. Si se agotan las rutas compatibles, el orquestador muestra el aviso específico de la operación, como «Servicio de animación no disponible. Favor de contactar a soporte técnico.».

Para videos con una duración final definida, OpenDuet decodifica el archivo y mide el reloj del MP4 antes de publicarlo en el chat. Si sobran fotogramas, recorta la copia local. Si falta un margen de hasta tres fotogramas a 24 fps, sostiene el último fotograma. Comprueba de nuevo la duración y el formato solicitados. Una entrega guardada puede volver a verificarse con su recibo dentro del chat original.

## Flujo de trabajo

El orquestador principal conserva su configuración y es el único planificador. Usa `run_multi_agent_workflow`, persiste el DAG y recibe los resultados; Director propone decisiones y nunca vuelve a delegar. Emplear solo los roles necesarios, hasta 16 tareas por plan.

```mermaid
flowchart TD
  O[Orquestador OpenDuet] --> X[Auxiliar: inventario]
  X --> D[Director: brief y aceptación]
  D --> G[Guionista: referencias y capítulos]
  G --> A[Artista: imágenes]
  G --> B[Modelador: Blender]
  G --> U[Diseñador: interfaz]
  A --> M[Animador: transiciones]
  B --> M
  M --> P[Programador: runtime]
  U --> P
  P --> V[Optimizador: mediciones]
  V --> Q[Auditor: revisión]
  Q --> R[Publicador: entrega autorizada]
```

Las dependencias aceptadas desbloquean trabajo posterior. El evaluador del workflow decide aceptación o reintento; Auditor aporta evidencia independiente, no se autoaprueba. Persistir IDs, estado, intentos y artefactos; reanudar por workflow ID con `resume_multi_agent_workflow` después de resolver una limitación. Usar `perform_workflow_action` solamente conforme a su esquema y permisos vigentes. No repetir publicaciones ni generaciones sin verificar primero el intento anterior.

Para recuperar un fallo de proveedor ya diagnosticado, `resume_multi_agent_workflow` admite `retryFailedTaskIds` con los IDs fallidos específicos. Conserva los resultados aceptados y registra el reintento. No permite reabrir tareas canceladas, evaluadas, con resultado final, con pasos agotados o con acciones pendientes/inciertas. Omitir ese campo al reanudar una espera normal; no crear otro DAG para repetir trabajo ya aceptado.

Cada tarea tiene `id`, `role`, `objective`, `acceptance` y `dependsOn`. El resultado del especialista conserva el contrato del runtime: `text`, `evidence[]`, `artifacts[]` y, cuando aplique, `sources[]`. Los manifiestos JSON son archivos incluidos en `artifacts`, no campos inventados del resultado. Una referencia `frame19` identifica una imagen; no significa 19 fps. Separar IDs de referencias, intervalos lógicos del capítulo, segundos de video y fotogramas renderizados.

## Instalación local reproducible

Las cuatro skills nuevas viven en `skills/`: `cinematic-storyboard`, `blender-motion-graphics`, `cinematic-media-pipeline` y `scroll-film-runtime`. El provisionador incluye sus `SKILL.md` y recursos de texto, excluye cachés y enlaces simbólicos, y copia paquetes inmutables por hash al workspace del bot mediante la API del equipo.

También ofrece `--instructions-only`: registra las instrucciones y los recursos textuales completos con nombres y hashes, disponibles mediante `motion_read_skill`, sin efectuar solicitudes de archivos al equipo. Este modo es útil cuando la copia requiere aprobación conversacional. Los scripts fuente siguen disponibles en el repositorio; ejecutarlos en el workspace requerirá una copia autorizada cuando realmente se necesite. El modo no declara rutas ejecutables ni archivos copiados inexistentes.

```powershell
bun --no-env-file scripts/provision-motion-skills.ts --url http://127.0.0.1:3001 --instructions-only --dry-run
bun --no-env-file scripts/provision-motion-skills.ts --url http://127.0.0.1:3001 --instructions-only --apply
```

No necesita `--reviewed-guides` porque no escribe archivos. La salida identifica `delivery:"embedded-text"`, `embeddedResources` y la limitación de ejecución del validador. Para comprobar idempotencia, repetir el dry-run con el mismo modo.

Ejecutar desde la raíz del repositorio con Bun instalado y OpenDuet iniciado:

```powershell
bun --no-env-file scripts/provision-motion-skills.ts --url http://127.0.0.1:3001 --dry-run
```

La URL local es obligatoria y no admite credenciales ni redirecciones. Si el servidor requiere sesión, proporcionar `OPENDUET_SESSION_COOKIE` en el entorno del proceso mediante el mecanismo seguro habitual; no incluir cookies en argumentos, archivos versionados o mensajes. El script no imprime credenciales ni lee archivos `.env`. Las reglas `requireUser`, propiedad de skill y acceso al bot las aplica el servidor.

Revisar `register`, `grant`, `resources`, `missingProfileSkills` y `guides`. Leer los `AGENTS.md` del workspace indicados en `guides` a través de `computer_read_file` o de la interfaz del equipo. Si hay guías, utilizar el valor exacto `reviewedGuides` del dry-run tras leerlas:

```powershell
bun --no-env-file scripts/provision-motion-skills.ts --url http://127.0.0.1:3001 --apply --reviewed-guides <SHA256_DEL_DRY_RUN>
```

Si no hay guías aplicables, omitir `--reviewed-guides`. El script vuelve a comparar su contenido y pasa la revisión correspondiente a cada escritura; un cambio de guías obliga a revisar de nuevo. Sin `--apply`, siempre es dry-run. Este modo consulta catálogos, archivos e instrucciones, y puede dejar auditoría de lectura; no copia archivos ni modifica skills o grants.

La instalación usa estas rutas existentes:

- `GET /api/plugins` y `GET /api/plugins/for/openduet`: catálogo y concesiones actuales.
- `POST /api/computers/openduet/files/read`, `/project-instructions`, `/write`: lectura, revisión y copia de recursos.
- `POST /api/plugins/skills`: skill privada (`global:false`) con `slug`, `title`, `summary`, `instructions`.
- `POST /api/plugins/grants`: `{kind:"skill",ref:slug,agentId:"openduet"}`.

Los recursos quedan en `skills/openduet-motion/<slug>/<hash>/` dentro del equipo del bot. Su ruta se incorpora a las instrucciones para resolver referencias relativas. Primero se copian y verifican bytes; después se registran y conceden las skills. Las concesiones incluyen las dependencias de perfil ya instaladas, sin revocar otras. `tools` se omite deliberadamente para conservar declaraciones existentes: ese campo acepta referencias MCP concretas `serverId/toolName`, no nombres de programas, requisitos inventados ni credenciales. La API no dispone de un campo `requires` para instalar software.

Si la política requiere aprobación conversacional para `computer_write_file`, una petición directa del provisionador puede ser rechazada: copiar desde una conversación del bot con su aprobación normal y volver a verificar, o elegir expresamente el modo de texto embebido. No modificar la política para ocultar el rechazo. En modo de archivos, el registro se realiza después de la copia verificada, por lo que un fallo inicial de escritura no instala skills incompletas.

Repetir el comando es idempotente: los recursos idénticos se conservan; un archivo distinto bajo el mismo hash provoca error. Una skill ajena con el mismo slug se conserva y bloquea el registro. No se cambian otros bots, conectores ni configuración global. Una interrupción puede dejar paquetes copiados antes del registro; el siguiente dry-run identifica lo pendiente. No se hacen borrados automáticos ni rollback sobre trabajo concurrente.

## Capacidades reales y límites

Una skill es una instrucción, no un conector. `codex-imagegen`, Higgsfield y Sites importadas no otorgan los servicios disponibles en la aplicación Codex. Confirmar herramientas reales, grants y cuenta antes de generar o publicar; informar la ausencia, sin simular archivos finales. No lanzar trabajos pagados como parte del provisionamiento.

Blender requiere un conector concedido y operativo o el ejecutable comprobado en el equipo que ejecutará `bpy`. La instalación del host Windows no garantiza disponibilidad en el equipo aislado. Verificar del mismo modo FFmpeg, FFprobe y el navegador de pruebas. Preservar `.blend`, scripts, semillas, referencias, renders previos y evidencia de comparación.

La integración incluida es [Blender local](blender-local.md): CLI con escenas declarativas nuevas y previews, sin Python arbitrario del modelo ni acceso a la escena interactiva. El paquete `ffmpeg` del Dockerfile del equipo administrado incorpora FFmpeg y FFprobe; verificar las versiones del contenedor activo, pues modificar el Dockerfile no actualiza un contenedor existente por sí solo.

El runtime de Motion Creative permite `computer_run_command` sólo a los perfiles `computer:"execute"`, sujeto al gateway, los permisos y el backend configurado: un equipo administrado puede ofrecer terminal; Local Chrome la deshabilita. Hay que verificar el backend activo antes de afirmar disponibilidad. Host Access es independiente: `host_run_command` necesita conexión nativa, una carpeta concedida, su sandbox y confirmación; sus comandos funcionan sin red. Consultar `/api/multi-agent/models` para conocer las herramientas expuestas, que por sí solas no prueban una ejecución. Publicador dispone de consultas Azure de lectura y no recibe una mutación nativa de Azure por incorporar esta arquitectura.

## Verificación y operación

1. Validar las cuatro skills con `quick_validate.py` de skill-creator, si está instalado en el host. Ejecutar también el validador y sus regresiones:

   ```powershell
   python skills/cinematic-storyboard/scripts/validate_storyboard.py skills/cinematic-storyboard/references/storyboard.example.json --root .
   python -m unittest discover -s skills/cinematic-storyboard/scripts -p 'test_*.py' -v
   ```

2. Tras aplicar, repetir `--dry-run`: `register`, `grant` y `resources` deben quedar vacíos. Revisar cualquier dependencia de perfil faltante; no confundir instalación con disponibilidad de herramientas.
3. Consultar `GET /api/multi-agent/models`: comprobar modelos, readiness y asignaciones de perfiles. `POST /api/multi-agent/models/check` requiere administrador y realiza verificaciones reales del proveedor; reservarlo para una comprobación autorizada y esperar `checking:false`.
4. Pedir al orquestador una prueba pequeña con evidencias locales, por ejemplo inventario → storyboard → auditoría. Comprobar en `GET /api/multi-agent/` y `GET /api/multi-agent/<id>` los roles ejecutados, dependencia, intentos, evidencia y estado terminal. Un plan descrito en texto no demuestra delegación.

   `bun --no-env-file scripts/verify-motion-delegation.ts http://127.0.0.1:3001 --run` inicia una prueba textual de seis perfiles con proveedores reales y consume tokens. Para observar una prueba existente sin reenviarla, usar `--observe <carpeta-de-evidencia>`. El HTTP 200 del chat puede ser sólo el acuse de una ejecución asíncrona; el verificador espera tareas aceptadas y respuesta final persistida. Esta prueba no acredita producción de medios ni despliegue.

   Antes de un reintento selectivo, usar `--observe <carpeta-del-último-fallo> --expect-recovery auditor`. Guarda otra carpeta de evidencia y verifica que se conserve el mismo workflow, los resultados previos y sus intentos, que sólo se reinicie Auditor y que el orquestador guarde una respuesta nueva. El observador sólo consulta; la reanudación se solicita desde el chat mediante la herramienta normal.
5. Para una producción completa, revisar cuadros inicial/final e intermedios, continuidad geométrica, avance y retroceso, autoplay hasta el final, entrada manual y resize. Medir pausas, cuadros presentados, latencia de seek, memoria y carga. Registrar navegador y viewport; emulación móvil no equivale a Safari/iPhone físico.
6. Publicar únicamente cuando el usuario haya autorizado destino y alcance y se haya aceptado la evidencia. Publicador prepara recuperación, verifica cuenta y destino, y después comprueba versión activa y medios. Un HTTP 200 no verifica por sí solo el recorrido.

El resultado se considera parcial si faltan conectores, modelo accesible, render real o pruebas de interacción. Reportar esa frontera junto con los artefactos verificados, sin presentarla como trabajo terminado.
