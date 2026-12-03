# Estado de las diez skills de oficina desde el chat

Revisión del 17 de noviembre de 2026. Las diez skills están presentes y
asignadas a `openduet` en el catálogo vigente. Calendar y Teams son conexiones
adicionales y no se incluyen entre estas diez.

**Cierre: cuatro lecturas nuevas verificadas y seis aceptaciones previas
reutilizadas. La auditoría documental terminó completada y aceptada.**

Se reutilizaron seis verificaciones previas ya aceptadas. Para las cuatro skills
de archivos faltaba la capa de lectura desde el chat; sus pruebas de creación,
edición, conversión, recálculo y renderizado ya habían terminado el 11 de noviembre.
No se repitieron. La comprobación nueva usa los artefactos sintéticos existentes
en `/workspace/office-validation/20261111T110013Z`.

| Skill | Estado observado | Evidencia |
|---|---|---|
| PDF | Lectura e integridad desde el chat aprobadas | Una página, título y tabla con 200; PDF y PNG existentes válidos. |
| Word | Lectura e integridad desde el chat aprobadas | DOCX con edición anterior confirmada y tabla «Verificado»; PDF y PNG existentes válidos. |
| Excel como archivo | Lectura e integridad desde el chat aprobadas | Fórmula D4 `=SUM(D2:D3)` y caché del XLSX ya recalculado igual a 200. Sin recalcular otra vez. |
| PowerPoint | Lectura e integridad desde el chat aprobadas | PPTX de una diapositiva con edición anterior confirmada; PDF y PNG existentes válidos. |
| Google Drive | Verificada previamente desde el chat; evidencia reutilizada | Workflow `4aba37d3-c6f4-4d3d-ab5b-29c48ac53cba`, completado y aceptado. |
| Google Docs | Verificada previamente desde el chat; evidencia reutilizada | Tarea `docs` del workflow `39e56e52-8f89-49d2-afd9-7d850f491f5d`. |
| Google Sheets | Verificada previamente desde el chat; evidencia reutilizada | Tarea `sheets` del mismo workflow, completada y aceptada. |
| Google Slides | Verificada previamente desde el chat; evidencia reutilizada | Tarea `slides` del mismo workflow, completada y aceptada. |
| Comentarios de Drive | Verificada previamente desde el chat; evidencia reutilizada | Tarea `comentarios` del mismo workflow, reevaluada y aceptada. Un único comentario. |
| Excel abierto en Windows | Verificada previamente desde el chat; evidencia reutilizada | Workflow `6f436db3-0a4e-4f1f-8ed5-a30ee14ef446`, completado tras reevaluación. Requiere Excel abierto para operar. |

## Alcance de la ejecución nueva

El chat delegó la inspección a `operator` en el workflow
`b4057793-e385-4489-9bba-857f53a9766d`. Ejecutó **una sola vez**:

```text
/opt/openduet-office/bin/python -B /workspace/office-read-existing.py /workspace/office-validation/20261111T110013Z
```

Llamada `call_MYEUv52Z3ePzUojf7nhKNnrA`: salida 0, JSON `status=passed`,
cuatro formatos aprobados y 13 archivos sin cambios. SHA-256 global antes y
después: `5898d81ac462a61e8cc121d88f1a9c10c43a418fca6308a3d7c4c8cbab0d84c7`.
El verificador abre bytes existentes con las librerías instaladas; no guarda,
convierte, recalcula, renderiza ni accede a cuentas externas.

Un intento de preparación con `shell=true` fue rechazado con HTTP 403 por
solicitar alcance sobre la raíz. Se reconcilió sólo esa lectura de metadatos
como rechazo observado, conservando el error, los argumentos y el recibo en un
evento auditable. No se otorgaron permisos. La preparación correcta usó
`shell=false`; el comando se ejecutó sin alcance de escritura.

El primer workflow conserva su cierre `failed`: faltaba documentar las guías
de las skills y su informe transcribía mal dos hashes. El resultado funcional
real ya era correcto. Se completó el material para una auditoría documental
separada, que lee las adaptaciones relevantes del catálogo y el recibo guardado;
no ejecuta el verificador ni cambia los documentos. Su cierre se registra abajo.

La auditoría documental `118f653a-5e4f-46d3-90d2-de1f49c892a1` leyó
íntegramente `office-skill-adaptations.json` y `office-saved-read-result.json`.
Su primera entrega también fue rechazada: afirmaba incluir dos JSON completos,
pero sólo incluía un fragmento en el array de evidencia. Ese array admite
2,000 caracteres por entrada; los textos completos tienen 5,247 y 3,413.
El operador corrigió únicamente la entrega: copió los dos textos exactos al
campo `outcome.text` (límite 16,000), mantuvo referencias breves en `evidence`
y explicó el antecedente del rechazo. No se relajó ningún criterio.

El evaluador real aceptó la entrega corregida. El evento `report.corrected`
conserva el resultado y el veredicto anteriores y los IDs de las dos lecturas.
El checkpoint, los seis criterios, los dos intentos históricos y las aprobaciones
no cambiaron. Hubo dos evaluaciones de corrección de entrega (una rechazada por
faltar el motivo del rechazo anterior y una aceptada), sin runner ni conectores.

La auditoría independiente pasó **19/19 verificaciones**: una ejecución del
verificador, dos lecturas documentales, cero comandos en la auditoría documental,
los 13 archivos idénticos al baseline y los tres snapshots de las seis skills
previas exactamente iguales. No hubo llamadas Google/Excel en estos workflows
ni mutaciones de esos conectores durante esta revisión.

## Evidencia

En `output/office-connections/office-ten-chat-20261117/`:

- `ten-skills-grants-before.json`: las diez concesiones.
- `six-skills-workflows-before.json`: los seis resultados previos.
- `artifact-baseline.json`: hashes, tamaños y fechas de los 13 archivos.
- `command-result.json`: resultado exacto persistido de la única ejecución.
- `saved-office-read-result.json`: recibo legible con el JSON y los 13 hashes completos.
- `granted-skill-adaptations.json`: secciones de adaptación Linux tomadas del catálogo real, no instrucciones de autoría nuevas.
- `final-audit.json`: comprobación independiente final de ambas fases y preservación.
- `preservation-check.json`, `artifact-after.json` y `six-skills-workflows-after.json`:
  comparación exacta de los archivos y resultados reutilizados.
- `report-correction-1794941306466-result.json`: cierre completado, veredicto
  aceptado y seis invariantes de entrega verdaderas.
- `documentary-final.json`: estado persistido de la auditoría aceptada.
- `chat-final.json` y `ten-skills-chat-final.jpg`: cierre y tabla de diez skills
  visibles en el chat; la fuente del último resumen se identifica como resultado
  verificado del operador, sin atribuir nuevas pruebas a esa redacción.

La revisión nueva acredita lectura e integridad, junto con las pruebas previas
de creación y edición. No se afirma una nueva creación ni una nueva inspección
visual de los renders, y no se garantiza toda posible solicitud o formato complejo.
