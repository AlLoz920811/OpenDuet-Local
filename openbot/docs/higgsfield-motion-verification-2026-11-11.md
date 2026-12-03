# Verificación de Higgsfield en OpenDuet — 11 de noviembre de 2026

## Alcance

Conexión OAuth propia de OpenDuet a Higgsfield y prueba real de delegación
`Artista → Animador`. Entorno local: API `localhost:3001`, interfaz `localhost:3010`,
bot `openduet`. No se publicó el proyecto ni se usó el conector de Codex para
generar los medios de esta prueba.

La conexión corresponde a la cuenta autorizada en el navegador. Se descubrieron
186 herramientas; únicamente se concedió el subconjunto revisado de generación,
catálogo, saldo y consulta de resultados. Artista puede generar imágenes y Animador
videos, sujetos a las aprobaciones habituales. Las claves y tokens permanecen
en el almacenamiento de credenciales de OpenDuet y no se incluyen en la evidencia.

## Cambios

- Clasificación explícita de consultas sin reclasificar la generación como lectura.
- Filtro por rol y por referencia exacta, más diagnóstico de concesiones faltantes.
- Parámetros dinámicos del proveedor conservados como JSON serializado.
- Presupuesto acotado de 24 pasos para los dos roles de medios; los demás conservan
  su presupuesto anterior.
- Conservación de trabajos aceptados y prevención de envíos idénticos al reanudar
  o corregir un informe. Los resultados inciertos no se reenvían automáticamente.
- Harness reproducible con modo de observación que sólo consulta la ejecución
  existente, comprueba dependencias, resultados y cierre AGUI.
- Recuperación del seguimiento del chat ante silencio prolongado: reconecta el
  mismo run y cursor, con hasta tres intentos y esperas de 1/2/4 segundos, sin
  enviar otro `/run`. Conserva el ID activo durante replay; salir de la pantalla
  cierra el observador sin detener el trabajo del servidor.

## Ejecución real

Workflow: `2b2e6b71-a37a-4190-b496-99a5b46a07bf`.
Ambos especialistas ejecutaron `gpt-6.1-terra`, esfuerzo `high`.

| Rol | Modelo de medios | Trabajo | Cotización |
| --- | --- | --- | --- |
| Artista | `gpt_image_2_6` | `dea03935-aefe-497f-a723-9959db9699de` | 0.25 créditos |
| Animador | `seedance_2_5` | `62a894cd-656e-4c40-b9cc-a2a68c8d604d` | 12 créditos |

El video usa el ID de la imagen como `start_image`. Se solicitó una sola imagen
y un solo video, sin audio, publicación, compras, planes nuevos ni proyectos
adicionales. Límite del ensayo: 25 créditos; total cotizado: 12.25.
El saldo consultado pasó de 530.40 a 518.15 créditos: consumo observado de 12.25.

La primera tentativa truncó los argumentos del coordinador antes de crear un
workflow o invocar Higgsfield. Se comprobó su error terminal y ausencia de efectos
antes de iniciar esta ejecución con un DAG compacto. Las aprobaciones posteriores
reanudaron el mismo workflow; no se crearon generaciones de reemplazo.

Evidencia privada local:
`output/motion-media-verification/2026-11-11T19-40-01-825Z-d01df3ce/`.
Contiene los IDs, parámetros, consultas al proveedor y archivos descargados.
No publicar esta carpeta: los resultados pueden contener URLs privadas.

## Validaciones

- 48 pruebas específicas aprobadas, 540 aserciones: permisos, cotización,
  reanudación, deduplicación, límites y validación del informe completo.
- Regresión adicional de recibos multilínea: 13 pruebas de Higgsfield aprobadas,
  394 aserciones, dentro del mismo archivo de pruebas de medios.
- Seguimiento de interfaz: 37 pruebas unitarias y 2 pruebas DOM con transporte
  simulado aprobadas. Cubren silencio prolongado, segunda aprobación, replay
  histórico, desmontaje y ausencia de nuevos envíos. Biome de los cuatro archivos
  afectados aprobado; revisión independiente sin bloqueos. Typecheck final de
  la aplicación (`tsc --noEmit -p app/tsconfig.json`) aprobado, sin errores.
- Imagen consultada independientemente como `completed`; PNG de 1344 × 752,
  archivo decodificable e inspección visual del bosque sin personas ni texto.
- Video consultado independientemente como `completed`; H.264 / yuv420p,
  854 × 480, 24 FPS, 97 fotogramas, 4.041667 segundos, sin pista de audio.
  Decodificación completa con FFmpeg sin errores. Los fotogramas inicial,
  intermedio y final conservan composición, árboles y rocas de referencia.
- Reproducción real en Chrome: `ended=true`, duración completa, `readyState=4`
  y ningún error del elemento de video.
- Ambas tareas aceptadas en su primer intento dentro del workflow definitivo;
  cierre del chat persistido con `TEXT_MESSAGE_END` y `RUN_FINISHED`.
  El harness terminó con `ok=true`, sin acciones pendientes ni inciertas.
- Tras activar el runtime actualizado, `job_status` confirmó el mismo video
  completado; no se generaron archivos adicionales para esta comprobación.
- Compilación final de la interfaz aprobada. `localhost:3010` sirve el bundle
  `/assets/index-B0sQoxuQ.js`, comprobado con HTTP 200. Se conservó el servicio
  estático y se verificó la entrega del nuevo HTML y su recurso JavaScript.

Un `job_display` devolvió un error transitorio de sesión. La consulta independiente
de estado y una lectura posterior del propio especialista funcionaron con la misma
conexión. No se recreó OAuth ni se repitió la generación.

Esta prueba verifica conexión, generación y traspaso entre roles. No constituye
una evaluación exhaustiva de calidad cinematográfica, todos los modelos del
proveedor o dispositivos móviles.
