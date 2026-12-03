---
name: "OpenDuet"
description: "Sistema visual del espacio de trabajo local, sus superficies de operación y observación de agentes."
colors:
  duet-accent: "#6430ab"
  duet-accent-dark: "#b49ae8"
  duet-accent-soft: "#f0ebfa"
  duet-accent-soft-dark: "#2a2140"
  duet-on-accent: "#ffffff"
  duet-on-accent-dark: "#1a1033"
  duet-surface: "#f6f6f8"
  duet-surface-dark: "#111113"
  duet-card: "#ffffff"
  duet-card-dark: "#1c1c1f"
  duet-ink: "#18181b"
  duet-ink-dark: "#f4f4f5"
  duet-ink-2: "#55555e"
  duet-ink-2-dark: "#a1a1aa"
  duet-ink-3: "#6b6b75"
  duet-ink-3-dark: "#8e8e98"
  duet-hair: "rgb(24 24 27 / 9%)"
  duet-hair-dark: "rgb(255 255 255 / 10%)"
  duet-hair-2: "rgb(24 24 27 / 6%)"
  duet-hair-2-dark: "rgb(255 255 255 / 7%)"
  duet-tile: "#f1f1f4"
  duet-tile-dark: "#26262b"
  duet-black: "#111114"
  duet-black-dark: "#f4f4f5"
  duet-on-black: "#ffffff"
  duet-on-black-dark: "#111114"
  duet-status-done: "#147a3a"
  duet-status-done-dark: "#4ade80"
  duet-status-done-soft: "#e6f4ea"
  duet-status-done-soft-dark: "#14301f"
  duet-status-needs: "#a34a06"
  duet-status-needs-dark: "#fbbf24"
  duet-status-needs-soft: "#fdf3e1"
  duet-status-needs-soft-dark: "#3a2a0c"
  duet-status-working: "#1d4ed8"
  duet-status-working-dark: "#7aa2ff"
  duet-status-working-soft: "#eaf0fd"
  duet-status-working-soft-dark: "#18233d"
  duet-status-problem: "#b91c1c"
  duet-status-problem-dark: "#f87171"
  duet-status-problem-soft: "#fbeaea"
  duet-status-problem-soft-dark: "#3a1717"
  background: "oklch(0.985 0 0)"
  background-dark: "oklch(0.145 0 0)"
  foreground: "oklch(0.145 0 0)"
  foreground-dark: "oklch(0.985 0 0)"
  primary: "oklch(0.205 0 0)"
  primary-dark: "oklch(0.922 0 0)"
  primary-foreground: "oklch(0.985 0 0)"
  primary-foreground-dark: "oklch(0.205 0 0)"
  border: "oklch(0.922 0 0)"
  border-dark: "oklch(1 0 0 / 10%)"
  input: "oklch(0.922 0 0)"
  input-dark: "oklch(1 0 0 / 15%)"
  muted: "oklch(0.96 0 0)"
  muted-dark: "oklch(0.269 0 0)"
  muted-foreground: "oklch(0.5 0 0)"
  muted-foreground-dark: "oklch(0.708 0 0)"
  ring: "oklch(0.708 0 0)"
  ring-dark: "oklch(0.556 0 0)"
  destructive: "oklch(0.577 0.245 27.325)"
  destructive-dark: "oklch(0.704 0.191 22.216)"
typography:
  display:
    fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.5rem"
    lineHeight: "1.75rem"
    letterSpacing: "-0.018em"
    fontWeight: 600
  nav:
    fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.125rem"
    lineHeight: "1.375rem"
    letterSpacing: "-0.011em"
  body:
    fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "1.0625rem"
    lineHeight: "1.4375rem"
    letterSpacing: "-0.011em"
  message:
    fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.9375rem"
    lineHeight: "1.4375rem"
    letterSpacing: "-0.011em"
  sub:
    fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.9375rem"
    lineHeight: "1.25rem"
    letterSpacing: "-0.006em"
  caption:
    fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.8125rem"
    lineHeight: "1rem"
    letterSpacing: "0"
  compact-body:
    fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.875rem"
    lineHeight: "1.5rem"
  compact-meta:
    fontFamily: "Inter, ui-sans-serif, system-ui, sans-serif"
    fontSize: "0.75rem"
    lineHeight: "1.25rem"
rounded:
  sm: "0.33rem"
  lg: "0.55rem"
  xl: "0.77rem"
  2xl: "0.99rem"
  duet-radius-card: "20px"
  duet-radius-field: "22px"
  full: "9999px"
spacing:
  1: "0.25rem"
  2: "0.5rem"
  3: "0.75rem"
  4: "1rem"
  5: "1.25rem"
  6: "1.5rem"
  8: "2rem"
  12: "3rem"
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.primary-foreground}"
    rounded: "{rounded.lg}"
    padding: "0 0.625rem"
  button-outline:
    backgroundColor: "{colors.background}"
    textColor: "{colors.foreground}"
    rounded: "{rounded.lg}"
    padding: "0 0.625rem"
  button-ghost:
    textColor: "{colors.foreground}"
    rounded: "{rounded.lg}"
    padding: "0 0.625rem"
  input:
    textColor: "{colors.foreground}"
    rounded: "{rounded.lg}"
    padding: "0.25rem 0.625rem"
  nav-selected:
    backgroundColor: "{colors.duet-accent-soft}"
    textColor: "{colors.duet-accent}"
    rounded: "{rounded.xl}"
  filter-selected:
    backgroundColor: "{colors.duet-accent-soft}"
    textColor: "{colors.duet-accent}"
    rounded: "{rounded.lg}"
    padding: "0 0.75rem"
  work-badge:
    textColor: "{colors.duet-ink-2}"
  duet-card:
    backgroundColor: "{colors.duet-card}"
    textColor: "{colors.duet-ink}"
    rounded: "{rounded.duet-radius-card}"
  disclosure:
    textColor: "{colors.duet-accent}"
    rounded: "{rounded.sm}"
---

# Design System: OpenDuet

## Overview

**Creative North Star: "OpenDuet"**

OpenDuet mantiene un espacio de trabajo local, sobrio y legible: superficies neutras, texto como contenido principal y acento violeta para orientación y selección. Las superficies de operación y la extensión Agentes conservan el shell y los componentes existentes; no establecen una identidad visual nueva.

La densidad cambia con la tarea: conversación y navegación usan la escala Duet; la observación de agentes usa filas compactas, separadores finos y detalle desplegable. La interfaz conserva temas claro y oscuro y permite leer estados, modelos y causas sin depender del color.

La orientación permanece al pasar del trabajo diario a la configuración: navegación accesible, título propio y acciones vinculadas a su contexto. Las opciones avanzadas se descubren mediante grupos desplegables y las funciones no disponibles explican su requisito en el lugar donde se usarían.

La presentación en español abarca controles, estados, errores, nombres accesibles y confirmaciones. El contenido escrito por las personas y los identificadores técnicos conservan su idioma y significado. La entrega de las pantallas conserva el diseño existente y carga sus componentes por ruta.

Este registro procede de `src/styles.css`, `src/components/duet/kit.tsx`, los primitivos de `src/components/ui/`, el shell de `src/components/shell/`, `PageShell`, `DetailPanel` y las implementaciones de Agentes, Capacidades, Configuración y Administración. La dirección concreta de Agentes permanece en `agents-direction.md` y su contrato de `.impeccable/surfaces/`; no es una regla de composición para toda la aplicación.

La localización de metadatos se fundamenta en `src/lib/plugins/localized-metadata.ts` y `src/lib/plugins/queries.ts`; la entrega, en `vite.config.ts` y `serve.ts`. Las capturas existentes de Habilidades en `../output/ui-audit/load/habilidades-es-desktop.png` y `../output/ui-audit/load/habilidades-es-mobile.png` documentan esa superficie. Esta evidencia no certifica todos los flujos ni establece resultados de Core Web Vitals.

**Key Characteristics:**

- Neutros fríos con acento violeta reservado a señales funcionales.
- Inter, jerarquía por tamaño y peso, y tipografía que sigue el tamaño del navegador.
- Superficies redondeadas y filas planas según la función del componente.
- Controles táctiles amplios, estados escritos y detalle progresivo.
- Navegación persistente, títulos propios y opciones avanzadas agrupadas.
- Español para la interfaz y preservación del contenido de sus autores.

## Colors

Una base gris de matiz frío sostiene un acento violeta y colores semánticos de trabajo. Los valores exactos y sus pares oscuros están en el frontmatter; el sufijo `-dark` registra el valor de `.dark`, no un rol nuevo que deba usarse directamente en componentes. En código se consume la variable sin sufijo y el tema la resuelve.

### Primary

- **Violeta de orientación:** `duet-accent`, `duet-accent-soft` y `duet-on-accent` forman el acento de navegación, selección, vínculos y foco.
- **Acción de alto contraste:** `primary` y `primary-foreground` pertenecen al botón compartido; `duet-black` y `duet-on-black` son el par equivalente usado por acciones Duet. Se invierten en oscuro.

### Secondary

- **Estado del trabajo:** los pares `duet-status-done`, `duet-status-needs`, `duet-status-working` y `duet-status-problem` con sus fondos `-soft` corresponden a las píldoras y líneas de estado Duet.
- **Error del primitivo:** `destructive` es el rol del componente UI y de los errores en Agentes. No se sustituye por el rojo Duet: ambos contratos existen.
- **Variante compacta de Agentes:** `WorkBadge` usa el acento para ejecución/revisión, `destructive` para fallo y tinta secundaria para los demás estados. Registra una variante de componente; no redefine las píldoras de tareas existentes.

### Neutral

- **Superficie y tarjeta:** `duet-surface` rodea el espacio de trabajo; `duet-card` soporta paneles, tarjetas y navegación.
- **Jerarquía de tinta:** `duet-ink`, `duet-ink-2` y `duet-ink-3` distinguen contenido, apoyo y metadatos.
- **División y selección neutra:** `duet-hair`, `duet-hair-2` y `duet-tile` construyen separadores, límites y hover.
- **Primitivos compartidos:** `background`, `foreground`, `border`, `input`, `muted`, `muted-foreground` y `ring` conservan la paleta OKLCH de los componentes UI.

**The Role Color Rule.** Usa los roles semánticos existentes y sus pares de tema; el acento señala selección, navegación o actividad y no colorea los títulos de sección.

**The Text Carries State Rule.** Acompaña el estado con palabras e iconos: un cambio de color por sí solo no comunica progreso ni bloqueo.

## Typography

**Display Font:** Inter, con las alternativas de la pila del frontmatter.
**Body Font:** Inter. El proyecto importa Inter Variable y lo declara en la capa de tema; el cuerpo y el shell conservan la pila Inter de `src/styles.css`.

**Character:** Una sola familia sin contraste editorial. Las funciones se distinguen por tamaño, peso y espacio; el shell activa `cv11` y `ss03` mediante `duet-face`.

### Hierarchy

- **Display:** títulos de pantalla y tarea; semibold.
- **Nav:** filas de menú y navegación grande.
- **Body:** títulos de tarjeta y fila; medium cuando el título debe liderar.
- **Message:** texto de conversación con interlineado amplio.
- **Sub:** botones Duet, chips, descripciones y encabezados discretos.
- **Caption:** marcas de tiempo y etiquetas de apoyo.
- **Compact body / meta:** variante observada en Agentes para objetivos, causas, modelos y fechas. Sus secciones usan títulos de 1 rem semibold; los nombres de rol usan 0.875 rem semibold. No sustituye la escala del shell.

Los pesos habituales son regular (400), medium (500) y semibold (600). Fechas y recuentos de Agentes usan cifras tabulares. Las descripciones de PageShell se limitan a una medida de lectura de aproximadamente 65 caracteres.

En Conversaciones, los nombres de canal y del historial comparten la variante compacta existente (16 px); el propósito usa texto secundario (13 px). Son medidas locales de las filas, coherentes con el historial anterior, y no sustituyen la escala Duet ni el tamaño raíz. El buscador conserva la tipografía del Input compartido.

**The Reading Scale Rule.** Conserva la escala en rem y el tamaño raíz del navegador; usa el peso para separar título, acción y texto auxiliar.

## Layout

El shell ocupa una altura de viewport y sus paneles desplazan el contenido internamente. `min-height: 0` y `overflow-y: auto` en PageShell permiten acceder al contenido largo; no se debe suprimir ese desplazamiento.

PageShell centra contenido con laterales de 1 rem y fondo de 3 rem; sus medidas son 48 rem para lectura y 64 rem para superficies amplias. Bajo el encabezado flotante reserva 92 px arriba. La escala de separación reutilizada avanza desde 0.25 rem hasta 3 rem, con espacios mayores entre secciones y menores entre texto relacionado.

En escritorio, el shell pasa a navegación lateral a partir de 64 rem: un contenedor de hasta 72 rem, columna de navegación de 12 rem y separación de 1 rem. La columna permanece en todas las páginas del shell, incluidas configuración y administración, y puede desplazarse cuando sus destinos exceden la altura disponible. En pantallas menores, Chat, Tareas programadas y Crear usan la barra inferior; las páginas secundarias mantienen título, regreso y menú. El espacio para la barra inferior se mide a partir de su altura real.

Los encabezados de sección permiten varias líneas y conservan su acción aunque no haya título. Las filas con estado y acciones preservan el texto completo cuando es necesario para decidir: en Computadoras, el estado admite saltos de línea y las acciones pasan debajo del contenido en pantallas pequeñas. Los paneles de detalle se sitúan al lado del contenido cuando caben ambas columnas y se abren en una hoja superpuesta cuando falta espacio.

La hoja Conversaciones limita su ancho a 400 px y deja 16 px del viewport libres en pantallas estrechas. Su título, búsqueda y creación permanecen fuera del desplazamiento; canales, historial, archivados y navegación secundaria comparten una sola región desplazable. En Nuevo canal, el selector conserva seis columnas de iconos en un viewport de 320 px y pasa a ocho desde 380 px, sin desbordamiento horizontal.

**The Orientation Stays Rule.** Mantén la navegación principal disponible al cambiar de superficie: lateral persistente en escritorio y menú accesible en páginas secundarias móviles, con el título propio de la página.

**Extensión Agentes:** usa PageShell amplio. A partir de 80 rem, actividad y catálogo forman dos columnas, con catálogo de 15 rem y separación de 2 rem. Por debajo se apilan; el límite del catálogo cambia de línea lateral a línea superior. Filtros y metadatos admiten varias líneas. Los objetivos se recortan a dos líneas solo mientras están cerrados; el motivo del bloqueo sigue visible y el detalle abierto conserva el texto completo.

## Elevation & Depth

La interfaz combina límites finos, diferencias de tono y sombras suaves. Las tarjetas Duet tienen sombra de tarjeta o elevada; el chrome flotante usa vidrio y sombra flotante. Agentes mantiene filas planas con separadores y hover tenue. El vidrio tiene fondo opaco de respaldo y solo activa transparencia con desenfoque cuando el navegador lo admite.

### Shadow Vocabulary

- **Card:** `--duet-shadow-card`, límite fino y caída suave; en oscuro predomina el límite.
- **Raised:** `--duet-shadow-raised`, para tarjetas elevadas.
- **Float:** `--duet-shadow-float`, para elementos flotantes y selección de segmentos.
- **Glass:** `--duet-shadow-glass`, borde luminoso interior más sombra flotante.

Los valores exactos por tema, desenfoque y tiempos se conservan en `.impeccable/design.json`. Las transiciones de estado toman la duración tap y la curva ease-out; entradas, cambios y hojas usan las duraciones existentes. Las animaciones que ya ofrecen modo de movimiento reducido conservan ese comportamiento.

**The Layer Has a Job Rule.** Las filas de observación permanecen planas; la sombra pertenece a una tarjeta o al chrome flotante que realmente forma otra capa.

## Shapes

La aplicación combina esquinas discretas en primitivos UI con tarjetas Duet más redondeadas y cápsulas completas para acciones o títulos. El frontmatter registra los radios reutilizados: los tamaños UI se derivan del radio base, mientras la tarjeta y el campo Duet conservan sus medidas explícitas. No se igualan todos los radios.

Los iconos son trazos SVG de extremos y uniones redondos en una cuadrícula de 24 unidades. Agentes usa iconos pequeños junto al estado; la navegación mantiene icono y texto. Los separadores son líneas finas y no crean una tarjeta por cada fila.

## Components

### Buttons

El botón UI conserva sus variantes primary, outline y ghost. Usa tamaño de texto pequeño y peso medium, radio discreto y foco con borde y anillo de 3 px. El shell impone una altura mínima de 44 px; disabled reduce opacidad y desactiva interacción. Outline utiliza borde y fondo neutros, con la variante oscura existente. Agentes usa outline para Actualizar y ghost para reintento de detalle.

Las acciones Duet ya existentes pueden ser cápsulas con el par `duet-black`/`duet-on-black`; no se convierten automáticamente al botón UI.

### Chips

El filtro de Agentes es un botón con `aria-pressed`, altura mínima de 44 px, radio UI y recuento tabular. Seleccionado usa el par de acento; sin seleccionar usa tinta secundaria y hover neutro. Es una variante distinta a la píldora OutcomePill, que presenta un estado y no es un control.

### Cards / Containers

DuetCard conserva radio de tarjeta, fondo de tarjeta, recorte de contenido y sombra de su nivel. Los grupos PageRows usan el radio UI y bordes, con filas interiores sin esquinas propias. La actividad de Agentes se dibuja directamente en el fondo, con divisores entre artículos.

### Inputs / Fields

El Input compartido usa fondo transparente en claro, borde de entrada, radio UI y foco de anillo. Su texto es de 1 rem en pantallas menores y 0.875 rem desde 48 rem. El shell garantiza el objetivo mínimo táctil. Placeholder, disabled y `aria-invalid` usan los roles del primitivo, incluidos sus ajustes oscuros. Agentes no incorpora un campo nuevo.

### Navigation

El TabBar compartido presenta icono y etiqueta. La selección coloca acento sobre fondo suave; hover sin selección usa tile y tinta principal. El foco tiene anillo de acento. Se convierte entre barra inferior y columna lateral según Layout; los accesos de escritorio no se fuerzan dentro de la barra móvil. Conexiones y Configuración son destinos explícitos de escritorio; Conversaciones abre el menú con canales e historial. Los encabezados secundarios conservan regreso, título central y acceso móvil al menú, sin duplicar un título visible en PageShell.

Las conversaciones anteriores y los grupos mantienen Chat seleccionado en la navegación lateral de escritorio, conservando el encabezado propio de su página.

Habilidades y Memoria tienen títulos propios y conservan enlaces entre ambas vistas en pantallas pequeñas; en escritorio esos destinos ya están en la navegación lateral. Configuración evita los alias Capacidades y Rutinas para destinos que se presentan como Habilidades, Memoria y Tareas programadas. Configurar asistentes nombra la gestión de perfiles y se distingue de Agentes, que muestra su actividad.

### Sheets and detail panels

El menú y las hojas compartidas ofrecen un cierre visible con nombre accesible y objetivo mínimo de 44 × 44 px. El menú se cierra al navegar y sus listas conservan desplazamiento. DetailPanel muestra el título junto a Cerrar detalles; cuando está cerrado, su contenedor lateral es inerte y queda fuera del árbol accesible, y su contenido se desmonta. No basta con reducir el ancho para ocultar controles interactivos. Las hojas mantienen las transiciones existentes y sustituyen el deslizamiento por desvanecimiento cuando se solicita movimiento reducido.

### Conversations and channel picker

Conversaciones tiene título visible y descripción accesible. El buscador indica su alcance: título o propósito, sin distinguir mayúsculas ni acentos; no promete buscar en el texto completo de los mensajes. Los títulos del historial usan resumen o primer mensaje disponible y reutilizan la caché; la lectura del primer mensaje sigue vinculada a la entrada de la fila en pantalla, sin descargar todas las conversaciones para filtrar.

Canales, Conversaciones anteriores y Archivados se presentan como grupos distintos. El historial anterior permanece visible y solo los elementos efectivamente archivados aparecen en Archivados. Una búsqueda muestra automáticamente las coincidencias archivadas sin cambiar la preferencia guardada de apertura. Carga, ausencia de conversaciones, ausencia de resultados y error tienen mensajes específicos; el error ofrece Reintentar y limpiar la búsqueda devuelve el foco al campo.

**The Conversation Scope Rule.** Nombra el alcance de la búsqueda y distingue el historial de lo archivado; revelar coincidencias no cambia la preferencia guardada de apertura.

Nuevo canal mantiene título y acciones en su encabezado compacto. Cancelar y Crear/Guardar usan texto de 15 px por debajo de 380 px y de 17 px desde ese ancho, con altura de 44 px. Los iconos tienen objetivos de 44 × 44 px; las opciones de color conservan 44 px de alto y reparten el ancho disponible, por lo que no todos sus objetivos son cuadrados. Ambos selectores usan radios con nombres accesibles, selección visible y foco. Escape cierra primero el selector y devuelve el foco; los cambios escritos conservan la confirmación de descarte de la hoja.

### Configuration rows and availability

Las opciones habituales de Administración se presentan en grupos de filas; Desarrollo y funciones avanzadas y Equipo y políticas avanzadas usan disclosures nativos cerrados inicialmente. Su resumen combina nombre, indicador de apertura y foco visible. La configuración revela detalle a petición sin eliminar sus destinos.

Cuando el selector de carpetas no tiene conexión de escritorio, permisos ni solicitudes pendientes, muestra su requisito de disponibilidad en lugar de botones sin uso. Si ya existen permisos, su información permanece visible. Los avisos distinguen este selector de las carpetas montadas en el contenedor. En Computadoras, el estado y las consecuencias de detener, restablecer o actualizar se explican junto a las acciones; las confirmaciones nombran el asistente afectado y permiten cancelar.

**The Decision Has Context Rule.** Conserva estado, requisito y consecuencias junto a la acción correspondiente; permite que el texto y los controles ocupen varias líneas antes de ocultar información necesaria para decidir.

### Activity rows and disclosures

La fila de Agentes es un botón completo con estado, objetivo, progreso y fecha. El motivo de espera o fallo permanece en su resumen. Abre un único flujo sin borrar el filtro; los detalles de resultado, criterios y registro usan disclosures nativos. El resumen tiene objetivo mínimo de 44 px y foco de acento. El registro largo tiene desplazamiento propio.

### Language and authored content

Los textos propios de la interfaz se presentan en español: navegación, botones, ayudas, estados de carga y error, confirmaciones y nombres accesibles. Las marcas, los identificadores técnicos, las direcciones de correo, los correos, las conversaciones y el contenido del usuario conservan su idioma y significado. Una traducción de la interfaz no reescribe instrucciones, esquemas ni datos del usuario.

El compositor general usa «Escribe un mensaje…» y las respuestas a tareas, «Escribe una respuesta…». Los resúmenes de actividad de herramientas se presentan en español y distinguen trabajo terminado de pasos pendientes, fallidos o rechazados. Esa presentación no redefine los estados del protocolo: se conserva el reconocimiento independiente de valores en inglés y español.

Los títulos y resúmenes de habilidades y conectores integrados se localizan únicamente en presentación y solo cuando ambos coinciden con sus valores predeterminados conocidos. Se respeta la procedencia del catálogo y se conservan los elementos personalizados o editados, incluso si mantienen un identificador integrado. Las consultas aplican esa presentación a la respuesta sin escribir los cambios en almacenamiento.

**The Spanish Interface Rule.** Escribe en español los textos de interfaz, errores, confirmaciones y nombres accesibles; conserva las marcas y los identificadores que la persona necesita reconocer.

**The Authored Content Rule.** Preserva el idioma y significado del contenido de sus autores; localiza los metadatos integrados solo mientras conservan los valores predeterminados y sin modificar los datos guardados.

### Approval decisions

Las acciones de aprobación explican en español qué se permite, a quién afecta y cómo continuar o recuperarse cuando algo falla. La presentación distingue permitir una vez, permitir siempre y rechazar, y conserva el contexto y el resultado de la decisión. Las confirmaciones y los mensajes de recuperación describen el efecto de la acción sin cambiar los identificadores ni el contenido que se está aprobando.

**The Approval Explains the Effect Rule.** Explica las consecuencias y la recuperación junto a las decisiones de aprobación, en español y con el contexto necesario para actuar.

### Loading and delivery

Los componentes de las rutas secundarias se separan individualmente; la entrada y la raíz conservan su comportamiento propio. Las dependencias comunes pueden compartirse entre rutas sin agrupar todas las pantallas de una sección en una descarga anticipada.

La entrega ofrece gzip cuando reduce el tamaño de un archivo final apto para compresión y el cliente lo acepta. La compresión se genera después de las reescrituras finales de imports y CSS, de modo que ambas representaciones contienen el mismo código. El HTML y los archivos sin hash se revalidan; solo los assets de compilación identificados por hash reciben caché inmutable. La respuesta distingue las representaciones mediante `Vary: Accept-Encoding` y ETag.

**The Route Owns Its Load Rule.** Mantén la carga por componente de ruta y comparte las dependencias comunes; comprime los archivos finales y reserva la caché inmutable para los assets con hash.

### Status and freshness

La identidad del agente se muestra con un punto de color junto al nombre en el catálogo, las tareas y la actividad del chat. La paleta de `AgentRoleLabel` define 22 colores con variantes para ambos temas. Las etiquetas escritas e iconos de estado indican el progreso.

WorkBadge combina SVG y palabra. Conexión, última lectura y última comprobación del modelo son textos separados del progreso. Los estados de carga, vacío y error se expresan con frases; un fallo de actualización conserva la lectura anterior y ofrece reintento. La disponibilidad histórica de un modelo no se presenta como actividad actual.

## Do's and Don'ts

### Do:

- Do reutiliza los roles claro/oscuro y los componentes del shell antes de definir colores o controles nuevos.
- Do conserva controles de al menos 44 px y foco visible, incluso cuando el texto sea compacto.
- Do muestra el motivo de un bloqueo junto al resumen que lo presenta y deja el detalle ampliado disponible.
- Do conserva desplazamiento, saltos de línea y el contexto de lectura en pantallas pequeñas.
- Do conserva navegación y título propio al entrar a configuración o administración.
- Do agrupa las opciones avanzadas en desplegables y explica la disponibilidad junto a su función.
- Do retira del foco y del árbol accesible los paneles cerrados y conserva un cierre visible en las hojas abiertas.
- Do escribe en español las etiquetas, los errores, los nombres accesibles y las consecuencias de una aprobación.
- Do conserva la separación individual de las rutas y genera la compresión desde los archivos finales.

### Don't:

- Don't conviertas los colores de estado en decoración de títulos o fondos de sección.
- Don't reduzcas el tamaño raíz del navegador ni ocultes contenido necesario para encajar en un viewport.
- Don't conviertas la composición específica de Agentes en una prohibición global de tarjetas.
- Don't mezcles actividad, frescura de los datos y última verificación de un modelo en una sola señal visual.
- Don't uses nombres alternativos para un mismo destino ni dupliques pestañas cuando la navegación lateral ya lo ofrece.
- Don't ocultes consecuencias o estados necesarios para decidir al compactar una fila en móvil.
- Don't traduzcas ni sobrescribas contenido del usuario o metadatos integrados que ya fueron personalizados.
- Don't trates el HTML como un asset inmutable ni atribuyas resultados de Core Web Vitals a la separación de rutas o la compresión.

**No canonizado:** las dimensiones puntuales, los datos sintéticos de las capturas y las diferencias locales de WorkBadge no se promueven a reglas globales. La tipografía compacta de Conversaciones y los ajustes del selector de canales describen esos componentes; no crean una nueva escala tipográfica global ni una regla de objetivos cuadrados para todos los colores. No se detectaron kickers, iconos de glifo tipográfico ni sombras duras que deban heredarse de esta extensión.
