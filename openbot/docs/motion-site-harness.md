# Ensayo real: sitio cinematográfico de ocho capítulos

`scripts/verify-motion-site.ts` prepara o sigue una delegación real del chat
OpenDuet. No implementa el sitio por los especialistas ni afirma inspección visual
a partir de una respuesta de modelo. La ejecución necesita `--run` explícito.

## Preparación

1. En la computadora Docker del bot, preparar un proyecto aislado
   `PROJECTS/motion-site-demo`. Mantener la autorización normal de archivos,
   comandos y conectores; leer sus guías antes de editar código.
2. Colocar `brief.json`, el manifiesto de medios y los ocho archivos originales.
   Usar `output/motion-site-input-2026-11-12/manifest.json` y `MEDIA-BRIEF.md`
   como fuentes verificadas. No copiar el sitio completo ni modificar producción.
3. El brief debe describir los capítulos `1A,2A,3A,4A,5A,7A,19,20`, seis
   transiciones reutilizables y la toma nueva `19→20`. La sexta transición tiene
   dos segmentos. Respetar el encuadre de cada imagen y la configuración Sencillos
   de frame19; no sustituirla por un video que parte de Mixto.
4. Servir los medios desde el origen de la prueba. Las URLs de Blob no conceden
   CORS a localhost; no cambiar la política productiva ni depender de un canvas
   con recursos remotos sin autorización CORS.
5. Confirmar un servidor interno Docker en `4175` para QA y un servidor host del
   mismo directorio compartido en `4175`. Un contenedor que sólo publica `4100`
   no expone automáticamente el servidor web. Esta preparación corresponde al
   operador; el harness no modifica mapeos ni reinicia servicios.

Configuración del harness, en un JSON local:

```json
{
  "workspace": "PROJECTS/motion-site-demo",
  "briefPath": "PROJECTS/motion-site-demo/brief.json",
  "previewUrl": "http://localhost:4175/",
  "maxVideoCredits": 40,
  "videoModelId": "kling3_0"
}
```

El brief debe explicitar: assets de entrada con hashes, rutas reales dentro de
Docker, criterios de continuidad, límites de implementación, controles scroll y
autoplay, comprobaciones desktop/mobile y contrato de evidencias de abajo. No
incluir secretos. Las rutas de las herramientas son relativas a `/workspace`.

## Única toma nueva autorizada

Animador consulta el catálogo actual antes de generar. `videoModelId` es obligatorio
y debe seleccionar exactamente uno de `seedance_2_5`, `kling3_0` o `minimax_h3`;
estar en esta lista no acredita soporte ni una cotización. El modelo seleccionado
debe coincidir con el resultado final. En el ensayo actualizado se solicitó
`kling3_0`, modo `pro`, `sound:"off"`, seis segundos, 1080p. Importa las referencias con
`media_import_url` y confirma soporte de inicio y fin exactos. Cámara: dron que
se aleja y gira 180° hasta el frame20, sin cortes, disoluciones, alteración de
geometría ni cambios de configuración. No sustituir silenciosamente el modelo
ni la referencia si no se admiten esos parámetros.

Cotizar mediante `generate_video` con `get_cost:true`, respetando la aprobación
normal. Sólo una generación real `count:1`, `use_unlim:false` y costo no mayor
al límite explícito, que no puede superar 40 créditos. Si falta soporte, permiso,
saldo o cotización válida, el flujo debe informar el bloqueo. Una vez recibido
el job ID, consultar ese trabajo; un timeout o un informe rechazado no autoriza
generar de nuevo. Estos límites del ensayo son instrucciones y validación de
evidencia; no constituyen una cuota transaccional impuesta al proveedor.

## Delegación y evidencias

| Rol | Entrega real | Campos de su registro |
| --- | --- | --- |
| Director | Ocho capítulos sustentados en el brief, dentro del outcome | `stage`, `chapters:8` |
| Animador | Ocho rasters, manifiesto, transiciones y trabajo terminado | `stage`, `manifestPath`, `frames:[{path,sha256}]`, `video:{jobId,modelId,status,quotedCredits,outputUrl}` |
| Programador | HTML, CSS y JS originales | `stage`, `indexPath` |
| Optimizador | Medidas y correcciones, `optimization.json` | `stage`, `reportPath`, `desktopPassed`, `mobilePassed` |
| Auditor | Inspección independiente del preview y evidencias | `stage`, `verdict`, `desktopPassed`, `mobilePassed` |
| Publicador | Preview local verificado, `delivery.json` | `stage`, `indexPath`, `previewUrl`, `status` |

Cada tarea devuelve exactamente una entrada de `outcome.evidence` que comience
con `motion-site-result:` seguida del JSON; `stage` es el nombre del rol. Los
archivos producidos van en `outcome.artifacts`. Director y Auditor conservan su
perfil de lectura; pueden informar en el outcome sin escribir archivos. El
evaluador del servidor, no el especialista, acepta o rechaza la entrega.

Compatibilidad de la primera ejecución: Director terminó antes de que el runtime
propagara el objetivo global a los especialistas. Su resultado aceptado contiene
`{"stage":"director","chapters":8}` como primera línea de `outcome.text`. El
harness admite exclusivamente ese objeto exacto, sin campos adicionales y sólo
si no hay un registro con marcador; declara `legacyDirectorFirstLineUsed:true`.
No modifica el outcome, la evidencia ni la base de datos. Los otros cinco roles
siguen requiriendo el marcador; registros duplicados o contradictorios se rechazan.

Se exige una cadena de seis tareas y la aceptación previa de Auditor antes de
Publicador. Cada modelo ejecutado debe aparecer en los eventos del workflow.
El DAG compacto está por debajo de 3.6 KB para no repetir el truncamiento de
argumentos del coordinador. Las instrucciones detalladas permanecen en el brief.

## Ejecución y recuperación

```powershell
bun --no-env-file scripts/verify-motion-site.ts --config output/motion-site-config.json
bun --no-env-file scripts/verify-motion-site.ts --run --config output/motion-site-config.json
bun --no-env-file scripts/verify-motion-site.ts --observe output/motion-site-verification/<run>
```

La primera orden sólo consulta perfiles. La segunda crea un chat y envía una sola
solicitud. Persiste `channelId`, `threadId` y `runId` antes de enviarla. Una respuesta
HTTP incierta no causa un reenvío. `--observe` sólo utiliza GET; no aprueba,
reanuda ni regenera. Resolver las aprobaciones en el chat y reanudar el mismo
workflow mediante el mecanismo normal, luego observar la misma carpeta.

Para corregir una tarea fallida sin rehacer el workflow, el orquestador puede usar
`resumeInstructions` (1–4000 caracteres) junto a `retryFailedTaskIds` explícitos.
La corrección se agrega al checkpoint y se audita; no sustituye objetivos,
permisos, límites, recibos ni tareas terminadas. No habilita reintentos de acciones
inciertas ni tareas ya evaluadas. La guía no está disponible para `researcher`.

Un cambio autorizado de modelo en una ejecución existente se registra **antes de
reanudar** en `model-amendment.json` dentro de su carpeta de evidencia. Campos:
`version:1`, `initialRunId`, `threadId`, `briefPath`, `previousModelId`,
`videoModelId`, `maxVideoCredits`, `reason` y `authorizedAt` ISO UTC. Deben coincidir
los IDs, brief y presupuesto original; sólo puede cambiar el modelo. `--observe`
aplica esa enmienda y la incluye en su resumen, sin escribir `run.json`, el prompt
ni el plan histórico. Sin enmienda válida no admite un modelo distinto. El snapshot
de la primera ejecución no tenía `videoModelId`: sólo para ese formato histórico
se infiere `seedance_2_5` y se informa `legacyVideoModelInferred:true`.

La enmienda del 12 de noviembre de 2026 seleccionó Kling3.0 Pro tras una cotización
nativa Seedance de96cr. La cotización de apoyo Kling de10.5cr no creó un job ni
reemplaza la cotización que Animador debe obtener en su conexión nativa. El máximo
permanece40cr; el brief y la guía de reanudación conservan esa condición.

La carpeta de evidencia contiene `run.json`, `workflow.json`, mensajes, eventos
AGUI y observaciones sucesivas. `RUN_ERROR`, incluso sin workflow creado, termina
pronto la observación. Para éxito exige las seis tareas aceptadas y el mensaje
final íntegro, persistido, con `TEXT_MESSAGE_END` y `RUN_FINISHED`. Una propuesta,
un ACK, un video pendiente o una aprobación no cuentan como finalización.

El reporte declara `artifactsIndependentlyVerified:false`: el harness comprueba
evidencias aceptadas del agente. Antes de entregar el enlace, el operador debe
comprobar los archivos Docker, ocho hashes distintos, metadatos del video, HTTP,
errores de consola y recorrido completo adelante/atrás en desktop y mobile.
Registrar esa comprobación independiente por separado. No presentar una prueba
de emulación como validación de todos los dispositivos físicos.
