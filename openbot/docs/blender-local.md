# Blender local para Motion Graphics

El conector curado `blender-local` ejecuta Blender CLI en el host Windows de OpenDuet. No usa el navegador/computer aislado, no se conecta al puerto 9876 y no modifica la sesión interactiva de Blender.

## Configuración del operador

Configurar en el entorno privado del servidor:

```dotenv
OPENDUET_BLENDER_OWNER_ID=<id del propietario local>
OPENDUET_BLENDER_PATH=C:\Program Files\Blender Foundation\Blender 5.2\blender.exe
OPENDUET_BLENDER_WORKSPACE=C:\Users\<usuario>\AppData\Local\OpenDuet\motion-blender
```

Reiniciar el servidor tras cambiar su entorno. Añadir el conector mediante `POST /api/plugins/servers` con `{"key":"blender-local"}` y conceder sus herramientas al bot `openduet` desde la política normal de plugins. No se necesita una credencial de proveedor ni un servidor HTTP.

| Herramienta | Efecto | Alcance |
| --- | --- | --- |
| `blender-local/status` | Lectura | Existencia del ejecutable; no equivale a validar un render. |
| `blender-local/create_scene` | Escritura | Escena nueva de geometría básica, materiales, cámara y keyframes. |
| `blender-local/inspect_scene` | Lectura | Objetos, cámara, resolución y duración de una escena propia. |
| `blender-local/render_preview` | Escritura | Un PNG nuevo de un fotograma de la escena propia. |

Modelador y Animador tienen las cuatro herramientas en sus políticas de rol; Artista, Diseñador y Auditor sólo las lecturas. Además de la política de rol se requiere la concesión real del bot. Las escrituras mantienen el control de aprobación de OpenDuet.

## Límites de esta integración

La entrada es declarativa: máximo 32 objetos (cubo, esfera, cilindro y plano), 16 keyframes de cámara, 240 fotogramas, 30 fps y 1280 píxeles por lado. No acepta Python del modelo, archivos `.blend` existentes, importación de assets ni rutas de salida. Las escenas quedan separadas por propietario y UUID; las previews tienen nombre único. Se rechazan enlaces que salgan de ese workspace.

Blender se ejecuta directamente con `--disable-autoexec`, dos hilos y un límite de 120 segundos; el timeout termina el proceso de Blender. El entorno del proceso no recibe credenciales de OpenDuet. No existe publicación, exportación de video ni render de animación completo en estas cuatro herramientas. El `.blend` conserva la cámara animada para trabajo posterior autorizado.

## Verificación

```powershell
bun test server/tests/blender-local.test.ts
bun scripts/verify-blender-local.ts '<ruta de blender.exe>' '<workspace dedicado de verificación>'
```

El smoke real crea una esfera, un suelo y una cámara con dos keyframes; inspecciona el `.blend` y renderiza un PNG. Conserva los archivos de evidencia y devuelve sus rutas y tamaños. Un tercer argumento opcional permite reanudar la inspección/render de un `sceneId` ya creado por ese smoke, sin reconstruirlo.

El MCP oficial local también admite stdio y HTTP, pero no forma parte de este conector: la llamada a través de MCP agotó su timeout en la verificación local. Blender CLI directo se eligió para conservar control del proceso y no ampliar la exposición del host.
