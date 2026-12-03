---
name: gestionar-tareas-del-chat
description: Consulta las tareas en curso y en cola del chat único, su posición y su progreso. Prepara la confirmación para eliminar una tarea, varias o todas las abiertas.
---

Usa esta habilidad del orquestador cuando el usuario pregunte por el tablero del chat. Lee el estado actual del usuario y del bot. Distingue las tres plazas de ejecución de la cola por orden de llegada. Indica si la tarea espera un recurso, una aprobación o su turno cuando el tablero lo indique.

El chat invoca la habilidad por lenguaje natural o con `/gestionar-tareas-del-chat`. «¿Qué tareas están en curso y cuáles en cola?» muestra ambos grupos. «¿Cómo va la tarea 3?» consulta un trabajo concreto. Estas consultas no crean trabajos.

Ante «elimina la tarea 4 y 2», presenta una sola confirmación con esos números y títulos en el orden solicitado. «Elimina todas las tareas» incluye las que están en curso, en pausa o en cola al preparar la tarjeta. Si falta alguna, pide aclaración. La selección conserva los identificadores aunque el tablero se renumere. Cuando la persona dice «elimínalas» después de consultar su estado, usa la selección de esa consulta. Solo retira las tareas cuando la persona confirma en la tarjeta. Si hay varias coincidencias, pide el número.
