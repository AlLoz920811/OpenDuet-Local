# Harness multiagente de OpenDuet

El chat `openduet` y el agente instalado `your-agent` disponen de un orquestador
que crea un grafo de tareas. Cada especialista ejecuta su propio ciclo de modelo
y herramientas con contexto independiente. Los resultados pasan por un evaluador
antes de desbloquear las tareas que dependen de ellos.

## Agentes y modelos

La opción `OPENDUET_MODEL_GENERATION=6.2` usa `gpt-6.2-sol` para los roles de
Sol y `gpt-6.2-astra` para arquitectura y auditoría. Requiere ambos despliegues
con el mismo nombre en el recurso Foundry configurado. El archivo `.env` del
agente LangGraph usa `BOT_MODEL=gpt-6.2-sol` para esa migración.
`OPENDUET_MODEL_GENERATION=previous` y `BOT_MODEL=gpt-6.1-sol` vuelven a los
despliegues anteriores tras reiniciar el servidor y recrear el contenedor.

| Agente | Modelo | Razonamiento | Función |
|---|---|---|---|
| Orquestador | GPT-6.1-Sol | medium | Descomponer, delegar y presentar el resultado |
| Arquitecto | GPT-6-Astra | high | Arquitectura y contratos; lectura del proyecto |
| Desarrollo | GPT-6.1-Sol | high | Implementación y pruebas con directivas AGENTS.md |
| Investigación | Gemini 4 Argon | medium | Investigación pública con Google Search |
| Azure | GPT-6.1-Sol | high | Skills de Azure, inventario y gastos reales; preparación de infraestructura autorizada |
| Operaciones | GPT-6.1-Sol | medium | Terminal, Git, Python y archivos autorizados |
| Navegación y escritorio (`visual`) | GPT-6.1-Terra | medium | Abrir sitios, inspeccionar páginas y operar aplicaciones autorizadas |
| Geoespacial | Gemini 3.8 Flash | low | Trabajar con datos geográficos y mapas mediante las herramientas concedidas |
| Memoria | GPT-6-Luna | low | Extracción y propuestas de registros de memoria |
| Productividad | GPT-6.1-Sol | medium | Correo, calendario, rutinas y operaciones de oficina concedidas |
| Evaluador | GPT-6.1-Sol | high | Aceptar o rechazar según criterios y evidencia real |

Los cuatro modelos OpenAI usan Responses API en el recurso Foundry configurado.
Argon y Flash utilizan Vertex. Argon dispone de Google Search.
Los agentes que comparten Sol también comparten su presupuesto de tokens del servidor.

El equipo de producción creativa completa los 22 roles. Dirección, Guion,
Modelado, Optimización, Programación y Publicación usan Sol. Arte, Animación
y Diseño usan Terra. Auditoría usa Astra y Auxiliar usa Luna. La vista
**Agentes** muestra la asignación vigente de cada rol.

## Flujo y límites

1. El orquestador llama a `run_multi_agent_workflow` con objetivo, tareas, roles,
   criterios de aceptación, dependencias y operaciones necesarias (`requiredTools`).
2. El servidor valida identificadores y rechaza ciclos, dependencias inexistentes
   y entradas de investigación dependientes de resultados privados. Contrasta las
   operaciones con el catálogo concedido al especialista antes de crear el flujo.
   Las visitas interactivas corresponden a Navegación y escritorio. La búsqueda
   con fuentes públicas corresponde a Investigación.
3. Ejecuta hasta dos tareas independientes. Un bloqueo en PostgreSQL serializa
   los especialistas que usan la computadora compartida, incluso entre bots.
   Las escrituras delegadas sobre un mismo archivo de Drive o libro de Excel
   esperan su turno. El trabajo independiente puede avanzar mientras tanto.
4. Guarda llamadas y resultados antes de avanzar. El evaluador recibe el resultado
   y las observaciones reales de herramientas, con sus argumentos, en una conversación
   independiente. El motor también entrega el estado y los resultados aceptados de
   las dependencias que completaron antes de iniciar la tarea actual.
5. Un rechazo admite una corrección. Solo un resultado aceptado desbloquea dependencias.

Los criterios técnicos declarados en `checks` se verifican sobre el JSON de
salida, el identificador de un recibo o la lectura de una ruta concreta. Cuando
también hay condiciones en lenguaje natural, el evaluador revisa su significado.
El flujo conserva su fecha de creación y la zona horaria local para interpretar
«hoy» al reanudarse.

El motor entrega el ID real del flujo al especialista y al evaluador. La evaluación
se ejecuta automáticamente cuando el especialista devuelve su resultado; no es una
herramienta que deba invocar ni una aprobación que pueda darse a sí mismo. Los
criterios de cada especialista describen su trabajo, mientras que el motor y Sol
se encargan del dictamen, el estado del flujo y la respuesta final en el chat.

Las correcciones de Azure y Geospatial conservan el checkpoint y sus resultados
observados. Una solicitud idéntica de herramienta durante la corrección reutiliza
el resultado completado y registra su llamada de origen; no vuelve a ejecutar una
operación para corregir un informe. Las acciones inciertas siguen sin repetirse.
La evidencia de las pruebas Azure llega completa al evaluador, incluyendo ausencia
previa, etiquetas y comprobaciones finales. Recuperar el diario mediante
`azure_read_test_evidence` no requiere permisos activos de creación ni llamadas a
Azure. Un resultado incompleto o sin respaldo sigue siendo rechazable.

La consulta de Investigación también guarda la respuesta observada de Vertex y
sus fuentes de grounding para el evaluador. Los enlaces escritos por el modelo
no sustituyen ese registro ni prueban por sí solos una consulta.

Cuando la vista previa de un recibo queda corta, el evaluador recibe el tramo
restante si cabe en el contexto o puede leer rangos del registro de esa tarea
con `read_observation`. Un dato que tampoco aparece en el original queda pendiente.

Para revisar un dictamen rechazado de Investigación u Operaciones, ejecuta el
siguiente comando desde `server` con los identificadores y el motivo de la revisión.

```sh
bun --env-file=../.env scripts/reevaluate-saved-evidence.ts <id-del-flujo> <id-de-la-tarea> "<motivo>"
```

Requiere acceso local al flujo y al modelo evaluador. La revisión conserva los criterios, los
intentos, los recibos y el dictamen anterior. Repetirla con la misma evidencia
y la misma versión devuelve el dictamen guardado. Solo se ejecuta el evaluador.

### Verificar lo pendiente de una investigación

En el chat original puedes pedir «verifica las afirmaciones pendientes con fuentes
oficiales». La herramienta `review_pending_research_claims` toma las afirmaciones
del dictamen guardado. El investigador registra las consultas que Vertex comunica,
los destinos HTTPS oficiales que pudo leer, el momento de lectura y pasajes del
documento. Los enlaces devueltos por el buscador y la prosa del modelo se guardan
por separado. Las fuentes oficiales adicionales se configuran por nombre de host
en `OPENDUET_RESEARCH_OFFICIAL_HOSTS`.

La revisión focalizada utiliza lecturas directas de páginas oficiales y excluye
el RSS en cada salto. El evaluador recibe únicamente las afirmaciones abiertas.
Un dictamen confirmado o contradicho incluye una cita literal comprobada contra
un pasaje guardado. Las referencias inaccesibles y los datos históricos que no
quedaron registrados pueden dejar la afirmación pendiente. El detalle del flujo
conserva cada ronda y su evidencia junto al resultado original.

Para iniciar la revisión de un rechazo antiguo que solo tiene un dictamen en prosa,
un operador puede fijar la lista original de afirmaciones y sus referencias en un
manifiesto. Desde `server` se usa
`bun --env-file=../.env scripts/review-pending-research.ts <flujo> <tarea> <manifiesto.json>`.

Las respuestas de instrucciones de proyecto conservan las guías completas y su
revisión, incluso cuando exceden el recorte habitual de herramientas. El límite
de contexto del modelo sigue aplicándose; no se entrega una revisión acompañada
de reglas incompletas.

Un flujo admite hasta 16 tareas y cada especialista dispone de 8 a 64 pasos
según su rol, con un máximo de dos intentos. El corte de ocho minutos por ejecución
es configurable con `OPENDUET_AGENT_TIMEOUT_MS`; `0` lo desactiva, como en esta
instalación. El flujo sigue respetando cancelación y pérdida de su bloqueo.
Se conservan hasta 200 eventos por flujo. Las conversaciones triviales pueden
responderse directamente sin abrir un flujo.

## Permisos y recuperación

- Cada acceso verifica propietario, bot y conversación. Los especialistas reciben
  únicamente las herramientas de su rol y los permisos existentes del usuario.
- Una acción que necesita aprobación queda en espera. El orquestador llama a
  `perform_workflow_action` con los tres identificadores devueltos; el servidor
  recupera los argumentos guardados y usa el control de aprobación existente.
  Después llama a `resume_multi_agent_workflow`.
- Al revalidar un comando aprobado, las lecturas previas de sus guías pasan por
  la política actual y la comparación de identidad se aplica al comando. Una
  lectura denegada o un cambio real del comando o destinatario sigue bloqueándolo.
- Los resultados completados se reutilizan. Una operación interrumpida después de
  empezar queda como incierta y no se repite automáticamente; requiere verificar
  su efecto antes de plantear otra acción.
- `cancel_multi_agent_workflow` cancela el trabajo restante; no deshace efectos.
- Tras reiniciar el servicio se puede reanudar desde el mismo chat. No existe un
  trabajador que reanude automáticamente todos los flujos al arrancar.
- Los fallos terminales conservan evidencia y bloquean sus dependencias.
- Todos los roles conservan sus observaciones al recibir una corrección del
  evaluador, con un máximo de dos intentos. Una pausa durante la corrección
  reanuda el segundo intento; no vuelve a evaluar el resultado rechazado.
- Programador conserva las salidas anteriores y vuelve a ejecutar las pruebas
  cuando cambia el código; sus comandos no usan la caché de consultas de Azure
  y Geoespacial. Las aprobaciones y las operaciones inciertas siguen protegidas.
- Investigador recibe los criterios y el feedback, conserva las fuentes
  verificadas por el proveedor y busca información adicional solo cuando hace
  falta. Los enlaces escritos por el modelo no se convierten en evidencia.
  Su respuesta guardada se reutiliza al reanudar antes de la evaluación.
- La evaluación es automática para todos los roles. Los especialistas no se
  aprueban a sí mismos ni publican el cierre: Sol reúne los resultados aceptados
  en el mismo chat y reporta cualquier bloqueo real.
- Las generaciones de OpenAI usan el presupuesto de salida configurado en
  `OPENDUET_OPENAI_OUTPUT_TOKENS` o `OPENDUET_MODEL_OUTPUT_TOKENS` (4096 por defecto).
  Si el proveedor confirma truncamiento por tokens, se permite una regeneración
  concisa dentro del mismo presupuesto. No se ejecutan llamadas parciales ni se
  repiten las herramientas ya completadas; otros rechazos no se reintentan.
- Memoria propone registros; no escribe recuerdos por su cuenta. Productividad
  no envía ni elimina correos. Investigación solo debe recibir información pública.
- Los flujos están disponibles en chats y rutinas autorizadas. Se excluyen las
  ejecuciones proactivas restringidas a lectura y la delegación recursiva.

## Estado y disponibilidad

- `GET /api/multi-agent`: últimos 50 flujos del usuario.
- `GET /api/multi-agent/:id`: tareas, estado, modelos, evaluaciones y resultados.
- `POST /api/multi-agent/:id/cancel`: cancelar un flujo propio.
- `GET /api/multi-agent/models`: asignaciones y última comprobación del proceso.
- `POST /api/multi-agent/models/check`: comprobación real, solo administradores;
  consume tokens. Devuelve HTTP 202; consultar `GET /models` hasta que `checking`
  sea `false`. Para OpenAI exige llamada de herramienta y continuación; para
  Argon exige búsqueda con fuentes. El estado vuelve a “sin comprobar” al reiniciar.
- El panel **Consumo** incluye los modelos y los roles multiagente registrados.

Persistencia: migración `0069_multiagent_workflows.sql`, tablas
`multi_agent_runs` y `multi_agent_resources`. No modifica correos ni memorias.
Código: `server/src/openduet/multiagent/`; integración: `server/src/index.ts`.

## Pruebas

`server/tests/multiagent.test.ts` verifica dependencias, concurrencia, evaluación,
cancelación, aislamiento, checkpoints, herramientas y rechazo de repetición.
`server/tests/multiagent.integration.test.ts` prueba PostgreSQL, permisos HTTP y
el ciclo nativo de aprobación “Allow once”. Usar una base aislada mediante
`TEST_DATABASE_URL`; nunca reconstruir la base activa para ejecutar pruebas.

Para probar la navegación desde el chat, pide «Abre https://example.com con el
especialista de navegación y dime el título que aparece». Para probar la
continuidad, escribe «Ejercicio ficticio. De 24 pedidos de Faro, 18 llegaron
a tiempo» y después «¿Cuántos llegaron tarde?».
