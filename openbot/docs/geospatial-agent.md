# Subagente geoespacial de OpenDuet

El orquestador delega consultas de rutas, tráfico, lugares, clima y Earth AI al rol `geospatial` mediante `run_multi_agent_workflow`, incluso cuando la solicitud contiene una sola consulta geográfica.

## Modelos y respaldo

| Rol | Vertex AI | Azure AI Foundry | Amazon Bedrock |
|---|---|---|---|
| Geoespacial | Gemini 4 Hydrogen | GPT-6.2 Sol | Claude Sonnet 5.5 |
| Evaluador geoespacial | Gemini 4 Argon, o Carbon en revisiones complejas | GPT-6.2 Astra | Claude Opus 5.5 |

Si un modelo falla por facturación, capacidad, acceso, transporte o respuesta inválida, el rol pasa al siguiente proveedor disponible. Conserva las observaciones y la respuesta se valida antes de ejecutar llamadas nuevas. Bedrock usa los perfiles de inferencia de EE. UU. de cada modelo, con la identidad AWS de OpenDuet.

Si los modelos del especialista se agotan, el chat muestra «Inteligencia Geoespacial fuera de servicio, favor de contactar a soporte tecnico.» Si se agotan los del evaluador, muestra «El servicio de evaluacion fallo favor de contactar a soporte tecnico.» Una revisión interrumpida puede retomarse sobre la evidencia guardada.

## Herramientas y autorización

El catálogo se forma con las concesiones vigentes del asistente y del usuario iniciador. El rol acepta únicamente estas nueve referencias de lectura, con validación de su nombre real:

- `google-routes/compute_route_with_traffic`
- `google-maps/search_places`
- `google-maps/search_along_route`
- `google-maps/lookup_weather` (clima, calidad del aire y polen según opciones disponibles)
- `google-maps/resolve_names`
- `google-maps/resolve_maps_urls`
- `google-earth-engine/sample_alphaearth`
- `google-earth-engine/compare_alphaearth`
- `google-earth-engine/compare_alphaearth_area`

Las llamadas usan los ejecutores originales: validación, credenciales, auditoría y permisos existentes. El subagente no recibe terminal, navegador, correo ni herramientas para delegar a otros agentes.

## Ciclo de ejecución

1. El orquestador construye objetivo, criterios de aceptación y dependencias.
2. El motor persiste la tarea y registra el modelo que la ejecuta. El rol no ocupa el bloqueo del ordenador compartido.
3. El modelo solicita herramientas. El servidor valida que estén concedidas y ejecuta las llamadas, conservando checkpoints antes y después.
4. Vertex conserva las firmas de Gemini al continuar. Los proveedores de respaldo reciben los resultados de herramientas ya guardados.
5. El especialista entrega texto, evidencia y artefactos. Los mapas por área se extraen del resultado observado y validado, sin pedir al modelo que reconstruya las celdas.
6. El evaluador contrasta el resultado con las llamadas registradas; el orquestador recibe la respuesta aceptada. El mapa delegado se muestra directamente en el chat.

Se mantienen los límites existentes del motor (ocho pasos por intento y hasta dos intentos de evaluación). Las llamadas completadas no se repiten al reanudar. Una corrección geoespacial conserva las observaciones y reutiliza consultas idénticas dentro de la misma tarea. Una petición nueva del usuario consulta datos nuevos. El evaluador recibe el mapa completo validado, incluidas sus estadísticas.

## Consumo y operación

Se usa ADC del proyecto `OPENDUET_VERTEX_PROJECT`, el endpoint global de Vertex y el control de consumo existente para Google. No se cambian cuotas de Cloud, límites diarios de las herramientas ni archivos de entorno. El adaptador pide como máximo 2.048 tokens de salida y respeta cualquier límite local inferior.

Las reservas incluyen entrada y salida y se contabilizan por modelo y endpoint, igual que los otros especialistas. Los proveedores de respaldo usan sus límites de consumo existentes.

La actividad aparece en **Agentes** y el uso del modelo en **Consumo**. La similitud de AlphaEarth no se presenta como probabilidad ni porcentaje de terreno sin cambios; las respuestas deben conservar fechas, resolución, ubicación y fuentes.

## Verificación

Pruebas enfocadas: `server/tests/vertex-geospatial.test.ts`, `server/tests/geospatial-agent.test.ts`, `server/tests/geospatial-evaluation.test.ts`, `server/tests/openduet-orchestration-failover.test.ts` y `server/tests/workflow-progress-result.test.ts`.

Evidencia de la validación real: `output/geospatial-agent-20261111/`. Incluye la prueba nativa de herramienta y continuación, conversaciones, flujos, llamadas observadas, capturas y comparación de configuración.

Referencias oficiales del transporte: [Gemini 3.8 Flash](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/gemini/3-8-flash) y [firmas de pensamiento en llamadas a herramientas](https://docs.cloud.google.com/gemini-enterprise-agent-platform/models/thinking/thought-signatures).
