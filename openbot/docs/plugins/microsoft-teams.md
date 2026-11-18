# Microsoft Teams en OpenDuet

Conector directo a Microsoft Graph v1.0 con OAuth delegado por persona. Requiere
una cuenta de trabajo o escuela con acceso a Teams. No instala un bot en Teams;
la entrega de conversaciones de OpenDuet dentro de Teams sigue siendo la función
independiente de OpenTag.

## Configuración

1. Añadir `microsoft-teams` desde el catálogo y registrar un cliente OAuth web de
   Microsoft Entra con retorno `/api/plugins/oauth/callback` en la URL pública
   del servidor. Puede reutilizarse el cliente de Outlook de la misma organización.
2. Conectar la cuenta desde `/connections/microsoft-teams`. El consentimiento
   es individual; no hace falta consentir para toda la organización. La política
   del tenant puede exigir intervención de un administrador.
3. Conceder herramientas al agente. Las lecturas no habilitan envíos por sí solas.

Permisos: `User.Read`, `Team.ReadBasic.All`, `Channel.ReadBasic.All`, `Chat.Read`,
`ChannelMessage.Read.All`, `ChatMessage.Send`, `ChannelMessage.Send` y
`offline_access`. Los mensajes solo se envían por solicitud explícita y pasan por
la clasificación de escritura, inspección, aprobación y comprobación de audiencia.

## Verificación

`teams_get_profile` identifica la cuenta. `teams_list_chats` y `teams_list_teams`
comprueban el acceso real. Una lista vacía no prueba lectura de mensajes de un
canal. La paginación solo acepta URLs del mismo recurso en Microsoft Graph;
no se reintenta automáticamente un envío incierto. Los resultados indican
recortes de texto o filas. Las pruebas de contrato no envían mensajes reales.

Referencia: https://learn.microsoft.com/graph/api/resources/teams-api-overview
