# Español y carga de OpenDuet — 9 de noviembre de 2026

Seguimiento de los pendientes de [la auditoría de UI](ui-audit-2026-11-09.md). Implementación local, sin publicar ni cambiar integraciones, permisos, modelos o datos personales.

## Cambios

- Más de 300 textos revisados: errores de modelo y conexión, voz, estados de tareas, administración, aprobaciones, solicitudes de acceso y recuperación del navegador. Etiquetas accesibles del historial y selector de archivos en español.
- Nombres y descripciones en español para las 11 habilidades incluidas y los conectores integrados. La traducción se aplica a la presentación cuando el registro conserva sus valores predeterminados. No sobrescribe registros personalizados, instrucciones, correos ni conversaciones. Los identificadores técnicos siguen siendo los originales.
- Descripciones legibles de las herramientas integradas de Gmail/Calendar y Rutinas, sin modificar esquemas ni instrucciones del modelo. Los avisos de cuentas compartidas explican revocaciones y quién podrá actuar con la cuenta.
- Un fragmento de JavaScript por componente de ruta, en lugar de agrupar todas las pantallas de cada sección. Los proveedores de chat y el registro de herramientas conservan su ciclo de vida.
- Compresión gzip de los archivos definitivos de producción. El servidor negocia `Accept-Encoding`, usa `Vary`, ETag/304 y respuestas HEAD. Solo los recursos compilados con hash son inmutables; el HTML se revalida. Las API quedan fuera de esta política.

## Medición reproducible

Unión de dependencias **estáticas de JavaScript** de la entrada, las rutas padre y la pantalla. Incluye dependencias compartidas una sola vez; no incluye CSS, fuentes, funciones opcionales cargadas dinámicamente ni tiempos de red. MB decimales. Misma metodología antes/después.

| Pantalla | Antes | Después | Reducción de JavaScript |
|---|---:|---:|---:|
| Chat | 3,47 MB | 3,47 MB | Sin cambio significativo |
| Configuración | 3,55 MB | 3,04 MB | 14,4 % |
| Habilidades | 3,86 MB | 3,08 MB | 20,2 % |
| Agentes | 3,86 MB | 3,05 MB | 21,1 % |
| Consumo | 3,86 MB | 3,04 MB | 21,2 % |

Además, la transferencia HTTP del archivo de entrada pasa de aproximadamente 613 kB sin compresión a 193 kB con gzip: **68,5 % menos**. Se verificó la igualdad del contenido descomprimido, su tipo JavaScript, `Vary: Accept-Encoding`, caché inmutable y respuesta condicional 304. El HTML responde `no-cache` y la API sigue respondiendo normalmente.

La compresión se genera después de las reescrituras finales de Vite. La comprobación de integridad compara los **538 archivos gzip** con sus originales; detectaría código o CSS comprimido desactualizado.

Estos números no son mediciones de LCP, INP, CLS, Lighthouse ni latencia del modelo. Persisten dependencias compartidas grandes del SDK de chat y bibliotecas de renderizado; el aviso de fragmentos mayores de 500 kB no se ocultó.

## Verificación

- **154 pruebas específicas aprobadas**, sin contar repeticiones: metadatos personalizados, resúmenes, aprobaciones, errores del modelo, navegación, Markdown/LaTeX, usabilidad, paneles, servidor HTTP/WebSocket, negociación gzip, cuentas compartidas y foco del historial.
- TypeScript del frontend y lint de los archivos revisados aprobados; compilación de producción terminada.
- Navegador: Configuración → Habilidades → abrir/cerrar Nueva habilidad sin guardar → Agentes → Consumo → Chat. Consumo mantiene los cinco modelos de la arquitectura. El chat muestra el compositor y no registra errores de consola en este recorrido; no se envió un mensaje nuevo al modelo.
- Habilidades legible en 1280 × 720 y 390 × 844; nombres personalizados preservados y menú/formulario conservados. Las capturas válidas corresponden al servidor de desarrollo; la versión compilada se verificó mediante navegación, árbol accesible y consola. Su exportación de imagen en la pestaña de fondo no produjo capturas válidas y se descartó. Preferencia de tema Sistema preservada y tamaño del navegador restaurado.
- Revisión independiente Impeccable: cuatro hallazgos editoriales corregidos y veredicto `ship` limitado a esa revisión. El detector produjo cinco falsos positivos por `<img>` dentro de comentarios, y dos avisos sobre estilos existentes, sin modificar esos estilos.
- Se inició una ejecución más amplia de `app/tests`, pero no pasó y se interrumpió. Contiene numerosas expectativas en inglés que no coinciden con la UI actual. Las expectativas de los recorridos específicos anteriores sí se actualizaron y pasaron. **No se declara aprobada la suite completa ni se atribuyen todos sus fallos a cambios preexistentes.**

## Uso y comprobación

La versión compilada optimizada está disponible en **http://localhost:3020**. El servidor de desarrollo existente sigue en el puerto 3010; su entrega de módulos no representa el rendimiento de producción.

Desde `openbot`:

```powershell
bun run --cwd app build
bun app/scripts/verify-static-build.ts
bun run --cwd app typecheck
```

Los archivos de evidencia están en `output/ui-audit/load/`: `baseline-bundle.json`, `performance-comparison.json`, `http-verification.json`, registros de pruebas/compilación y capturas. La auditoría no vuelve a certificar OAuth, envío de correos, ejecuciones programadas ni disponibilidad de modelos externos.

## Pendientes acotados

- Actualizar las expectativas restantes de la suite amplia y ejecutarla completa.
- Medir Core Web Vitals en dispositivos y condiciones de red representativos si se necesita un objetivo de tiempo de carga. La reducción de bytes ya está comprobada.
- Los nombres y descripciones de proveedores externos desconocidos, el contenido personalizado y las respuestas del modelo conservan el idioma de su fuente; no se traducen modificando los datos originales.
