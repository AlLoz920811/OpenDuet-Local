# Tareas programadas

`/tasks` muestra las tareas de una sola vez y las recurrentes que programas de forma explícita. `/routines` conserva el mismo acceso para enlaces anteriores. Las tareas históricas y sus conversaciones se conservan.

Para programar una sola ejecución desde el chat, escribe, por ejemplo, «El 12 de febrero de 2028 a las 09:30, hora de Ciudad de México, recuérdame aquí revisar el presupuesto». Revisa la fecha, la hora y el destino en la solicitud de aprobación. Después de la ejecución, la tarea queda sin próxima fecha automáticamente.

En **Nueva tarea programada**, describe qué debe hacer el asistente y cuándo se repite. **Interpretar descripción** prepara los campos sin guardar ni ejecutar nada. Revisa las instrucciones, frecuencia, hora, zona horaria, asistente y chat de destino, y pulsa **Guardar tarea**. También puedes llenar los campos directamente. Una descripción ambigua pide aclaración en vez de inventar un horario.

Desde la fila de una tarea recurrente puedes editar, activar o pausar, ejecutar ahora, consultar el historial y eliminar. El formulario admite horarios diarios, de lunes a viernes, semanales, mensuales, intervalos y cron avanzado. El intervalo mínimo es de 15 minutos. La zona inicial es `America/Mexico_City` y puede cambiarse antes de guardar.

La investigación proactiva es independiente de estas rutinas. Su control se retiró de la página de memoria del asistente; las fuentes de memoria siguen disponibles para consultas solicitadas. Abrir Chat ya no inicia una bienvenida que consulta correo y calendario ni un resumen diario: una conversación comienza al enviar un mensaje y las recurrencias se definen como tareas programadas.

## Ejecución local

`bun run dev` inicia aplicación, servidor y worker. El worker carga `.env` y necesita `DATABASE_URL`, `SERVER_INTERNAL_URL` y `WORKER_SHARED_SECRET`. Comprueba las rutinas cada 30 segundos y entrega la ejecución al servidor. Los procesos deben permanecer encendidos; cerrar el equipo no traslada la ejecución a la nube.

La API de rutinas utiliza la sesión para determinar el propietario. La creación y edición manual comparten el mismo almacén, límites y validación de acceso al chat que las herramientas conversacionales. `POST /api/routines/preview` solo interpreta, `POST /api/routines` guarda y `PATCH /api/routines/:id` modifica. El modelo no puede elegir al propietario ni autorizar herramientas a través de una descripción.
