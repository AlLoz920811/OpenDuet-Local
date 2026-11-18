# Edición de oficina en OpenDuet

Las diez skills importadas están adaptadas al entorno de OpenDuet. Una skill
declara las herramientas que necesita; cada herramienta requiere además una
concesión al agente. `server/scripts/configure-office-editing.ps1` configura
las seis skills de servicios y Excel abierto conservando una copia de sus
instrucciones anteriores en `output/office-connections/skill-backups`.

## Google Drive, Docs, Sheets, Slides y comentarios

El conector `google-drive` implementa 23 herramientas mediante las API oficiales.
Se habilitan Drive, Docs, Sheets y Slides en el proyecto del cliente OAuth.
Para editar archivos existentes y comentar se solicita el alcance `drive`;
`drive.file` solo cubriría archivos creados o seleccionados para la aplicación.
El conector no expone borrado de archivos, cambio de permisos ni publicación.
Las credenciales siguen en el almacén cifrado por usuario. Reconectar Drive
no exige modificar los permisos de Gmail ni de Calendar.

Docs y Slides usan `requiredRevisionId` para rechazar cambios basados en una
revisión obsoleta. Sheets opera sobre rangos A1 de hasta 5000 celdas y matrices
acotadas; RAW conserva texto literal y USER_ENTERED interpreta fórmulas.
Sheets no ofrece una condición atómica por revisión para esta escritura:
leer inmediatamente antes de cambiar y limitar los rangos en colaboración.
Los resultados grandes indican truncamiento y requieren una lectura acotada.
Las creaciones devuelven identificador y metadatos compactos; no se reintentan
automáticamente operaciones con efectos.

Las herramientas `batch_update_document`, `batch_update_spreadsheet` y
`batch_update_presentation` anuncian `requests` al modelo como una cadena JSON
que contiene el array oficial. Esto conserva los campos internos de Google al
convertir el contrato al esquema estricto del modelo. El adaptador acepta también
arrays de clientes anteriores; valida entre 1 y 100 operaciones y hasta 100 KB
antes de contactar al proveedor. Un request vacío (`{}`) se rechaza localmente;
Google valida los campos específicos de cada operación. Las revisiones y las
aprobaciones normales siguen siendo obligatorias cuando correspondan.

Los comentarios requieren cita y ubicación verificadas. Pueden aparecer sin
anclaje visual en el editor. Comentar o responder en documentos compartidos
puede notificar a colaboradores y pasa por la comprobación de envío del harness.

## Excel abierto en Windows

`excel-live` es un adaptador local, ejecutado por el servidor Windows, que usa
el modelo de objetos oficial de Excel mediante PowerShell 5.1 en STA.
No depende del complemento ChatGPT ni abre una conexión desde el contenedor
Linux a la pantalla de Windows. El agente llama a las herramientas del servidor.

Requisitos: Excel de escritorio instalado, un libro abierto en la misma sesión
de Windows y `OPENDUET_EXCEL_OWNER_ID` igual al ID del usuario local autorizado.
Sin propietario configurado, con otro actor o fuera de Windows, falla cerrado.
El acceso de red del servidor debe conservar su configuración local.

Flujo: `list_open_workbooks` → `read_range` → `write_range`/`format_range`
con `expectedHash` → `recalculate_workbook` → lectura → `save_workbook`.
Usar el identificador exacto devuelto: un libro de OneDrive puede aparecer con
URL de OneDrive en lugar de la ruta local. Si hay varias instancias independientes
de Excel, el puente trabaja con la que está registrada como activa en COM;
no adivina otra instancia ni abre archivos para encontrar el libro.

El hash cubre valores y fórmulas del rango, no todos los formatos del libro.
Se serializan las llamadas del puente sin cambiar opciones globales de Excel.
Las fórmulas nuevas se limitan a referencias y funciones locales
revisadas; no se permiten macros, DDE ni funciones de red mediante esta herramienta.
No altera las políticas de macros de Excel. Guardar conserva también otros
cambios pendientes del libro: debe formar parte del encargo del usuario.
Cerrar Excel hace que las herramientas informen que debe abrirse de nuevo.

## Validación

`server/scripts/verify-office-editing.ts google` crea objetos privados sintéticos,
edita y relee sus resultados. Persiste IDs y rechaza repetir una creación incierta.
El modo `excel <identificador>` solo acepta el libro `prueba-excel-live.xlsx`.
Estos son comandos explícitos de operador: prueban el adaptador y lecturas con
concesiones; no simulan una autorización del usuario en una conversación.
Las escrituras normales del agente siguen pasando por las aprobaciones del harness.
Al definir una prueba delegada, limita las operaciones sobre el documento al
conector de oficina y permite por separado la preparación del catálogo
(`load_tools`) y la lectura de la skill. Exigir que incluso la preparación use
solo `excel-live` contradice el mecanismo de carga de herramientas del harness.
El especialista `productivity` recibe las escrituras de oficina revisadas cuando
el agente tiene la concesión correspondiente. El filtro exige la referencia y
el nombre canónico exactos; no habilita envío de correo ni borrado de archivos.
Si requiere aprobación, conserva la acción pendiente para que el orquestador la
presente y continúe por `perform_workflow_action`.

Las cuatro skills de archivos usan `/opt/openduet-office/bin/python`, LibreOffice
y Poppler en el contenedor, según `docs/office-environment.md`.

### Aprobaciones en chat y trabajo delegado

El especialista `productivity` recibe las herramientas de escritura explícitas
de Google Office y Excel Live. Una acción pendiente se ejecuta mediante
`perform_workflow_action`, usando la aprobación normal del chat y los argumentos
guardados. La continuación conserva la llamada real del orquestador; no se inventan
identificadores ni se desactivan controles para ejecutar una escritura.

Cuando un callback de streaming pierde AsyncLocalStorage, el toolkit busca su
identificador en llamadas emitidas por conversaciones AG-UI todavía activas.
Espera la captura del mensaje, comprueba el nombre de herramienta, rechaza
colisiones y elimina ese registro al terminar el turno.

Las escrituras de un especialista vuelven al orquestador antes de entrar al
conector, evitando vincularlas por error con `run_multi_agent_workflow`.
`perform_workflow_action` usa el mismo bloqueo de computadora por rol que el
scheduler: productividad no reserva el navegador/terminal compartido. Las
operaciones de Excel siguen serializadas por su propio puente local.

Las respuestas de `run_multi_agent_workflow` y `resume_multi_agent_workflow`
devuelven progreso compacto durante las pausas de aprobación. Conservan los
identificadores exactos de acciones pendientes e inciertas, sin reenviar en cada
pausa el plan ni la evidencia de tareas ya completadas. El resultado final
incluye los entregables completos; `get_multi_agent_workflow` permite consultar
el detalle antes del cierre. Esta proyección no cambia el historial persistido
ni los presupuestos de tokens, y evita que una continuación de oficina acumule
copias del mismo plan hasta agotar su contexto.

Los comentarios pueden atravesar dos controles: compartir el contenido y escribir
mediante el conector. El permiso de compartir se comprueba antes de la segunda
aprobación, pero se consume atómicamente justo antes de llamar al proveedor.
Una pausa, una revalidación o un fallo al obtener la conexión no lo gastan.
El cierre de una continuación de aprobación no equivale a haber enviado;
únicamente un permiso de compartir terminado y todavía sin consumir puede
completar ese envío. Los permisos ya consumidos no se reabren y un resultado
incierto del proveedor exige reconciliar antes de solicitar otro envío.

`create_comment` guarda un cuerpo compuesto: `location`, un salto de línea,
`Cita: «quote»`, dos saltos de línea y `content`. El parámetro `content` contiene
el mensaje; no representa por sí solo todo el campo `content` devuelto por Google.
La cita también se envía en `quotedFileContent`. Las validaciones deben comparar
ese cuerpo completo y comprobar la cita, la paginación y la ausencia de duplicados.
El comentario puede aparecer sin un anclaje visual. Una condición que exija el
mensaje como campo completo de Google no se cumple con este conector. La persona
puede aclarar expresamente que acepta el formato compuesto y autorizar la
reevaluación de la evidencia; el agente no debe reinterpretar esa condición por
su cuenta ni provocar una segunda creación.

### Reevaluar un comentario guardado con formato autorizado

Desde `server`, después de autorización expresa sobre ubicación, cita y mensaje:

```text
bun --env-file=../.env scripts/reevaluate-drive-comment.ts <workflowId> <taskId> "Aclaración de formato autorizada"
```

El comando de mantenimiento verifica sesión y capacidades en la API activa y
no se expone entre las herramientas del agente. Sólo admite una tarea rechazada
de productividad con resultado y llamadas completas. Exige una única creación
aprobada, cuerpo y cita exactos, lecturas del documento y paginación completa
antes/después, ausencia de duplicados y preservación de comentarios anteriores.
Comparte la composición del cuerpo con el adaptador de Google.

El motor valida nuevamente bajo bloqueo. Pasa al evaluador una aclaración tipada
que éste contrasta contra la evidencia, conserva el veredicto anterior en el
evento de reapertura y realiza una sola evaluación sin runner ni conectores.
No cambia objetivo, criterios, resultado, checkpoint, intentos, aprobaciones ni
otras tareas; el script compara sus hashes antes y después. La aceptación no se
fuerza. Una reevaluación ya aceptada no vuelve a llamar al modelo. Cancelación,
errores o evidencia incompleta no autorizan repetir escrituras.

### Corregir una validación sin repetir operaciones

Cuando la persona autoriza expresamente `load_tools` como preparación de una
prueba de Excel ya ejecutada, el operador puede ejecutar desde `server`:

```text
bun --env-file=../.env scripts/reevaluate-excel.ts <workflowId> <taskId> "Motivo autorizado" [archivo-local-a-vigilar]
```

Los argumentos entre ángulos representan IDs existentes, no comandos literales.
El script exige la sesión local administrativa, la propiedad del workflow y la
capacidad de usar el modelo verificadas por la API activa. Respeta el catálogo
de modelos permitido y espera que no haya trabajo de modelo pendiente. No exige
reiniciar la API; carga el motor corregido en un proceso de mantenimiento separado.
Esta operación no está expuesta entre las herramientas del agente. La única
excepción permitida es cargar esquemas de herramientas ya concedidas;
no amplía permisos ni cambia criterios de rangos, valores, aprobación o guardado.

El motor exige una tarea de productividad rechazada con resultado persistido,
evidencia de Excel y todas sus llamadas completadas. Toma el bloqueo del workflow
y llama una sola vez al evaluador, sin runner, conectores ni ejecución de
dependientes. Conserva objetivo, criterios, resultado, checkpoint e intentos;
registra el motivo autorizado y el veredicto anterior en `evaluation.reopened`.
La nueva evaluación puede aceptar o rechazar; un error conserva la evidencia.
Una reevaluación ya aceptada no se repite. Las tareas canceladas o con acciones
pendientes, en ejecución o inciertas no admiten esta recuperación.
El comprobante compara hashes de checkpoint y resultado, intentos y aprobaciones.
Si se indica un archivo local, compara además tamaño y fecha de modificación sin
abrirlo en Excel ni guardarlo. Los snapshots quedan en `output/office-connections/`.

