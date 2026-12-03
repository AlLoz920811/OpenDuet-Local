# Matriz de modelos del orquestador de OpenDuet

Con `OPENDUET_AGENT_STACK=gemini4`, OpenDuet llama primero a **Vertex AI** con Gemini 4. Ante un fallo que admite respaldo, prueba **Microsoft Foundry** con GPT‑6.2 y después **Amazon Bedrock**. La tabla muestra las asignaciones por defecto. El orquestador local usa el perfil estadounidense de Amazon Ergo 1.0 en Bedrock Runtime para coordinar flujos y responder directamente. Las bases de respaldo sin credenciales configuradas o excluidas por la lista de modelos permitidos se omiten. [Código de respaldo](../server/src/openduet/orchestration-models.ts) · [Amazon Ergo 1.0 en Bedrock](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-ergo-1-0.html)

| Acción | Agente y responsabilidad | Base 1 · Gemini 4 | Base 2 · GPT‑6.2 | Base 3 · Bedrock |
|---|---|---|---|---|
| Responder una consulta | **Orquestador**, respuesta directa breve | `gemini-4-hydrogen` · bajo | `gpt-6.2-sol` · bajo | `claude-haiku-5-5` |
| Consultar la memoria | **Orquestador**, recupera notas por REST. **Memoria** extrae hechos de los registros cuando se le delega | `gemini-4-hydrogen` · bajo | `gpt-6.2-sol` · bajo | `claude-haiku-5-5` |
| Investigar fuentes públicas | **Investigación**, busca, contrasta y cita fuentes | `gemini-4-argon` · medio | `gpt-6.2-sol` · medio | `claude-sonnet-5-5` |
| Implementar y probar | **Arquitectura**, diagnostica, revisa contratos y define el cambio | `gemini-4-carbon` · alto | `gpt-6.2-astra` · alto | `claude-opus-5-5` |
| Implementar y probar | **Desarrollo**, modifica el código y ejecuta pruebas de regresión | `gemini-4-neon` · alto | `gpt-6.2-sol` · alto | `claude-opus-5-5` |
| Implementar y probar | **Operaciones**, ejecuta comprobaciones delegadas de terminal o archivos | `gemini-4-hydrogen` · medio | `gpt-6.2-sol` · medio | `claude-sonnet-5-5` |
| Implementar y probar | **Evaluador**, contrasta el resultado con los criterios y la evidencia | `gemini-4-argon` · medio | `gpt-6.2-sol` · alto | `claude-sonnet-5-5` |
| Verificar en la interfaz | **Navegación y escritorio**, recorre el flujo y recoge evidencia visual | `gemini-4-neon` · medio | `gpt-6.2-sol` · medio | `claude-sonnet-5-5` |
| Consultar rutas, mapas, clima y Earth AI | **Inteligencia Geoespacial** | `gemini-4-hydrogen` | `gpt-6.2-sol` | `us.amazon.nova-2-lite-v1:0` en la instalación local |
| Evaluar evidencia geoespacial | **Evaluador geoespacial** | `gemini-4-argon` | `gpt-6.2-astra` | `us.amazon.ergo-1.0` en la instalación local |
| Preparar un cambio en Azure | **Azure**, revisa recursos, prepara el plan y solicita aprobación para aplicarlo | `gemini-4-neon` · alto | `gpt-6.2-sol` · alto | `claude-opus-5-5` |

## Coordinación y comprobaciones

- El **orquestador que coordina flujos** usa `gemini-4-neon` con esfuerzo medio. Sus respaldos son `gpt-6.2-sol` con esfuerzo medio y `claude-sonnet-5-5`. Hydrogen se usa en las rutas que admiten respuesta directa. [Enrutamiento del orquestador](../server/src/index.ts#L747)
- En Gemini 4, la evaluación de investigación o de tareas complejas usa `gemini-4-carbon` con esfuerzo alto. Cuando Carbon produjo el trabajo evaluado, se usa `gemini-4-neon` con esfuerzo alto. [Reglas del evaluador](../server/src/openduet/multiagent/contracts.ts#L87)
- El cambio de proveedor ocurre antes de emitir texto o una llamada de herramienta. El historial compartido incluye los resultados de herramientas ya ejecutadas.
- `OPENDUET_BEDROCK_REGION` selecciona la región de AWS. `OPENDUET_BEDROCK_PROFILE` elige el perfil de credenciales. `OPENDUET_BEDROCK_REGIONAL_MODEL` configura el respaldo Claude regional. `OPENDUET_BEDROCK_ORCHESTRATOR_MODEL=us.amazon.ergo-1.0` configura el respaldo de coordinación y respuesta directa en Bedrock Runtime. [API de mensajes de Bedrock](https://docs.aws.amazon.com/bedrock/latest/userguide/inference-messages-api.html)
- `OPENDUET_BEDROCK_GEOSPATIAL_MODEL` y `OPENDUET_BEDROCK_GEOSPATIAL_EVALUATOR_MODEL` permiten seleccionar el respaldo de cada rol geoespacial. Ambos usan los límites vigentes de Bedrock. [Nova 2 Lite](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-nova-2-lite.html) · [Amazon Ergo 1.0](https://docs.aws.amazon.com/bedrock/latest/userguide/model-card-amazon-ergo-1-0.html)
- Investigación usa Google Search en Vertex AI y Web Search en Foundry. En Base 3, Bedrock Web Search recupera las referencias y el Claude asignado redacta con esa evidencia. El permiso de búsqueda se configura en el mismo proyecto de AWS. [Búsqueda de Foundry](https://learn.microsoft.com/en-us/azure/foundry/openai/how-to/web-search) · [Búsqueda de Bedrock](https://docs.aws.amazon.com/bedrock/latest/userguide/web-search.html)
