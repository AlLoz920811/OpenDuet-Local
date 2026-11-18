$ErrorActionPreference = 'Stop'
$api = 'http://localhost:3001/api/plugins'
$plugins = Invoke-RestMethod $api
$mapping = @{
    'codex-google-drive-google-drive' = @('search_files','list_recent_files','get_file_metadata','read_file_content','create_folder','copy_file','rename_file','move_file')
    'codex-google-drive-google-docs' = @('get_document','create_document','batch_update_document','get_file_metadata')
    'codex-google-drive-google-sheets' = @('get_spreadsheet','create_spreadsheet','read_sheet_range','update_sheet_range','batch_update_spreadsheet','get_file_metadata')
    'codex-google-drive-google-slides' = @('get_presentation','create_presentation','batch_update_presentation','get_file_metadata')
    'codex-google-drive-google-drive-comments' = @('get_document','get_spreadsheet','read_sheet_range','get_presentation','get_file_metadata','list_comments','create_comment','reply_comment','resolve_comment')
    'codex-spreadsheets-excel-live-control' = @('list_open_workbooks','read_range','write_range','format_range','recalculate_workbook','save_workbook')
}
$backupDir = Join-Path $PSScriptRoot '../../output/office-connections/skill-backups'
[IO.Directory]::CreateDirectory([IO.Path]::GetFullPath($backupDir)) | Out-Null
foreach ($slug in $mapping.Keys) {
    $skill = $plugins.skills | Where-Object slug -eq $slug
    if (-not $skill) { throw "No existe $slug" }
    $backup = Join-Path $backupDir "$slug.json"
    if (-not (Test-Path -LiteralPath $backup)) { $skill | ConvertTo-Json -Depth 20 | Set-Content -LiteralPath $backup -Encoding utf8 }
    $server = if ($slug -eq 'codex-spreadsheets-excel-live-control') {'excel-live'} else {'google-drive'}
    $refs = @($mapping[$slug] | ForEach-Object {"$server/$_"})
    if ($server -eq 'excel-live') {
        $adaptation = @'
## Adaptación de ejecución para OpenDuet (Windows)
Esta instalación tiene un puente nativo con Excel de escritorio. Usa las herramientas excel-live declaradas por esta skill; no requiere una sesión Codex ni el complemento de ChatGPT.
Primero list_open_workbooks. Identifica el libro por su ruta exacta y la hoja; pregunta si hay ambigüedad. No puede abrir libros: el usuario debe abrirlos en Excel de Windows. read_range devuelve valores, fórmulas y hash. Antes de write_range o format_range, lee el rango y pasa expectedHash; si cambió, relee y revisa la modificación. Nunca inventes el hash.
Usa mode=values para texto literal y mode=formulas para fórmulas explícitas. La matriz debe coincidir con el rango. El puente limita funciones a aritmética y funciones locales habituales; rechaza vínculos externos, macros y funciones de red. No intenta evadir ese límite con la terminal.
Cada escritura pasa por la política y aprobaciones normales del harness. No modifica permisos ni cierra Excel. Recalcula, relee y verifica resultados. Guarda solo cuando el usuario haya pedido guardar o sea parte explícita de su tarea; guardar conserva también otros cambios existentes del libro. El servidor debe ejecutarse en Windows en la sesión del propietario configurado en OPENDUET_EXCEL_OWNER_ID.
Las indicaciones originales sobre sesiones Codex o herramientas del complemento son del entorno de origen y no son dependencias de este puente. Conserva sus criterios de calidad, precisión de rangos y preservación de cambios.
'@
    } else {
        $adaptation = @'
## Adaptación de ejecución para OpenDuet (Google Workspace)
Utiliza las herramientas google-drive declaradas por esta skill. Son REST oficiales con la cuenta Google conectada de la persona; no dependas de herramientas mcp__codex_apps, Spaces ni sesiones de Codex disponibles únicamente en el entorno original.
Resuelve archivo por URL/ID y verifica título y tipo antes de editar. Docs: get_document y batch_update_document con requiredRevisionId leído. Sheets: get_spreadsheet, read_sheet_range y update_sheet_range para rangos acotados; RAW es literal, USER_ENTERED interpreta fórmulas. batch_update_spreadsheet modifica formato y estructura. Slides: get_presentation y batch_update_presentation con requiredRevisionId. Las requests siguen los contratos oficiales de cada API. Si el resultado está truncado, acota fields o rango; nunca supongas lectura completa.
Lee contenido y preserva cambios existentes. Cada escritura está sujeta a la política y aprobación del harness. No hay herramientas de borrar archivos, cambiar permisos o compartir públicamente. Tras escribir, vuelve a leer y verifica el resultado antes de afirmar éxito. No reintentes una creación cuyo resultado sea incierto sin buscar primero si ya existe.
Drive permite crear carpetas, copiar, renombrar y mover archivos. Para comentarios, primero lee el contenido y los comentarios: create_comment requiere ubicación, cita exacta y texto; en Docs usa párrafo/cita, en Sheets hoja/rango A1, en Slides número de diapositiva/cita. El comentario puede quedar sin anclaje visual, por eso identifica su ubicación en el propio cuerpo. reply_comment y resolve_comment actúan solo sobre el ID leído. Comentar un archivo compartido puede notificar a sus colaboradores: respeta la autorización de envío y no inventes destinatarios.
Si Google rechaza permisos o expira la conexión, informa el error y solicita reconectar; no sustituyas una escritura fallida por un archivo local afirmando que editaste Google. La API de Sheets no ofrece una precondición atómica por revisión para update de valores; vuelve a leer inmediatamente antes de editar y evita escrituras amplias en libros con colaboración activa.
'@
    }
    $instructions = [regex]::Replace($skill.instructions,'(?s)^## Adaptación de ejecución para OpenDuet.*?\n--- FIN ADAPTACIÓN OPENDUET ---\r?\n\r?\n','')
    $body = @{slug=$slug;title=$skill.title;summary=$skill.summary;instructions="$adaptation`n--- FIN ADAPTACIÓN OPENDUET ---`n`n$instructions";global=($null -eq $skill.ownerUserId);tools=$refs} | ConvertTo-Json -Depth 15
    Invoke-RestMethod -Method Post "$api/skills" -ContentType 'application/json; charset=utf-8' -Body $body | Out-Null
    foreach ($ref in $refs) { Invoke-RestMethod -Method Post "$api/grants" -ContentType application/json -Body (@{kind='mcp';ref=$ref;agentId='openduet'} | ConvertTo-Json) | Out-Null }
    Invoke-RestMethod -Method Post "$api/grants" -ContentType application/json -Body (@{kind='skill';ref=$slug;agentId='openduet'} | ConvertTo-Json) | Out-Null
    Write-Output "$slug : $($refs.Count) herramientas vinculadas"
}
