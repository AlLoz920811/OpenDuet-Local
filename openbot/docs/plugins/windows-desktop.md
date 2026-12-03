# Control de Windows desde OpenDuet

Conector local `windows-desktop`, con Windows MCP 0.8.8 de CursorTouch (MIT),
instalado explícitamente por el propietario. No reutiliza ni exporta el runtime
Computer Use propietario de Codex. La skill de Codex importada es documentación;
el conector aporta la ejecución real independiente.

## Ejecución

El servidor OpenDuet debe ejecutarse en la sesión interactiva de Windows,
con el escritorio desbloqueado. Al primer uso inicia Windows MCP por stdio
mediante el SDK MCP, con consola oculta. El lanzador local carga Windows MCP 0.8.8
y limita el inventario antes de entrar a los proveedores de accesibilidad.
No abre puertos ni crea tareas programadas.
El subproceso termina al cerrar su conexión; se vuelve a iniciar tras reiniciar
OpenDuet o perder la conexión. No requiere Codex abierto ni cuotas adicionales.

Instalación reproducible: `uv tool install --python 3.14 windows-mcp==0.8.8`.
Variables privadas de `.env` (no contienen credenciales):

- `OPENDUET_WINDOWS_OWNER_ID`: propietario de la sesión OpenDuet autorizada.
- `OPENDUET_WINDOWS_MCP_COMMAND`: Python base indicado por `home` en el `pyvenv.cfg`
  de Windows MCP, seguido de `python.exe`. Ejecuta directamente el proceso MCP;
  evita capas de lanzadores que dificultan detener un proveedor bloqueado.
- `OPENDUET_WINDOWS_PYTHON`: Python del entorno de esa misma instalación.

Solo ese propietario, mediante el agente `openduet` y sus permisos de herramientas,
puede acceder. El Agente Visual puede abrir, observar y usar clics, texto y teclas
permitidas en Calculadora, Bloc de notas, Paint, Word, Excel, Chrome y VS Code.
Reconoce las ventanas mediante el ejecutable, la clase de ventana, el título y el
PID que Windows devuelve. La captura de accesibilidad se limita a la ventana
autorizada que está en primer plano.

## Herramientas y límites

`list_windows`, `open_app`, `focus_window`, `snapshot`, `click`, `type_text`,
`press_key`, `press_keys` y `scroll`. Solo `list_windows` y `snapshot` son lecturas; las otras
se clasifican como escrituras y conservan la política de aprobación y auditoría de OpenDuet.

Para abrir las cuatro aplicaciones nuevas, usa `open_app` con `word`, `excel`,
`chrome` o `vscode`. Se buscan ejecutables en las carpetas habituales de instalación
y se usan argumentos fijos para abrir una ventana nueva, sin documentos, proyectos
ni sitios indicados por el agente. `list_windows` acepta el mismo identificador
como filtro. La apertura se confirma al observar una ventana nueva con identidad
coincidente. Si aún no se observa, consulta el inventario antes de reintentar.

Flujo: listar/abrir → enfocar ventana exacta → observar → decidir una acción con
el `snapshotId` devuelto → comprobar la nueva observación. Cada entrada consume
su observación; caduca a los diez minutos. Justo antes de cada entrada se captura
otra vez el árbol. En Word, Excel, Chrome y VS Code se comprueba que el control
observado siga en la misma posición o conserve el foco, según la acción. Si cambió
la ventana o el control, se omite la entrada. Esto permite esperar una aprobación
o la cola del modelo sin actuar sobre una interfaz antigua. Se comprueban propietario,
agente, proceso permitido, ventana, foco, PID y geometría. Los puntos deben proceder
del árbol observado y estar dentro del contenido de la ventana. Los fallos no
se reintentan automáticamente. Una entrada enviada sin observación final confirmada
no acredita éxito; observar antes de decidir si corresponde reintentar.

La región de captura del proveedor puede contener ventanas superpuestas. El
adaptador devuelve únicamente la rama con el título exacto de la ventana elegida;
rechaza títulos ausentes o ambiguos y excluye contenido y coordenadas ajenos.
El texto multilínea del editor se conserva para comprobar la escritura.

`press_keys` admite hasta 16 teclas permitidas para una secuencia predeterminada.
Comprueba ventana y foco entre teclas, observa después de cada una y entrega el
resultado final con el número de pasos confirmados. Una interrupción no repite
la secuencia: requiere observar y continuar solo con lo pendiente. Reduce las
llamadas al modelo manteniendo sus cuotas.

El servidor MCP solo publica App, Snapshot, Click, Type, Shortcut y Scroll a su
cliente privado. No se publican PowerShell, archivos, Registro, procesos ni red.
La aplicación se abre con una ruta fija y argumentos separados; el modelo no
puede proporcionar comandos, rutas ni argumentos de ejecución. Se rechazan Win,
Alt+Tab, Ctrl+O, Ctrl+S y otros atajos de sistema. No admite autenticación ni
diálogos de abrir/guardar como. La telemetría del paquete está desactivada.

El inventario Win32 auxiliar es de solo lectura. Las acciones de escritorio las
ejecuta el servidor Windows MCP. Los controles nativos de intervención del usuario
del paquete se conservan.

El adaptador `windows-desktop-server.py` hereda las acciones oficiales. Obtiene
ventanas y foco por Win32 y limita la extracción UIA a procesos autorizados antes
de recorrerlos. Evita que una ventana ajena con un proveedor UIA lento bloquee el
editor. No se modifican los archivos del paquete instalado ni sus controles de
intervención. Un resultado de lanzamiento sólo acredita que se inició la app;
la escritura requiere una observación posterior verificable.

Verificación automatizada: `bun test server/tests/windows-desktop.test.ts`.
El descubrimiento sin UIA se prueba con
`python server/tests/windows-desktop-server.test.py`. El inventario expresa las
coordenadas en píxeles físicos, coherentes con Windows MCP incluso a escala 200%.
La evidencia de la prueba real desde el chat se conserva en
`output/windows-desktop-20261111/`.

Prueba real completada en Bloc de notas: el chat abrió una ventana nueva, escribió
«Windows MCP funciona desde el chat de OpenDuet» y confirmó el texto observado.
La captura independiente de la ventana verificó el mismo resultado. Cuotas sin
cambios. Calculadora y Paint permanecen en la lista autorizada, pero no están
validadas por esta prueba.
