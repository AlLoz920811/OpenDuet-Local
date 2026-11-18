# Agentes: observabilidad del harness

`/agents` presenta tareas delegadas primero y el catálogo de roles a su lado en escritorio. En pantallas pequeñas los bloques se apilan y el acceso está en Menú → Administrar → Agentes. Los enlaces antiguos `/agents?agent=...` y `/agents?new=true` conservan su destino de administración de asistentes.

La página consulta cada 2 segundos las API autenticadas `GET /api/multi-agent` y `GET /api/multi-agent/models`. Al desplegar un flujo consulta su detalle por ID. Las consultas periódicas se pausan en segundo plano. No inicia modelos, comprobaciones facturables, herramientas, aprobaciones ni cancelaciones.

Los flujos que requieren atención preceden a los activos y al historial. El motivo de una aprobación pendiente o un resultado incierto aparece en el resumen. Los filtros y detalles abiertos se conservan al actualizar. La API limita el listado a los 50 flujos más recientes de la cuenta; la página indica este alcance.

Los modelos del catálogo vienen del servidor. En una tarea iniciada se muestra el modelo registrado en `agent.started`; sin ese evento se indica explícitamente el modelo configurado. La actividad del evaluador se deriva de tareas en revisión. Las comprobaciones de disponibilidad son históricas y se muestran con su fecha. Un error de actualización conserva los datos previos, muestra recuperación manual y evita presentar actividad anterior como actual.

La fixture `server/scripts/verify-agents-observability.ts` permite verificar actualizaciones locales sin modelos ni herramientas. Crea una fila explícitamente sintética con clave propia; sus acciones `wait`, `review`, `complete` y `remove` se restringen a esa fila y a su propietario. Ejecutar desde `openbot` con Bun y la configuración local cargada. Retirar siempre la fixture al terminar.

Pruebas del panel: `bun test --cwd app tests/agents-observability.test.tsx`. Incluyen actualización conservando filtros, catálogo dinámico, modelo ejecutado, dependencias, aprobación visible, resultados, error conservando datos, estados vacíos y compatibilidad de rutas. Navegación: `bun test --cwd app tests/app-shell.test.tsx -t 'main navigation|tab|shortcut'`.
