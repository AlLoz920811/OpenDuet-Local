# Verificación de oficina y conexiones

El [estado de las diez skills desde el chat al 17 de noviembre](office-skills-chat-2026-11-17.md)
reutiliza seis verificaciones aceptadas y añade lectura/integridad de los cuatro
formatos locales existentes. El verificador se ejecutó una sola vez y los 13
archivos no cambiaron; no se repitieron las pruebas previas de creación o edición.

La continuación del 17 de noviembre de las cuatro pruebas reales de Google
Workspace desde el chat está documentada en
[el informe específico](google-office-chat-verification-2026-11-11.md).
El comentario quedó creado una sola vez, sin repetir Docs/Sheets/Slides; el
workflow terminó completado tras la reevaluación expresamente autorizada del
formato con ubicación y cita. La auditoría conserva el rechazo anterior y la
aclaración aplicada, sin repetir operaciones.

## Resultado observado

| Capacidad | Resultado | Alcance de la prueba |
|---|---|---|
| PDF | Aprobado | Crear PDF, extraer texto y renderizar una página |
| Word | Aprobado | Crear y editar DOCX, volver a leer y exportar/renderizar PDF |
| Excel como archivo | Aprobado | Crear XLSX con fórmulas; recalcular en LibreOffice; total confirmado: 200 |
| PowerPoint | Aprobado | Crear y editar PPTX, volver a leer, exportar/renderizar una diapositiva |
| Google Drive | Aprobado | Leer, crear carpeta, copiar, mover y renombrar archivos sintéticos |
| Google Docs | Aprobado | Crear documento, insertar texto, aplicar negrita con revisionId y releer |
| Google Sheets | Aprobado | Crear hoja, editar rango, aplicar formato y comprobar fórmula: 200 |
| Google Slides | Aprobado | Crear presentación, insertar texto y formato con revisionId y releer |
| Comentarios de Drive | Aprobado | Crear comentario con cita/ubicación, responder, resolver y verificar el hilo |
| Excel abierto en Windows | Aprobado | Leer libro real abierto, escribir datos y fórmula, formato, recalcular 200, guardar y rechazar hash obsoleto |
| Google Calendar | Conectado, creación y edición | Crear evento sintético, leer, editar con etag, comprobar lectura y eliminar únicamente ese evento de prueba |
| Microsoft Teams | Conectado | Perfil alberto_loz@emulint.ai; 0 chats, 1 equipo y 1 canal; lectura del canal devolvió 0 mensajes |

Calendar se verificó mediante el adaptador con la credencial OAuth del operador,
sin una conversación con el modelo. Las lecturas se verificaron por el almacén
de plugins con las concesiones y la política del agente. No se enviaron mensajes
reales en Teams; el contrato de envío y su clasificación de escritura se probaron
con respuestas simuladas. No se cambiaron eventos existentes ni se enviaron invitaciones.

Más de 270 pruebas aprobadas en ejecuciones focalizadas de conectores,
catálogo, selección, envío y motor multiagente;
comprobación de tipos del servidor y Biome en los archivos revisados del cambio aprobados.
Se corrigieron expectativas antiguas del catálogo y el lanzamiento de Bun en Windows.
Se inspeccionaron las cuatro páginas renderizadas en la validación inicial;
una nueva ejecución del mismo smoke de archivos confirmó otra vez las cuatro capacidades.
La imagen `openduet-agent-computer:latest` se reconstruyó y verificó en un contenedor
efímero sin red: módulos Python, LibreOffice y Poppler disponibles.
Imagen: `sha256:7fdb0a15ffa13b8b606765df5cf0342fa7b18e02862a93f1aa43f3895a6d1a4a`.
Las dependencias también están instaladas en el ordenador del agente que ya estaba activo.

Evidencia local en `output/office-connections/`: archivos de prueba,
`calendar-verification.jsonl`, `connector-verification.jsonl`, capturas de las
autorizaciones y registro de construcción. Los secretos permanecen en el almacén cifrado.

## Las diez skills importadas y alcance comprobado

Las diez skills originales están asignadas a `openduet`. Las cuatro de archivos
usan Python/LibreOffice/Poppler; las cinco de Google usan 23 herramientas de
Drive y las API nativas; Excel Live usa seis herramientas del puente Windows.
Las seis skills conectadas declaran sus referencias de herramientas y conservan
copia de las instrucciones originales antes de su adaptación.

Google Drive quedó autorizado con `drive` en la cuenta conectada y las API de
Docs, Sheets y Slides habilitadas en `openduet-local-9add7a61`. Se conservaron
los alcances previos de Gmail y Calendar. Google y Excel aparecen `ready` y
concedidos en el catálogo del agente. Una llamada de escritura sin conversación
fue rechazada por la aprobación normal: no se deshabilitó ese control.

Las pruebas de escritura se ejecutaron como operador sobre objetos sintéticos,
y las lecturas también mediante el almacén de plugins con la identidad y
concesiones reales del agente. No equivalen a probar cada posible solicitud
en lenguaje natural ni todos los formatos complejos de Office.

Además se comprobó desde `/bot` una escritura real delegada a `productivity`:
el chat mostró la aprobación de `google-drive/rename_file`, se permitió una vez,
la acción se ejecutó y el especialista releyó los metadatos. El workflow
`4aba37d3-c6f4-4d3d-ab5b-29c48ac53cba` terminó `completed`, con evaluación aceptada.
La aprobación `472e7016-c048-4d97-8176-6b351a86e9eb` quedó `consumed` / `allow_once`.
Evidencia: `chat-approval-verification.json`, `chat-drive-workflow.json` y
`chat-drive-completed.png`. No se modificaron las reglas de aprobación.

También se completaron las operaciones de Excel desde el chat: el especialista
identificó el libro abierto, leyó `Prueba!C1`, escribió `Verificado desde el chat`
con el hash previo, releyó el valor y guardó el mismo libro. Las aprobaciones
`b8dbadce-9da2-4d3d-a17b-0bfc41988b26` (escritura) y
`f8edf03f-00b4-4af5-b752-1d7e91d12373` (guardado) terminaron `completed` con
`allow_once`, ambas vinculadas a `perform_workflow_action`. Una lectura
independiente por el conector confirmó C1 y el estado `saved=true` de Excel.

Distinción de resultado: las operaciones funcionales de Excel pasaron, pero el
workflow `6f436db3-0a4e-4f1f-8ed5-a30ee14ef446` terminó `failed` por el contrato
de la prueba. La instrucción sintética exigía usar exclusivamente herramientas
`excel-live` y el especialista utilizó `load_tools` para prepararlas. El evaluador
acreditó escritura, lectura, aprobaciones y guardado; rechazó esa llamada
preparatoria. No se cambió el criterio ni se repitieron las mutaciones para
aparentar aceptación. El chat informó esta distinción y las dos continuaciones
terminaron sin error. Evidencia: `chat-excel-verification.json` y
`chat-excel-workflow.json`. La confirmación de guardado procede de Excel/COM;
la lectura directa adicional del XLSX fue impedida por el bloqueo de Excel/OneDrive.

### Reevaluación de Excel autorizada el 11 de noviembre de 2026

La persona autorizó permitir `load_tools` como preparación y verificar el cierre
sin repetir cambios. El mismo workflow `6f436db3-0a4e-4f1f-8ed5-a30ee14ef446`
terminó **`completed`**, con `verificar-c1` completada y evaluación aceptada por
`gpt-6.1-sol` a las `2026-11-11T19:33:04.809Z` (13:33 en Ciudad de México).
Se hizo una única llamada al evaluador usando las seis llamadas ya registradas.

La reevaluación no recibió runner ni conectores. El checkpoint, el resultado,
los dos intentos históricos y las aprobaciones permanecieron idénticos. El
registro conserva una sola llamada a `write_range` y una sola a `save_workbook`.
El XLSX mantuvo su tamaño de 10 291 bytes y su fecha de modificación original.
El hash del checkpoint sigue siendo
`07da8002fbd6342eb0fabfe98bc498c185cfa7c717f1d0a270feaa6187800f5f`.
El evento `evaluation.reopened` conserva la autorización y el rechazo anterior;
`evaluation.accepted` documenta la nueva conclusión, sin borrar el historial.

Se ejecutaron 109 pruebas focalizadas (29 específicas de reevaluación), sin
fallos, y la comprobación de tipos del servidor. Biome pasó para el script de
mantenimiento y las pruebas nuevas. La API no tuvo que detenerse para esta
operación: `server/scripts/reevaluate-excel.ts` cargó el motor corregido en un
proceso separado, tras verificar propietario, acceso administrativo y permiso
del modelo en el servidor activo. No se modificaron cuotas ni conexiones Windows.

Evidencias: `excel-reevaluation-tests.log`, `excel-reevaluation-live.log`,
`excel-reevaluation-before.json` y
`reevaluation-6f436db3-0a4e-4f1f-8ed5-a30ee14ef446-2026-11-11T19-32-56.564Z-result.json`
en `output/office-connections/`. Los archivos `chat-excel-*` anteriores conservan
la evidencia histórica previa a esta corrección.

La prueba reveló y corrigió pérdida de AsyncLocalStorage en callbacks del modelo:
el harness recupera exclusivamente llamadas emitidas por una conversación AG-UI
activa, rechaza identidades ambiguas y elimina el registro al terminar. Las pruebas
de regresión cubren callbacks fuera del contexto, colisiones y limpieza. También
se permitió al especialista de productividad el conjunto explícito de escrituras
de Google Office y Excel Live, manteniendo las aprobaciones del almacén de plugins.
Las escrituras del especialista regresan primero al orquestador: no pueden tomar
prestada la continuación de `run_multi_agent_workflow`. Una prueba de regresión
protege esta separación; solo `perform_workflow_action` entra al conector para
solicitar o consumir el permiso de la acción concreta.
Las nueve pruebas de integración con PostgreSQL usaron una base temporal creada
solo con el esquema, eliminada al finalizar. Cubren propiedad, concurrencia,
persistencia y ejecución única tras permitir la acción. La acción de `productivity`
no reserva el navegador/terminal compartido; respeta la misma lista de roles que
el scheduler. Excel conserva la cola de su puente y el control de cambios del rango.

Evidencia adicional: `output/office-connections/editing-validation.json`,
`office-editing-tests.log`, `files-validation-latest/` y capturas de la conexión
y la carpeta. Los documentos de Google permanecen en una carpeta privada de
validación para poder inspeccionarlos. Excel debe estar abierto en la sesión
de Windows del servidor. Su libro de prueba está en
`output/office-connections/prueba-excel-live.xlsx`; OneDrive lo identifica con URL.
El puente comprueba valores y fórmulas del rango antes de editar y exige guardar
por separado. El detalle de configuración y límites está en
`docs/plugins/office-editing.md`.

Calendar y Teams son conexiones adicionales y no se cuentan entre las diez
skills originales. Conectar Teams no instala un bot de OpenDuet dentro de Teams.

Se añadieron y asignaron dos skills específicas: `google-calendar-events` y
`microsoft-teams-office`, con sus herramientas declaradas. Las aprobaciones del
harness continúan vigentes para escrituras y envíos.
