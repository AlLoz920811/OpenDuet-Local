# Subagente Azure

El rol `azure` usa `gpt-6.1-sol` con razonamiento `high`. El orquestador delega las
consultas de Azure con `run_multi_agent_workflow`; el motor guarda las llamadas,
evalúa la evidencia y devuelve el resultado para reunirlo en el mismo chat.

## Skills y herramientas

`azure_list_skills` ofrece únicamente las skills Azure/Entra/Foundry concedidas
actualmente al bot padre. `azure_read_skill` carga una completa cuando hace falta,
revalidando su concesión. No se inyectan todas las instrucciones en cada llamada.
El panel Agentes permite desplegar la lista asignada. Revocar una skill del bot
padre la retira también del especialista en su siguiente lectura.

Las herramientas `azure_query_resources` y `azure_query_costs` ejecutan consultas
estructuradas de solo lectura mediante Azure CLI en el servidor. Los argumentos
son validados, no se usa un shell y no se ofrecen comandos arbitrarios del host.
Resource Graph obtiene inventario y conteos; Cost Management consulta ActualCost,
con período UTC explícito, paginación, moneda y aviso de retraso de facturación.
No se mezclan monedas ni se convierten errores o resultados parciales en ceros.
Las herramientas no crean recursos, cambian cuotas, IAM, presupuestos ni sesiones.

El rol también conserva las herramientas aprobadas de archivos y terminal del
entorno aislado para preparar infraestructura. Ese entorno **no hereda** la sesión
Azure del servidor: un despliegue posterior requiere comprobar su autenticación,
alcance y autorización mediante el flujo normal. La prueba de inventario y gastos
no valida la capacidad de aprovisionamiento.

## Configuración

- `OPENDUET_AZURE_OWNER_ID`: propietario autorizado a usar la sesión Azure local.
- `OPENDUET_AZURE_SUBSCRIPTIONS`: UUID de suscripciones autorizadas, separados por comas.
- Azure CLI debe estar instalado y autenticado para esa cuenta en el servidor.

Sin propietario o suscripciones válidos las consultas se rechazan. Se verifica
la identidad de suscripción antes de cada consulta y se reusa la sesión existente,
sin copiar credenciales al modelo o al contenedor. Un error de cuota se informa
sin reintentos automáticos. La cancelación del flujo alcanza el proceso CLI.

En Windows, el adaptador ejecuta Azure CLI con IPv4 y conserva la validación TLS.
Cost Management identifica al cliente como `OpenDuetAzure`. Los errores del
proveedor se devuelven como observaciones fallidas explícitas (`available: false`),
con estado y espera solicitada cuando existen, para conservar el inventario ya
obtenido y permitir una respuesta parcial honesta. No son mutaciones inciertas.
Los argumentos inválidos y denegaciones de alcance continúan rechazándose antes
de invocar Azure. Nunca se exponen errores crudos, credenciales ni cuerpos HTTP.

La nueva asignación comparte la cuota y telemetría de Sol con los demás roles;
no necesita otro despliegue del modelo ni aumenta los límites existentes.

## Prueba limitada de creación y eliminación

`azure_test_resource_group` ejecuta exclusivamente una autorización local de
`OPENDUET_AZURE_GROUP_TEST_FILE`. El JSON fija propietario, bot, chat, suscripción,
tenant, región, nombre aleatorio `rg-openduet-test-YYYYMMDD-<16 hex>`, nonce y
autorización del usuario. El modelo no puede elegir nombres ni comandos.

La prueba comprueba identidad y ausencia del destino, conserva el inventario
anterior, crea un grupo vacío etiquetado y verifica su estado. La limpieza exige
ID y etiquetas coincidentes y cero recursos dentro; espera la eliminación y
comprueba ausencia e inventario posterior. Solo se comparan IDs y metadatos
básicos, no configuraciones completas. No es un aprovisionador general.

El diario persistente impide volver a crear al repetir una prueba finalizada.
El informe incluye el inventario de grupos previo y la respuesta observada de
creación con etiquetas y estado, además de los eventos y diferencias finales.
`azure_read_test_evidence` recupera ese diario desde el servidor sin ejecutar
Azure CLI, modificar archivos ni iniciar limpieza. Verifica propietario, bot,
chat y suscripción, incluso si el permiso de mutación ya está revocado. El modelo
no necesita una ruta ni un ID de flujo y recibe los errores de lectura como
evidencia no disponible, sin confundirlos con operaciones inciertas en Azure.
Los informes antiguos recuperan las observaciones de creación desde el diario
original sin reescribirlo. La respuesta conserva fechas y distingue historia de
una comprobación actual; no presenta un diario incompleto como prueba terminada.

En tareas limitadas a recuperar evidencia guardada o leer un archivo, Azure no
realiza preparación de skills ni consultas en la nube. Para operar en Azure sí
consulta sus skills. El evaluador conserva los criterios explícitos: una petición
de solo lectura no implica por sí misma prohibir lecturas locales de instrucciones,
pero una restricción explícita de herramientas continúa siendo obligatoria.

Un rechazo del informe conserva las observaciones y llamadas del intento anterior.
La corrección puede reutilizar resultados idénticos ya completados; no repite la
creación para reparar el texto. El evaluador recibe la evidencia completa y el
orquestador reúne el resultado aceptado en el mismo chat sin pedir referencias que
el servidor ya puede resolver. El límite de dos intentos y los controles de
acciones pendientes o inciertas permanecen activos.

Una recuperación solo permite revisar y limpiar el mismo grupo. La limpieza
autorizada sobrevive a la cancelación del modelo; los fallos o diferencias de
inventario quedan explícitos y nunca se presentan como éxito. Una caída completa
del servidor requiere retomar la limpieza con el diario; no se inicia un proceso
programado ni se borran recursos desconocidos.

La concesión es específica de la prueba solicitada, no una autorización permanente
para crear otros grupos. Al terminar, se revoca con `authorized: false` en el
archivo local. Sus archivos privados deben excluirse de publicación.

## Verificación

Pruebas de límites de propietario y suscripción, revocación de skills, paginación,
costos por moneda, rechazo de datos incompletos y ejecución con Sol high:
`bun test server/tests/azure-agent.test.ts server/tests/multiagent.test.ts`.

La prueba temporal, sus límites de propiedad, recuperación y limpieza se verifican
con `bun test server/tests/azure-group-test.test.ts` usando Azure CLI simulado.

Los comprobantes de la prueba real de chat se guardan en
`output/azure-agent-20261111/`. La implementación se aplica a la instalación local;
no se publica ni despliega OpenDuet en Azure.
