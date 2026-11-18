# Corrección de Conversaciones — 9 de noviembre de 2026

Alcance: panel Conversaciones, navegación al historial, creación de canales y estados de herramientas dentro del chat. Se conserva el contenido existente.

## Errores corregidos

| Hallazgo | Corrección |
|---|---|
| El historial sin archivar aparecía dentro de Archivados. | Historial visible en una sección independiente; solo se archivan filas con `archivedAt`. |
| El panel se titulaba OpenDuet y no permitía buscar. | Encabezado Conversaciones y búsqueda por título o propósito, sin distinguir mayúsculas ni acentos. Incluye coincidencias archivadas. |
| Fallos de carga podían dejar la lista vacía sin recuperación. | Mensajes de carga, vacío y error, con Reintentar y preservación de búsqueda y datos en caché. |
| Regiones de desplazamiento anidadas dificultaban recorrer el historial. | Una región desplazable; búsqueda, cierre y Nuevo canal permanecen accesibles. |
| Las conversaciones históricas no seleccionaban Chat en la navegación. | Se conserva su encabezado propio y se marca Chat en la barra lateral. |
| Resúmenes de herramientas mezclaban español e inglés. | Conteos y estados en español; campo de mensaje con texto uniforme. |
| La traducción de los detectores de resultados dejó de reconocer rechazos y fallos del protocolo inglés. | Reconocimiento compatible con resultados en inglés y español; un rechazo no se presenta como acción realizada. |
| A 320 px se solapaban las áreas de los íconos y faltaba separación en el encabezado del canal. | Cuadrícula de seis columnas, ocho desde 380 px; encabezado compacto y objetivos de 44 px para íconos. |

## Verificación

- 96 pruebas aprobadas en `app-shell`, `channel-sheet`, `tool-activity`, `tool-result` y `multipart-tool-results`; ninguna fallida.
- TypeScript aprobado. Biome y `git diff --check` aprobados para los archivos modificados.
- Compilación de producción aprobada (2 min 21 s); los 538 archivos gzip coinciden con sus originales. Se conserva el aviso de Vite por paquetes grandes de dependencias, sin errores de compilación.
- Versión compilada verificada en `http://localhost:3020`: búsqueda sin acentos, cuatro coincidencias incluyendo una archivada, limpieza, cierre y reapertura. Sin errores de consola observados. Panel abierto y filtros despejados al entregar; captura `conversaciones-final.png`.
- Navegador real local: escritorio de 1280 px y emulación de 390 y 320 px. Búsqueda, limpieza, ausencia de resultados, coincidencias archivadas, apertura de la conversación actual, menú Más y conservación/cancelación del borrador comprobados.
- En el selector a 320 px, `scrollWidth` y `clientWidth` coinciden tanto en el diálogo como en las cuadrículas. Sin errores de consola observados en el recorrido de desarrollo.
- Pruebas de carga, fallos, reintento y mutaciones con datos aislados. No se enviaron mensajes, no se ejecutaron herramientas del agente ni se archivaron o borraron conversaciones reales.
- Impeccable: una pasada de detector; tres avisos informativos por texto de 16 px, usado en campos y filas compactas. Sin hallazgos bloqueantes del detector.
- Revisión visual independiente de Impeccable: `ship`, sin correcciones materiales pendientes en las superficies revisadas.

Evidencia local: `output/conversations-ui/` (capturas, pruebas, tipos, compilación y detector). La búsqueda opera sobre títulos y propósitos disponibles; no busca dentro de todo el cuerpo de los mensajes ni descarga todos los hilos para indexarlos.
