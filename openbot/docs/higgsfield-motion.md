# Higgsfield para Artista y Animador

La integración usa el MCP nativo de Higgsfield dentro de OpenDuet. Artista genera una imagen y Animador recibe su `job_id` como referencia para generar un video. Una conexión OAuth cubre ambas capacidades; las herramientas del conector de Codex no acreditan esta integración.

## Conectar

1. Agregar **Higgsfield** desde el catálogo administrativo y abrir **Conexiones → Higgsfield → Conectar**. Completar la autorización en el navegador con la cuenta deseada. No copiar cookies, claves ni tokens de Codex.
2. Descubrir las herramientas desde OpenDuet y conceder al bot `openduet` sólo las necesarias. El runtime aplica además el filtro de cada rol. Mantener las aprobaciones normales de la aplicación.
3. Consultar `GET /api/multi-agent/models`: Artista y Animador deben tener sus skills, modelos y herramientas concedidas. Esto prueba exposición; la autenticación y ejecución reales se comprueban por separado.
4. Leer el catálogo del proveedor, el saldo y los parámetros antes de generar. Elegir una imagen sencilla y el video silencioso más corto compatible. Cotizar ambos y definir un límite explícito; no activar Unlimited, planes nuevos ni compras.

Contrato público verificado el 11 de noviembre de 2026:

| Elemento | URL o valor |
| --- | --- |
| Transporte MCP | `https://mcp.higgsfield.ai/mcp` |
| Metadatos del recurso | `https://mcp.higgsfield.ai/.well-known/oauth-protected-resource/mcp` |
| Metadatos OAuth | `https://clerk.higgsfield.ai/.well-known/oauth-authorization-server` |
| Autorización | `https://clerk.higgsfield.ai/oauth/authorize` |
| Token / revocación | `https://clerk.higgsfield.ai/oauth/token` / `https://clerk.higgsfield.ai/oauth/token/revoke` |
| Registro dinámico | `https://clerk.higgsfield.ai/oauth/register` |
| Recurso y scopes | `https://mcp.higgsfield.ai/mcp`; `openid email offline_access` |
| Flujo | Authorization Code + PKCE S256; cliente público |

Fuentes oficiales: [conexión de agentes](https://higgsfield.ai/creator-hub/help-center/integrations/how-do-i-connect-higgsfield-to-ai-agent), [MCP y créditos](https://higgsfield.ai/creator-hub/help-center/integrations/what-is-higgsfield-mcp), [integraciones](https://higgsfield.ai/enterprise-help-center/platform/integrations). La API comercial es un producto distinto. MCP usa la cuenta y los créditos del plan; no se debe asumir que una oferta gratuita o Unlimited de la web aplica a esta automatización. Volver a consultar el catálogo y el costo cuando cambien los modelos.

## Herramientas del contrato nativo

| Operación | Herramienta y argumentos |
| --- | --- |
| Modelo exacto | `models_explore({action:"get",type:"image" o "video",model_id})` |
| Saldo / preferencias | `balance({})`, `get_preferences({})` |
| Cotizar, sin crear job | `generate_image({params:{model,prompt,...,count:1,use_unlim:false,get_cost:true}})`; equivalente `generate_video` |
| Crear, tras la cotización | Misma llamada y parámetros, con `get_cost:false` |
| Esperar el job existente | `jobs_wait({jobs:[{index:0,job_id}],timeout_seconds:15})`; respetar `poll_after_seconds` |
| Consultar un job individual | `job_status({jobId,sync:true})`; devuelve el estado y espera hasta unos 25 segundos |
| Consultar un resultado concreto | `job_display({id:job_id})` |

El catálogo nativo no tiene `estimate_*` ni `models_get`. Los nombres o schemas de otros conectores no son intercambiables. Para video, `medias` usa `{role,value}`: `role` se obtiene del modelo y `value` es el `job_id` de la imagen o un `media_id` confirmado, nunca una URL.

En el runtime de Responses, pasar `params` como **string JSON serializado**, admitido por el schema nativo: conserva campos dinámicos como `quality`, `resolution`, `mode` y `generate_audio`. Las tablas muestran el contenido lógico de ese JSON. Incluso una consulta `get_cost:true` recorre el gateway normal de la herramienta de escritura; si solicita aprobación, resolverla en la interfaz. No confundir el límite configurado con un costo ya cotizado.

## Prueba real controlada

El harness `scripts/verify-motion-media.ts` no inicia nada sin `--run`. El siguiente JSON es una **plantilla**: sustituir los modelos, roles, parámetros de audio/resolución y costos con los valores efectivamente consultados; sus identificadores de ejemplo no son modelos ejecutables.

La delegación envía un DAG compacto, con objetivo global de hasta 300 caracteres, objetivos de tarea de hasta 900 y tres criterios breves por tarea. Evita agotar el presupuesto de salida del coordinador copiando procedimientos completos en los argumentos de herramientas. Los procedimientos comunes permanecen en los perfiles y skills. Una configuración demasiado extensa se rechaza antes de crear el chat; acortar el prompt sin quitar los límites.

```json
{
  "maxTotalCredits": 15,
  "image": {
    "model": "MODELO_IMAGEN_VERIFICADO",
    "prompt": "Bosque ficticio tranquilo, claro de pasto, cámara fija a nivel de ojos, luz suave. Sin personas, edificios, marcas ni texto.",
    "maxCredits": 5,
    "params": {"aspect_ratio": "16:9"}
  },
  "video": {
    "model": "MODELO_VIDEO_VERIFICADO",
    "prompt": "Conserva exactamente el bosque y la cámara de la imagen. Brisa tenue en las hojas, sin cortes, objetos nuevos ni movimiento de cámara. Sin audio.",
    "maxCredits": 10,
    "imageRole": "ROL_DE_IMAGEN_VERIFICADO",
    "params": {"duration": 5, "audio": false}
  }
}
```

Guardar esa configuración fuera del código versionado, por ejemplo en `output/motion-media-config.json`. Usar el parámetro de audio exacto del modelo elegido: `audio:false` en la plantilla no afirma compatibilidad universal. La duración permitida por este ensayo es de 1 a 10 segundos.

```powershell
# Preparación: valida configuración y concesiones, sin chats, jobs o gasto del proveedor.
bun --no-env-file scripts/verify-motion-media.ts --config output/motion-media-config.json

# Sólo después de revisar costo y alcance: inicia un único chat real (consume tokens y créditos).
bun --no-env-file scripts/verify-motion-media.ts --run --config output/motion-media-config.json

# Observar la MISMA ejecución: sólo GET; no reenvía, aprueba, reanuda ni genera.
bun --no-env-file scripts/verify-motion-media.ts --observe output/motion-media-verification/CARPETA_DE_LA_PRUEBA

# Pruebas de contrato, con dobles locales y sin gasto.
bun --no-env-file test scripts/verify-motion-media.test.ts scripts/verify-motion-delegation.test.ts
```

Opciones: `--url http://127.0.0.1:3001`, `--timeout-ms` hasta una hora y `--interval-ms` de 500 a 30000 ms. Para una API con sesión, pasar `OPENDUET_SESSION_COOKIE` por el entorno, nunca por argumentos o archivos de evidencia. El harness sólo acepta un origen loopback y no carga `.env` al usar `--no-env-file`.

## Evidencia y recuperación

- Antes del envío, se guardan `run.json`, configuración y prompt. El ACK HTTP no es finalización. Si el envío falla o expira, se observa el mismo `runId`; **no se vuelve a ejecutar `--run`** para recuperarlo.
- Un evento AGUI `RUN_ERROR` termina la observación con resultado parcial, incluso si el error ocurrió transmitiendo los argumentos y nunca se creó el workflow. Se conserva `runError` y el replay: no se espera todo el timeout ni se interpreta ausencia de DAG como prueba de ausencia de efectos. Antes de autorizar otro ensayo, comprobar el estado terminal, workflows y jobs del intento fallido. Un nuevo `RUN_STARTED` del mismo hilo permite observar una reanudación explícita sin confundirla con el error histórico.
- `workflow.json` conserva tareas, evaluación y bloqueos públicos; `jobs.json` registra los IDs conforme aparecen en los outcomes. Mientras un rol espera, los resultados de herramientas y sus IDs permanecen en el checkpoint duradero del runtime; el endpoint público no expone esos detalles privados.
- Cada rol entrega una entrada de `outcome.evidence` con prefijo `motion-media-result:` y JSON `{kind,jobId,modelId,status,quotedCredits,outputUrl,sourceJobId?}`. El video debe referenciar el ID de la imagen. `summary.json` rechaza modelos diferentes, jobs pendientes, múltiples registros, presupuestos excedidos y dependencias incorrectas.
- El éxito exige ambas tareas aceptadas **y** mensaje final persistido que coincida con los eventos AGUI `TEXT_MESSAGE_END` y `RUN_FINISHED`. Un fragmento de texto, un estado en cola o una aprobación pendiente no cuentan como éxito.
- `pendingActions`, `uncertainActions`, razones de tarea y errores 401/403 se reportan sin conceder permisos. Resolverlos por la interfaz habitual y, si corresponde, reanudar **el mismo workflow** explícitamente. Seguir observando. Nunca generar nuevamente un job cuyo resultado sea incierto.
- El máximo de una imagen y un video y los límites de créditos son instrucciones del ensayo y comprobaciones de la evidencia; **no son una cuota transaccional impuesta al proveedor**. La aprobación normal continúa vigente. El runtime puede reutilizar una generación idéntica cuyo job ya esté confirmado; esta protección no autoriza variaciones ni reintentos pagados.
- Los outcomes son evidencia aceptada por el agente/evaluador, no una consulta independiente del proveedor. Para cerrar la validación, consultar los mismos IDs y revisar visualmente la imagen y el video: continuidad, cámara, composición, ausencia de audio y archivo reproducible. No afirmar calidad visual a partir de IDs.

La carpeta de salida es evidencia local privada y puede incluir URLs firmadas de medios. No publicarla, no añadirla a Git y no copiar tokens OAuth. El harness elimina campos habituales de credenciales de los ACK y snapshots; nunca imprime las URLs de resultados en la consola.
