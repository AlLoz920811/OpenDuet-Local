# Entorno de oficina de OpenDuet

El ordenador Linux del agente dispone de Python en `/opt/openduet-office/bin/python`.
Las dependencias fijadas están en `agent-computer/office-requirements.txt` y se
instalan en la imagen mediante su Dockerfile: ReportLab, pypdf, pdfplumber,
python-docx, openpyxl, python-pptx y Pillow. LibreOffice y Poppler convierten y
renderizan los documentos. Los archivos persistentes se guardan en `/workspace`.

`agent-computer/tests/office-smoke.py` crea cuatro archivos sintéticos, los vuelve
a leer, comprueba edición de DOCX/PPTX, recalcula una fórmula de XLSX (total 200),
exporta a PDF y renderiza cuatro páginas. No modifica documentos del usuario.
Las instrucciones importadas de Codex necesitan la adaptación de herramientas
al entorno Linux: sus sesiones de documentos y Spaces no existen en OpenDuet.

## Conexiones independientes

- Drive: OAuth `drive.readonly`, herramientas de búsqueda, listado, metadatos y
  lectura de texto. Esto no habilita creación de Docs/Sheets/Slides ni comentarios.
- Calendar: lectura y `calendar.events.owned` para crear y modificar eventos del
  calendario principal. Google agrupa borrado en ese scope; el agente no ofrece
  una herramienta de borrado. Creación idempotente por requestId; edición parcial
  con etag/If-Match. No cambia asistentes ni manda invitaciones. Gmail conserva
  permisos de lectura; el envío no forma parte del consentimiento por defecto.
- Teams: ver [configuración del conector](plugins/microsoft-teams.md).
- Microsoft OneDrive: agrega el conector desde Plugins y registra un cliente
  OAuth de Microsoft compatible con el tipo de cuenta. El permiso delegado
  `Files.Read` permite listar, buscar y consultar metadatos y enlaces.
- Google Meet: el conector de Gmail y Google Calendar ofrece
  `calendar_create_meet_event` con el permiso de Calendar existente. Actualiza
  las herramientas de la conexión y concede esta operación a OpenDuet. La
  creación de un evento personal con enlace requiere la aprobación del chat.
  Si Google devuelve el enlace pendiente, se consulta el mismo evento. Los
  invitados y avisos quedan fuera del alcance de esta operación.
- Excel abierto en Windows: necesita una integración con la sesión de Excel;
  generar XLSX en Linux no demuestra control del Excel del escritorio.

Pruebas de conectores: `bun test server/tests/google-workspace-rest.test.ts
server/tests/google-drive-rest.test.ts server/tests/office-connections.test.ts`.

El comando local `bun --env-file=../.env scripts/configure-office-connections.ts
prepare` (desde `server`) registra Teams reutilizando el cliente de Microsoft 365
del almacén cifrado, sin imprimir secretos. `verify-read` ejecuta consultas con
los permisos y la política del agente. No otorga consentimiento en nombre del
usuario ni envía mensajes.
