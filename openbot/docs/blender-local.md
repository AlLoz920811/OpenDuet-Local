# Blender local para Motion Creative

El conector curado `blender-local` ejecuta Blender CLI en el host Windows de OpenDuet. No usa el navegador/computer aislado, no se conecta al puerto 9876 y no modifica la sesión interactiva de Blender.

## Configuración del operador

Configurar en el entorno privado del servidor:

```dotenv
OPENDUET_BLENDER_OWNER_ID=<id del propietario local>
OPENDUET_BLENDER_PATH=C:\Program Files\Blender Foundation\Blender 5.2\blender.exe
OPENDUET_BLENDER_WORKSPACE=C:\Users\<usuario>\AppData\Local\OpenDuet\motion-blender
OPENDUET_BLENDER_FFMPEG=<ruta absoluta al ejecutable con libx264>
```

Reiniciar el servidor tras cambiar su entorno. Añadir el conector mediante `POST /api/plugins/servers` con `{"key":"blender-local"}` y conceder sus herramientas al bot `openduet` desde la política normal de plugins. No se necesita una credencial de proveedor ni un servidor HTTP.

| Herramienta | Efecto | Alcance |
| --- | --- | --- |
| `blender-local/status` | Lectura | Existencia del ejecutable; no equivale a validar un render. |
| `blender-local/create_scene` | Escritura | Escena nueva de geometría básica, materiales, cámara y keyframes. |
| `blender-local/animate_roll` | Escritura | El Animador crea una versión nueva con rotación, avance físico y seguimiento opcional de cámara. Entrega vueltas, distancia, duración y la identidad de la nueva escena. |
| `blender-local/inspect_scene` | Lectura | Objetos, cámara, resolución y duración de una escena propia. |
| `blender-local/render_preview` | Escritura | Un PNG nuevo de un fotograma de la escena propia. |
| `blender-local/render_animation` | Escritura | Encola una exportación de la escena propia, devuelve un enlace de seguimiento y entrega el MP4 H.264 en el chat de origen. |
| `blender-local/verify_animation` | Lectura | Revalida la decodificación completa, la duración y la coincidencia del último fotograma de un trabajo terminado. |

Modelador admite las operaciones de escena, inspección y render. Animador también dispone de animate_roll. Artista, Diseñador y Auditor admiten las lecturas. Cada herramienta requiere una concesión al bot. Para autorizar exportaciones habituales, el propietario puede registrar una regla personal con bot `openduet`, herramienta exacta `blender-local/render_animation`, efecto `write`, ámbito `blender-local` y comportamiento `allow`. Las reglas para crear escenas y vistas previas se administran por separado.

## Límites de esta integración

La entrada es declarativa: máximo 32 objetos (cubo, esfera, cilindro y plano), 16 keyframes de cámara, 240 fotogramas, 30 fps y 1280 píxeles por lado. Acepta escenas del propietario creadas por este conector y referencias de los catálogos admitidos. El servidor elige las rutas y ejecuta exclusivamente los programas de Blender definidos en el conector. Las escenas quedan separadas por propietario y UUID; las previews tienen nombre único. Se rechazan enlaces que salgan de ese workspace.

Blender usa `--disable-autoexec`. Las operaciones de escena usan dos hilos y disponen de 120 segundos. El trabajador de exportación procesa una animación por propietario, hasta ocho fotogramas por lote, ocho hilos, tres intentos por lote, 768 MiB de fotogramas y 45 minutos desde que empieza a renderizar. La resolución y los fps provienen de la escena. Cada solicitud admite hasta tres escenas. Repetir la llamada para la misma escena y turno devuelve el mismo identificador.

## Seguimiento y entrega

Para producir una escena con un personaje ilustrado, el Modelador puede aplicar un PNG de un catálogo público mediante `referenceUrl` y `surface: artwork`. La descarga guarda el origen y la huella, valida formato y tamaño, y empaca la imagen en el archivo de escena. Un plano con `surface: grass` genera un césped texturizado. El catálogo admite imágenes numeradas de la Pokédex y de la colección de ilustraciones oficiales de PokeAPI.

El Animador recibe el nombre del objeto redondo y la escena base, anima las vueltas y devuelve otra escena. El Técnico de Render recibe ese identificador, solicita una exportación y entrega el recibo de cola. El trabajador verifica el video y publica el enlace en la conversación. El Técnico tiene concedidas por perfil las operaciones de inspección, exportación y verificación de video.

El trabajo persiste en la cola de OpenDuet aunque se cierre el navegador. Al reanudarse, comprueba la huella de la escena y de cada PNG. Renderiza los fotogramas pendientes y codifica el MP4 cuando estén completos. Una incidencia al entregar el mensaje permite reintentar la entrega del archivo ya verificado.

Antes de publicar, el trabajador decodifica todo el video y comprueba el códec, la resolución, la secuencia de tiempos y el número de fotogramas. Compara el último cuadro con la vista previa PNG de ese fotograma cuando existe y, en su defecto, con el PNG que se usó para codificarlo. Admite un error medio absoluto máximo de 8 niveles por canal sobre 255 por la compresión H.264.

El propietario puede consultar `/api/blender/exports/<sceneId>/<jobId>` y abrir `/api/blender/exports/<sceneId>/<jobId>/video.mp4` después de la verificación. El orquestador publica el enlace y las mediciones en el chat de origen. Si la verificación falla, entrega el motivo y mantiene privado el resultado incompleto.

## Verificación

```powershell
bun test server/tests/blender-local.test.ts
bun --env-file=.env test server/tests/blender-export.test.ts
bun scripts/verify-blender-local.ts '<ruta de blender.exe>' '<workspace dedicado de verificación>'
```

La prueba de exportación usa una escena temporal cuando Blender y FFmpeg están configurados. Interrumpe un lote, daña un PNG, reanuda el trabajo y comprueba que el video conserve los cuadros válidos y respete la duración. El smoke de vistas previas crea una esfera, un suelo y una cámara con dos keyframes. Inspecciona el `.blend`, renderiza un PNG y devuelve sus rutas y tamaños. Un tercer argumento opcional permite reanudar la inspección de un `sceneId` creado por ese smoke.

El MCP oficial local también admite stdio y HTTP, pero no forma parte de este conector: la llamada a través de MCP agotó su timeout en la verificación local. Blender CLI directo se eligió para conservar control del proceso y no ampliar la exposición del host.
