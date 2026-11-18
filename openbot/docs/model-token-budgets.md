# Presupuesto de tokens de los modelos

El chat integrado, las rutinas, el programador, el investigador de Vertex y las
llamadas de títulos, enrutamiento y resumen de voz tienen límites locales. El
harness LangGraph aplica la misma política a OpenAI, Claude y Gemini.

| Variable | Valor por defecto | Función |
|---|---:|---|
| `OPENDUET_MODEL_TPM` | 24000 | Tokens estimados de entrada + salida reservados por minuto |
| `OPENDUET_MODEL_RPM` | 20 | Peticiones por minuto; además espacia las llamadas |
| `OPENDUET_MODEL_INPUT_TOKENS` | 22000 | Presupuesto de instrucciones, herramientas e historial; cada llamada también reserva su salida dentro de TPM |
| `OPENDUET_MODEL_OUTPUT_TOKENS` | 4096 | Techo de salida; se respetan límites menores de cada tarea |
| `OPENDUET_MODEL_MAX_WAIT_MS` | 90000 | Tiempo máximo para esperar admisión |

`MAX_WAIT_MS=0` espera capacidad sin vencimiento total; la cancelación del usuario
sigue interrumpiendo la cola. `OPENDUET_AGENT_TIMEOUT_MS=0` quita el corte por
tiempo transcurrido de flujos, especialistas, verificaciones y turnos en segundo
plano. Los límites de pasos, permisos y controles de conexión se conservan.

En esta instalación, Azure asigna 100000 TPM/100 RPM a Sol y 50000 TPM/50 RPM
a Terra, Astra y Luna. `OPENDUET_OPENAI_TPM=40000` y `OPENDUET_OPENAI_RPM=40`
se aplican a cada proceso. El servidor y LangGraph comparten Sol: 40000 + 40000
= 80000 TPM y 80 RPM, dejando 20% de margen conjunto. Los otros tres modelos
solo se ejecutan en el servidor y disponen de 40000 TPM/40 RPM cada uno.
`OPENDUET_OPENAI_INPUT_TOKENS=35904` aprovecha el contexto disponible dejando
4096 tokens de salida dentro de los 40000 TPM del proceso. Cada llamada sigue
reservando entrada y salida antes de enviarse; no se amplía la cuota por minuto.
Gemini conserva su cuota local anterior; la ampliación autorizada fue de Azure.
Si se añade otro proceso o se cambia el modelo del contenedor, se debe repartir
de nuevo la cuota: estos límites no son una cola distribuida entre procesos.

El techo de salida incluye razonamiento. Cuando una llamada no fija una salida,
se le asignan 2048 tokens. Se conservan los modelos y esfuerzos de razonamiento
configurados. El coordinador continúa con 1536 y el programador con 2048.

Los catálogos grandes de herramientas se envían como un directorio breve. El
modelo usa `load_tools` para obtener hasta seis contratos completos a la vez;
todos los ejecutores conservan sus validaciones, permisos y aprobaciones. La
selección se deriva del turno actual y no se comparte entre conversaciones.
Una conversación con pocas herramientas conserva sus contratos directamente.

Las habilidades elegidas con `/` viajan como identificadores del turno, tanto en
el chat como en las tareas. El servidor los valida contra las habilidades actuales
del Bot y precarga hasta seis herramientas declaradas que ya estén concedidas.
Así evita la clasificación redundante y el primer `load_tools`. Un identificador
desconocido vuelve a la selección normal; nunca concede acceso. El contexto temporal
del chat se retira también al fallar o cancelar. Las continuaciones conservan su
contexto capturado. Sin selección explícita, el clasificador solo recibe habilidades
que declaran herramientas concedidas: las de instrucciones siguen instaladas, pero
no pueden alterar la oferta de herramientas.

El historial del modelo usa un objetivo blando de `TPM / 2 - salida máxima` para
dejar capacidad a un segundo paso en la misma ventana. Solo omite turnos antiguos
completos; conserva el turno actual, instrucciones y pares de llamada/resultado,
y avisa al modelo de las omisiones. El historial almacenado no cambia. Si el
contenido obligatorio supera ese objetivo, se admite hasta el límite duro original.
Por ello las consultas grandes o simultáneas todavía pueden esperar en cola.
No se cambian cuotas, reservas, separación entre procesos ni tratamiento de 429.

Los adaptadores de chat envían `strict: false` para contratos de herramientas
con campos opcionales (salvo contratos explícitamente estrictos del servidor).
Esto evita que Responses convierta campos opcionales en obligatorios y fuerce
identificadores inventados o ramas vacías. Se conservan los esquemas originales,
la validación local, la revisión de versiones y las aprobaciones. `make_page`
acepta la rama de contenido no utilizada vacía y una revisión vacía al crear;
no descarta contenido ni permite editar sin una revisión vigente.
Véase [el comportamiento de strict en Responses](https://developers.openai.com/api/docs/guides/function-calling#strict-mode).

El catálogo visual también se carga bajo demanda con `get_ui_schema`: el
renderer conserva todos los componentes, pero solo se envían los esquemas de
los componentes pedidos. Esto elimina decenas de miles de tokens de contexto
fijo en preguntas que no requieren una interfaz. La carga puede añadir un paso
de modelo a tareas que usen herramientas.

Para cambiar un proveedor sustituye `MODEL` por `OPENAI`, `ANTHROPIC` o `GOOGLE`.
Son presupuestos de la aplicación, no aumentos de la cuota contratada. La
estimación usa bytes UTF-8/3 y una reserva para medios; no es un contador de
facturación ni garantiza evitar todos los 429. Las variables de la instalación
ajustan los valores por defecto a las cuotas efectivamente asignadas.

Las colas se comparten por proveedor, modelo y endpoint **dentro de cada proceso**:
coordinador, programador y trabajos auxiliares del servidor comparten cuota.
El contenedor LangGraph tiene su propia cola. Si varios procesos o aplicaciones
usan el mismo despliegue, reparte su presupuesto entre ellos. Los límites y los
429 del proveedor prevalecen; se respeta `Retry-After`, con una pausa mínima de
60 segundos tras agotar cuota. La aplicación no reinicia agentes ni reproduce
acciones para reintentar una respuesta parcial.

El historial persistido no cambia. Cuando hace falta espacio, se omiten turnos
antiguos completos solo del contexto enviado, conservando los mensajes de
sistema, el turno actual y el último turno que obtuvo directivas de proyecto.
Un aviso indica al modelo que debe recuperar el contexto faltante o pedirlo.
No se recortan resultados ni se separan llamadas de herramientas de sus respuestas.
Si las instrucciones, las herramientas y el turno actual no caben, la petición
se rechaza antes de gastar cuota; hay que consultar archivos/correos por partes.

Los registros `model-context-budget` contienen solo cantidades, sin prompts,
correos, credenciales ni contenido de archivos. Las pruebas usan relojes falsos
y respuestas sintéticas para comprobar cuota compartida, cancelación, reintentos,
contexto y streaming sin consumir servicios reales.

Referencia: [cuota de Azure OpenAI](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/quota).
# Panel de consumo

La sección **Consumo** (`/usage`) está en la barra lateral de escritorio y en el
menú de administración de pantallas pequeñas. Solo los administradores pueden
consultar `/api/model-usage`, porque las cuotas se comparten entre usuarios.

El panel actualiza cada dos segundos los modelos del servidor y del harness
instalado.

Los cuatro modelos OpenAI de la arquitectura registran sus contadores al crear
el cliente multiagente, antes de recibir llamadas. La ejecución reutiliza esos
mismos contadores; los roles que comparten Sol no crean mediciones adicionales.
El cliente de Investigación registra Argon de la misma forma. La inicialización
no llama al proveedor ni reserva tokens: muestra cero solicitudes y consumo cero
medidos por el proceso. Un servicio inaccesible o una respuesta sin datos de uso
continúan apareciendo como medición desconocida o parcial, no como cero.

Cuando un modelo tiene varias mediciones, como Sol en Servidor y Agente, su fila
muestra un total de tokens de entrada y salida y el consumo de los últimos 60 s.
«Ver desglose por origen» abre las mediciones individuales con sus fechas de
inicio, cuotas y colas independientes. La expansión se conserva al actualizar.
Los totales suman los acumulados desde el reinicio de cada servicio, no un periodo
común de facturación. Si falta una fuente o hay respuestas sin datos de uso,
se indica un total parcial; un consumo desconocido no se convierte en cero.

### Costo estimado en USD

Cada modelo muestra su costo, precios de entrada/salida por millón de tokens y
enlace a la fuente oficial. El encabezado suma todos los modelos de la arquitectura,
independientemente del filtro visible; Servidor y Agente se suman una sola vez.
Al expandir un modelo se muestra también el costo de cada origen.

La presentación principal empareja **Tokens consumidos** con **Gasto acumulado
estimado**, por modelo, origen y total general. Las tarifas y su fórmula se
consultan al abrir «Tarifas y cálculo». Ambos indicadores usan la misma selección
de mediciones: una fuente sin solicitudes reporta 0 tokens y 0 USD; una fuente sin
telemetría o con respuestas sin uso reportado conserva valores desconocidos.
El periodo visible termina en la última actualización y comienza en el último
reinicio de cada servicio. Estos contadores en memoria no recuperan el historial
anterior a los reinicios ni representan un cargo confirmado en la factura cloud.

La fórmula es `(entrada × precioEntrada + salida × precioSalida) / 1_000_000`.
Se usan tokens reportados, no reservas de cuota ni el contador total con un precio
promedio. El cálculo conserva la precisión y redondea el importe principal a cuatro
decimales. El desglose de entrada/salida conserva hasta ocho decimales para evitar
sumas aparentemente contradictorias por redondeo. Un importe principal positivo
menor a 0.0001 USD se identifica como tal.

`shared/model-pricing.ts` contiene las tarifas de referencia verificadas el
2026-11-09: Sol 2/10, Astra 10/50, Luna 0.10/0.50, Terra 1/5 y Argon 4/20
USD por millón de tokens de entrada/salida. OpenAI usa Global Standard de contexto
corto en Azure; Argon usa la tarifa de lista de Vertex Global antes de créditos.
La promoción de Argon devuelve el 50% del gasto elegible hasta el 30/11/2026;
no se descuenta de esta estimación ni se cambia el precio de los acumulados al
vencer la promoción. Las fuentes están junto a cada tarifa. Actualizar esta tabla
requiere volver a verificar esas fuentes; no se consultan proveedores al abrir el panel.

Si falta una fuente o hay respuestas sin datos de uso, la suma se marca parcial.
Sin precio conocido o sin ninguna medición utilizable, se muestra `—`, nunca cero.
Una fuente que reporta cero solicitudes sí permite estimar cero. Los modelos nuevos
no heredan tarifas por coincidencias parciales de nombre. La estimación no ajusta
caché, contexto largo, promociones, impuestos, cargos de herramientas ni descuentos
negociados; no sustituye una factura. Los acumulados se reinician con cada servicio.

El catálogo incluye todos los modelos de referencia de `shared/model-providers.json`,
el modelo del paquete, los modelos seleccionados por la configuración (incluidos
voz y transcripción si están habilitados) y cualquier modelo descubierto en las
métricas. Se deduplica por proveedor y modelo. No es un listado de todos los modelos
vendidos por los proveedores ni una comprobación de acceso en la cuenta. Listar un
modelo no inicializa un presupuesto, no genera solicitudes y no cambia la selección.

- **Activo:** tiene solicitudes admitidas o en cola desde el inicio del servicio.
- **Sin uso:** no tiene solicitudes registradas; también incluye referencias del
  catálogo que no están seleccionadas. No supone consumo global cero.
- **Sin medición disponible:** un servicio configurado no entrega métricas o ha
  completado respuestas sin informar su consumo. Las cifras desconocidas son `—`.

Los filtros por estado conservan la selección durante las actualizaciones. Si un
harness se desconecta, se mantienen sus modelos conocidos y se ocultan sus métricas
anteriores, hasta que una lectura nueva confirme la recuperación. Los presupuestos
de dos servicios o despliegues que usan el mismo modelo permanecen separados.

Las métricas disponibles muestran:

- Tokens de entrada, salida y total **reportados por el proveedor**, acumulados
  desde el inicio de cada proceso y durante los últimos 60 segundos. Una respuesta
  sin información de uso no se contabiliza como cero.
- Tokens **reservados** en la ventana móvil de 60 segundos y límites locales de
  tokens y solicitudes por minuto. Las reservas incluyen la salida máxima y no son
  una medida de facturación ni de saldo disponible en la cuenta del proveedor.
- Solicitudes pendientes y espera estimada para admitir la primera de la cola,
  incluyendo el enfriamiento indicado por el proveedor. Nuevas solicitudes pueden
  modificar la espera; salir de la página no cancela la cola.

Cada proceso conserva sus propios contadores y límites. Se reinician al reiniciar
el servicio; no se reconstruye uso anterior ni se mide consumo de otras aplicaciones.
Un harness desconectado se muestra como no disponible. El endpoint `/usage` del
harness exige el mismo token del agente que `/ag-ui`; solo devuelve identificadores
de modelo y contadores, sin prompts, claves ni URLs de despliegue.

## Modelo del contenedor local

El agente LangGraph local usa `BOT_PROVIDER=openai`, `BOT_MODEL=gpt-6.1-sol`,
`BOT_RESPONSES_API=true` y `BOT_REASONING_EFFORT=medium` en `.env`.
`docker-compose.override.yml` reutiliza `OPENDUET_FOUNDRY_API_KEY` para la clave
OpenAI del contenedor, con `OPENAI_API_KEY` como alternativa. No copies claves en
esta documentación. El endpoint debe ofrecer ese identificador de despliegue.

Tras cambiar el modelo, recrea `agent-langgraph` y reinicia la API para actualizar
también su catálogo. Para la instalación local con API fuera de Docker,
`AGENT_ENDPOINT_ALLOWED_HOSTS=localhost:4201` permite únicamente ese destino del
agente; no requiere habilitar todos los hosts privados. Comprueba `/health`, una
llamada real a herramientas desde el chat y la fuente **Agente** en **Consumo**.
Sonnet 4.5 permanece como referencia del catálogo, sin seleccionar ni ejecutar.

Los comandos sujetos a aprobación funcionan tanto en `/channel/:channelId` como
en `/bot?agent=...`. La vista directa registra su conversación mediante
`/api/bot-chat/:agentId` y utiliza el mismo chat para aprobar y seguir la respuesta
reanudada. Los hilos anteriores se vinculan sin copiar ni borrar mensajes, solo
después de comprobar su pertenencia al usuario en Intelligence. Una caída del
servicio no sustituye el historial ni genera un hilo sin propietario. Los hilos
vinculados a otro usuario, asistente o conversación eliminada se rechazan.

