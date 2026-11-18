// Local operator command. Secrets stay in the existing encrypted vault and never reach stdout.
import { eq } from "drizzle-orm";
import { createAuditStore } from "../src/audit";
import {
  createPolicyStore,
  DEFAULT_ACTION_POLICY,
} from "../src/computer/policy-store";
import { loadConfig } from "../src/config";
import { createCredentialStore } from "../src/credentials";
import { createDatabase } from "../src/db/client";
import { mcpUserCredentials } from "../src/db/schema";
import { callCalendarTool } from "../src/plugins/google-calendar-write";
import { createStoreContext } from "../src/plugins/plugin-store/context";
import { effectiveUrl } from "../src/plugins/plugin-store/model";
import { createPluginStore } from "../src/plugins/store";

const config = loadConfig();
const database = createDatabase(config.databaseUrl);
const policies = createPolicyStore(
  config.computer?.policy ?? DEFAULT_ACTION_POLICY,
  database,
);
await policies.load();
const options = {
  brokerProvider: "composio" as const,
  database,
  auditStore: createAuditStore(database),
  credentials: createCredentialStore(database),
  encryptionKey: config.keyEncryptionKey,
  policy: policies.get,
};
const store = createPluginStore(options);
try {
  if (process.argv[2] === "prepare") {
    await store.addServer({ key: "microsoft-teams", by: "local-operator" });
    if (!(await store.oauthClientFor("microsoft-teams"))) {
      const client = await store.oauthClientFor("microsoft-outlook");
      if (!client)
        throw new Error(
          "No existe un cliente OAuth de Microsoft 365 para reutilizar.",
        );
      await store.registerOAuthClient({
        serverId: "microsoft-teams",
        client,
        by: "local-operator",
      });
    }
    console.log(
      JSON.stringify({
        microsoftTeams: "registered",
        client: "existing-microsoft365-client",
        userConsent: "required",
      }),
    );
  } else if (process.argv[2] === "verify-calendar-write") {
    if (!process.argv.includes("--confirm-temporary-event"))
      throw new Error(
        "La prueba crea, edita y elimina su propio evento temporal. Usa --confirm-temporary-event solo con autorización.",
      );
    const [owner] = await database
      .select({ userId: mcpUserCredentials.userId })
      .from(mcpUserCredentials)
      .where(eq(mcpUserCredentials.serverId, "google-workspace"))
      .limit(1);
    if (!owner) throw new Error("No hay cuenta de Calendar conectada.");
    const context = createStoreContext(options);
    const { row, entry, access } =
      await context.requireServer("google-workspace");
    const { token } = await context.connectionTokenFor(
      row,
      entry,
      owner.userId,
      access,
    );
    const connection = { url: effectiveUrl(row, entry), token };
    const prior = new URL(
      "https://www.googleapis.com/calendar/v3/calendars/primary/events",
    );
    prior.search = new URLSearchParams({
      q: "OpenDuet synthetic connector validation",
      timeMin: "2000-01-01T00:00:00Z",
      timeMax: "2000-01-02T00:00:00Z",
      singleEvents: "true",
      maxResults: "50",
    }).toString();
    const priorResponse = await fetch(prior, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(30_000),
    });
    if (!priorResponse.ok)
      throw new Error(
        `No se pudo comprobar si existe una prueba previa: HTTP ${priorResponse.status}.`,
      );
    const priorData = await priorResponse.json();
    const unfinished = (priorData.items ?? []).filter(
      (item: { id: string; description: string }) =>
        item.id.startsWith("openduet") &&
        item.description ===
          `OpenDuet synthetic connector validation ${item.id}`,
    );
    if (unfinished.length) {
      console.log(
        JSON.stringify({
          unfinishedTests: unfinished.map(
            (item: { id: string; status: string }) => ({
              id: item.id,
              status: item.status,
            }),
          ),
        }),
      );
      throw new Error(
        "Hay una prueba anterior por recuperar. No se creará otra.",
      );
    }
    const id = `openduet${crypto.randomUUID().replaceAll("-", "")}`;
    const marker = `OpenDuet synthetic connector validation ${id}`;
    await Bun.write(
      "../output/office-connections/calendar-test-state.json",
      JSON.stringify({ id, marker, createdAt: new Date().toISOString() }),
    );
    console.log(JSON.stringify({ calendarTestId: id }));
    let created = false;
    let testError: unknown;
    try {
      const create = await callCalendarTool(
        connection,
        "calendar_create_event",
        {
          requestId: id,
          summary: "Prueba temporal de OpenDuet",
          description: marker,
          start: "2000-01-01T00:00:00Z",
          end: "2000-01-01T00:05:00Z",
        },
      );
      if (create.isError) throw new Error(create.text);
      created = true;
      const read = await callCalendarTool(connection, "calendar_get_event", {
        eventId: id,
      });
      if (read.isError) throw new Error(read.text);
      const data = JSON.parse(read.text);
      const update = await callCalendarTool(
        connection,
        "calendar_update_event",
        {
          eventId: id,
          etag: data.etag,
          summary: "Prueba temporal de OpenDuet verificada",
        },
      );
      if (update.isError) throw new Error(update.text);
      const verify = await callCalendarTool(connection, "calendar_get_event", {
        eventId: id,
      });
      const verified = JSON.parse(verify.text);
      if (
        verify.isError ||
        verified.summary !== "Prueba temporal de OpenDuet verificada" ||
        verified.description !== marker
      )
        throw new Error("Falló la lectura posterior a la edición.");
      console.log(
        JSON.stringify({
          calendar: { create: true, read: true, update: true, readback: true },
          eventId: id,
          verification: "operator-connector-test; no chat or model invocation",
        }),
      );
    } catch (error) {
      testError = error;
      // A lost POST response does not prove absence. Recover by the exact idempotency id.
      const recovery = await callCalendarTool(
        connection,
        "calendar_get_event",
        { eventId: id },
      );
      created =
        !recovery.isError && JSON.parse(recovery.text).description === marker;
    }
    try {
      if (created) {
        const check = await callCalendarTool(connection, "calendar_get_event", {
          eventId: id,
        });
        if (check.isError || JSON.parse(check.text).description !== marker)
          throw new Error(
            `Limpieza detenida: no se confirmó la propiedad del evento de prueba ${id}.`,
          );
        const url = `https://www.googleapis.com/calendar/v3/calendars/primary/events/${id}`;
        const removed = await fetch(`${url}?sendUpdates=none`, {
          method: "DELETE",
          headers: { authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(30_000),
        });
        if (!removed.ok)
          throw new Error(
            `No se pudo retirar el evento de prueba ${id}: HTTP ${removed.status}.`,
          );
        const verifyRemoval = await fetch(url, {
          headers: { authorization: `Bearer ${token}` },
          signal: AbortSignal.timeout(30_000),
        });
        const remaining = verifyRemoval.ok ? await verifyRemoval.json() : null;
        const deleted =
          [404, 410].includes(verifyRemoval.status) ||
          remaining?.status === "cancelled";
        console.log(JSON.stringify({ calendarCleanup: deleted, eventId: id }));
        if (!deleted)
          throw new Error(
            "No se pudo confirmar la eliminación del evento temporal.",
          );
      }
    } catch (cleanupError) {
      throw new AggregateError(
        testError ? [testError, cleanupError] : [cleanupError],
        `Falló la limpieza del evento temporal ${id}.`,
      );
    }
    if (testError) throw testError;
  } else if (process.argv[2] === "verify-read") {
    const [owner] = await database
      .select({ userId: mcpUserCredentials.userId })
      .from(mcpUserCredentials)
      .where(eq(mcpUserCredentials.serverId, "google-workspace"))
      .limit(1);
    if (!owner)
      throw new Error("No hay usuario con Google Workspace conectado.");
    for (const [ref, args] of [
      ["google-drive/list_recent_files", {}],
      ["google-workspace/calendar_list_events", { maxResults: 1 }],
      ["microsoft-teams/teams_get_profile", {}],
      ["microsoft-teams/teams_list_chats", {}],
      ["microsoft-teams/teams_list_teams", {}],
    ] as const) {
      try {
        const response = await store.callTool({
          ref,
          args,
          actorId: owner.userId,
          botId: "openduet",
        });
        let data: Record<string, unknown> | undefined;
        try {
          data = JSON.parse(response.text);
        } catch {}
        console.log(
          JSON.stringify({
            ref,
            ok: !response.isError,
            ...(response.isError
              ? { error: response.text.slice(0, 600) }
              : {
                  count: Array.isArray(data?.items)
                    ? data.items.length
                    : Array.isArray(data?.events)
                      ? data.events.length
                      : response.text
                          .split("\n")
                          .filter((x) => x.startsWith("- ")).length,
                  ...(ref.endsWith("profile")
                    ? { account: data?.userPrincipalName }
                    : {}),
                }),
          }),
        );
        if (
          ref === "microsoft-teams/teams_list_teams" &&
          !response.isError &&
          Array.isArray(data?.items) &&
          data.items.length
        ) {
          const teamId = data.items[0].id;
          const channels = await store.callTool({
            ref: "microsoft-teams/teams_list_channels",
            args: { teamId },
            actorId: owner.userId,
            botId: "openduet",
          });
          const listed = channels.isError ? null : JSON.parse(channels.text);
          console.log(
            JSON.stringify({
              ref: "microsoft-teams/teams_list_channels",
              ok: !channels.isError,
              count: listed?.items?.length,
              ...(channels.isError
                ? { error: channels.text.slice(0, 400) }
                : {}),
            }),
          );
          if (listed?.items?.length) {
            const messages = await store.callTool({
              ref: "microsoft-teams/teams_read_channel",
              args: { teamId, channelId: listed.items[0].id },
              actorId: owner.userId,
              botId: "openduet",
            });
            console.log(
              JSON.stringify({
                ref: "microsoft-teams/teams_read_channel",
                ok: !messages.isError,
                ...(messages.isError
                  ? { error: messages.text.slice(0, 400) }
                  : { count: JSON.parse(messages.text).items?.length }),
              }),
            );
          }
        }
      } catch (error) {
        console.log(
          JSON.stringify({
            ref,
            ok: false,
            error: error instanceof Error ? error.message : "Error",
          }),
        );
      }
    }
  } else throw new Error("Usa prepare o verify-read.");
} finally {
  await database.$client.close();
}
