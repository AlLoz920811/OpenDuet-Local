import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

const OUTPUT = resolve(
  import.meta.dir,
  "../../../output/geo-chat-suite-20261111",
);
const GOOGLE_TOOL =
  /google[-_/]?maps|google[-_/]?routes|google[-_/]?earth|compute_route_with_traffic|sample_alphaearth|compare_alphaearth|search_places|search_along_route|resolve_names|resolve_maps_urls|lookup_weather/i;
const SENSITIVE_KEY =
  /^(authorization|cookie|set-cookie|password|secret|client_secret|clientSecret|api_key|apiKey|access_token|accessToken|refresh_token|refreshToken|token|retrievalToken|contentToken|encrypted_value)$/i;

function object(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Only QA message fields and Google results reach this sanitizer; no config or credentials are read. */
export function publicValue(value: unknown): unknown {
  if (typeof value === "string") {
    const trimmed = value.trim();
    const tagged = trimmed.match(
      /^([\s\S]*?<untrusted_data\b[^>]*>\s*)([\s\S]*?)(\s*<\/untrusted_data>[\s\S]*)$/,
    );
    if (tagged) {
      try {
        return `${tagged[1]}${JSON.stringify(publicValue(JSON.parse(tagged[2]!)), null, 2)}${tagged[3]}`;
      } catch {
        /* Preserve provider text that is not JSON inside the safety wrapper. */
      }
    }
    if (
      trimmed.startsWith("{") ||
      trimmed.startsWith("[") ||
      trimmed.startsWith('"')
    ) {
      try {
        return publicValue(JSON.parse(trimmed));
      } catch {
        /* Plain text remains plain text. */
      }
    }
    return value
      .replace(/AIza[0-9A-Za-z_-]{30,}/g, "[REDACTED]")
      .replace(/Bearer\s+[0-9A-Za-z._~+/=-]+/gi, "Bearer [REDACTED]")
      .replace(
        /([?&](?:key|api_key|access_token|token)=)[^&\s"<>]+/gi,
        "$1[REDACTED]",
      );
  }
  if (Array.isArray(value)) return value.map(publicValue);
  const record = object(value);
  if (record)
    return Object.fromEntries(
      Object.entries(record).map(([key, entry]) => [
        key,
        SENSITIVE_KEY.test(key) ? "[REDACTED]" : publicValue(entry),
      ]),
    );
  return value;
}

const SQL = `
BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
SET LOCAL statement_timeout = '15s';
SET LOCAL TIME ZONE 'UTC';
WITH selected_channel AS (
  SELECT id, name, created_at, last_message, last_message_at
  FROM channels WHERE id = :'channel_id'
), bots AS (
  SELECT agent_id FROM channel_agents WHERE channel_id = :'channel_id'
), members AS (
  SELECT user_id FROM channel_memberships WHERE channel_id = :'channel_id'
), google_candidates AS (
  SELECT id, created_at, event_type, target_id,
         payload->>'bot' AS bot,
         payload->>'failure' AS failure
  FROM audit_events
  WHERE created_at >= :'since'::timestamptz AND created_at <= :'until'::timestamptz
    AND target_id ~ '^google-(routes|maps|earth-engine)/'
    AND event_type IN ('mcp.call_succeeded', 'mcp.call_failed', 'mcp.call_rejected')
    AND payload->>'bot' IN (SELECT agent_id FROM bots)
    AND COALESCE(payload->>'actor', actor_user_id) IN (SELECT user_id FROM members)
)
SELECT jsonb_build_object(
  'channel', (SELECT jsonb_build_object('id',id,'name',name,'createdAt',created_at,
      'lastMessageAt',last_message_at,
      'lastMessage',CASE WHEN last_message_at >= :'since'::timestamptz THEN last_message ELSE NULL END)
    FROM selected_channel),
  'bots', COALESCE((SELECT jsonb_agg(agent_id ORDER BY agent_id) FROM bots),'[]'::jsonb),
  'threadIds', COALESCE((SELECT jsonb_agg(DISTINCT thread_id) FROM intelligence_channel_mappings WHERE channel_id = :'channel_id'),'[]'::jsonb),
  'groupMessages', COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'agentId',agent_id,'threadId',thread_id,'content',text,'status',status,'createdAt',created_at) ORDER BY created_at,id)
    FROM group_messages WHERE channel_id = :'channel_id'
      AND created_at >= :'since'::timestamptz AND created_at <= :'until'::timestamptz
      AND status IN ('completed','failed')),'[]'::jsonb),
  'googleAuditCandidates', COALESCE((SELECT jsonb_agg(to_jsonb(g) ORDER BY created_at,id) FROM google_candidates g),'[]'::jsonb),
  'googleAuditSummary', COALESCE((SELECT jsonb_agg(to_jsonb(s) ORDER BY target_id,event_type)
    FROM (SELECT target_id,event_type,failure,count(*) AS count FROM google_candidates GROUP BY target_id,event_type,failure) s),'[]'::jsonb)
);
COMMIT;
`;

type DatabaseEvidence = {
  channel: { id: string; name: string; createdAt: string } | null;
  bots: string[];
  threadIds: string[];
  groupMessages: unknown[];
  googleAuditCandidates: unknown[];
  googleAuditSummary: {
    target_id: string;
    event_type: string;
    failure: string | null;
    count: number;
  }[];
};

async function databaseEvidence(
  channelId: string,
  since: string,
  until: string,
  container: string,
): Promise<DatabaseEvidence> {
  // Arguments are passed directly, never through a shell; psql quotes its variable literals.
  const child = Bun.spawn(
    [
      "docker",
      "exec",
      "-i",
      container,
      "psql",
      "-U",
      "openbot",
      "-d",
      "openbot",
      "-X",
      "-q",
      "-A",
      "-t",
      "--set=ON_ERROR_STOP=1",
      `--set=channel_id=${channelId}`,
      `--set=since=${since}`,
      `--set=until=${until}`,
    ],
    { stdin: "pipe", stdout: "pipe", stderr: "pipe" },
  );
  child.stdin.write(SQL);
  child.stdin.end();
  const [stdout, _stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (exitCode !== 0)
    throw new Error(
      `Read-only PostgreSQL export failed (exit ${exitCode}); no database error body was printed.`,
    );
  return JSON.parse(stdout.trim()) as DatabaseEvidence;
}

function publicHistory(
  stored: unknown[],
  since: string,
  channelCreatedAt: string,
  fromMessageId?: string,
) {
  const messages: Record<string, unknown>[] = [];
  const googleCalls: Record<string, unknown>[] = [];
  const callIds = new Set<string>();
  let undated = 0;
  let excludedUndated = 0;
  const channelIsNew = Date.parse(channelCreatedAt) >= Date.parse(since);
  const anchor = fromMessageId
    ? stored.findIndex((entry) => object(entry)?.id === fromMessageId)
    : -1;
  const selected = stored.filter((entry, index) => {
    if (fromMessageId && (anchor < 0 || index < anchor)) return false;
    const row = object(entry);
    if (!row) return false;
    const stamp = row.createdAt ?? row.created_at ?? row.timestamp;
    if (typeof stamp === "string" && Number.isFinite(Date.parse(stamp)))
      return Date.parse(stamp) >= Date.parse(since);
    undated += 1;
    if (!channelIsNew && anchor < 0) excludedUndated += 1;
    // A newly-created QA channel has no earlier history. For an older channel, fail closed.
    return channelIsNew || anchor >= 0;
  });
  for (const entry of selected) {
    const row = object(entry)!;
    if (row.role !== "user" && row.role !== "assistant") continue;
    const message: Record<string, unknown> = {
      id: row.id,
      role: row.role,
      content: publicValue(row.content),
    };
    const stamp = row.createdAt ?? row.created_at ?? row.timestamp;
    if (stamp !== undefined) message.createdAt = stamp;
    const calls = Array.isArray(row.toolCalls)
      ? row.toolCalls
      : Array.isArray(row.tool_calls)
        ? row.tool_calls
        : [];
    const publicCalls = calls.flatMap((entry) => {
      const call = object(entry);
      const fn = object(call?.function);
      const name = call?.name ?? fn?.name;
      if (!call || typeof name !== "string" || !GOOGLE_TOOL.test(name))
        return [];
      if (typeof call.id === "string") callIds.add(call.id);
      const projected = {
        id: call.id,
        name,
        arguments: publicValue(call.args ?? fn?.arguments),
      };
      googleCalls.push({ messageId: row.id, ...projected });
      return [projected];
    });
    if (publicCalls.length) message.toolCalls = publicCalls;
    messages.push(message);
  }
  const googleResults = selected.flatMap((entry) => {
    const row = object(entry)!;
    const callId = row.toolCallId ?? row.tool_call_id;
    return row.role === "tool" &&
      typeof callId === "string" &&
      callIds.has(callId)
      ? [{ id: row.id, toolCallId: callId, content: publicValue(row.content) }]
      : [];
  });
  return {
    messages,
    googleCalls,
    googleResults,
    undatedMessages: undated,
    excludedUndatedMessages: excludedUndated,
    ...(fromMessageId ? { fromMessageId, anchorFound: anchor >= 0 } : {}),
  };
}

async function main() {
  const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: {
      "channel-id": { type: "string" },
      since: { type: "string" },
      container: { type: "string", default: "openduet-postgres-1" },
      "skip-history": { type: "boolean", default: false },
      "from-message-id": { type: "string" },
    },
    strict: true,
  });
  const channelId = values["channel-id"];
  const sinceInput = values.since;
  if (!channelId || !/^[A-Za-z0-9_-]{1,160}$/.test(channelId))
    throw new Error("Provide --channel-id with the exact QA channel id.");
  if (
    !sinceInput ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(sinceInput) ||
    !Number.isFinite(Date.parse(sinceInput))
  )
    throw new Error("Provide --since as an ISO UTC timestamp ending in Z.");
  if (!/^[A-Za-z0-9_.-]+$/.test(values.container!))
    throw new Error("Invalid container name.");
  const since = new Date(sinceInput).toISOString();
  const capturedAt = new Date().toISOString();
  const db = await databaseEvidence(
    channelId,
    since,
    capturedAt,
    values.container!,
  );
  if (!db.channel)
    throw new Error(
      "The requested QA channel does not exist; nothing exported.",
    );
  const histories: Record<string, unknown>[] = [];
  const lifecycle: Record<string, unknown>[] = [];
  if (!values["skip-history"]) {
    for (const threadId of db.threadIds) {
      try {
        const response = await fetch(
          `http://localhost:3001/api/copilotkit/threads/${encodeURIComponent(threadId)}/events`,
          {
            method: "GET",
            redirect: "error",
            signal: AbortSignal.timeout(20_000),
          },
        );
        if (!response.ok)
          lifecycle.push({
            threadId,
            availability: "unavailable",
            status: response.status,
          });
        else {
          const body = object(await response.json());
          if (!Array.isArray(body?.events))
            lifecycle.push({ threadId, availability: "invalid-response" });
          else {
            const runEvents = body.events.flatMap((entry: unknown) => {
              const row = object(entry);
              if (
                !row ||
                !["RUN_STARTED", "RUN_FINISHED", "RUN_ERROR"].includes(
                  String(row.type),
                ) ||
                typeof row.timestamp !== "string" ||
                Date.parse(row.timestamp) < Date.parse(since)
              )
                return [];
              return [
                {
                  type: row.type,
                  runId: row.runId ?? row.run_id,
                  timestamp: row.timestamp,
                  ...(row.type === "RUN_ERROR"
                    ? {
                        code: row.code,
                        message: publicValue(
                          typeof row.message === "string"
                            ? row.message.slice(0, 400)
                            : undefined,
                        ),
                      }
                    : {}),
                },
              ];
            });
            const runs = new Map<unknown, Record<string, unknown>>();
            for (const event of runEvents) {
              if (event.runId === undefined) continue;
              const run = runs.get(event.runId) ?? { runId: event.runId };
              if (event.type === "RUN_STARTED")
                Object.assign(run, {
                  startedAt: event.timestamp,
                  status: "unclosed_in_snapshot",
                });
              else
                Object.assign(run, {
                  endedAt: event.timestamp,
                  status: event.type === "RUN_FINISHED" ? "finished" : "error",
                });
              runs.set(event.runId, run);
            }
            lifecycle.push({
              threadId,
              availability: "ready",
              runEvents,
              runs: [...runs.values()],
            });
          }
        }
      } catch {
        lifecycle.push({ threadId, availability: "unavailable" });
      }
      for (const agentId of db.bots) {
        const endpoint = `http://localhost:3001/api/copilotkit/threads/${encodeURIComponent(threadId)}/messages?agentId=${encodeURIComponent(agentId)}`;
        try {
          const response = await fetch(endpoint, {
            method: "GET",
            redirect: "error",
            signal: AbortSignal.timeout(20_000),
          });
          if (!response.ok) {
            histories.push({
              threadId,
              agentId,
              status: response.status,
              availability: "unavailable",
            });
            continue;
          }
          const body = object(await response.json());
          if (!Array.isArray(body?.messages)) {
            histories.push({
              threadId,
              agentId,
              availability: "invalid-response",
            });
            continue;
          }
          histories.push({
            threadId,
            agentId,
            availability: "ready",
            ...publicHistory(
              body.messages,
              since,
              db.channel.createdAt,
              values["from-message-id"],
            ),
          });
        } catch {
          histories.push({ threadId, agentId, availability: "unavailable" });
        }
      }
    }
  }
  const evidence = publicValue({
    capturedAt,
    channelId,
    since,
    auditUntil: capturedAt,
    sources: {
      database: "PostgreSQL SELECT in READ ONLY transaction",
      history:
        "GET local CopilotKit history proxy; no agent run or Google tool is invoked",
    },
    limitations: [
      "Individual-chat messages and toolcall bodies are not stored in the application's PostgreSQL schema; history comes from its local read proxy.",
      "Audit records have no channel/thread id. Candidates match channel bots, member actor and time only; they are not exact chat-to-call links.",
      "Only user/assistant message content, Google tool calls/results and completed/failed group text are exported; no system instructions, non-Google tool results, private details or configuration.",
      "Undated history is included only when this channel was created at or after since, or from the exact explicitly selected message id onward. History and database are separate read snapshots.",
      "Run lifecycle exports only event type, run id, timestamps and sanitized error text. An unclosed run in this snapshot is not proof that its worker remains active.",
    ],
    database: db,
    histories,
    lifecycle,
  });
  mkdirSync(OUTPUT, { recursive: true });
  const file = resolve(
    OUTPUT,
    `evidence-${capturedAt.replace(/[:.]/g, "-")}.json`,
  );
  writeFileSync(file, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(
    JSON.stringify({
      file,
      googleAuditCandidates: db.googleAuditCandidates.length,
      histories: histories.map((h) => ({
        threadId: h.threadId,
        availability: h.availability,
        messageCount: Array.isArray(h.messages) ? h.messages.length : 0,
        googleCalls: Array.isArray(h.googleCalls) ? h.googleCalls.length : 0,
      })),
    }),
  );
}

if (import.meta.main)
  main().catch((error: unknown) => {
    // Only our fixed messages are useful; never echo an HTTP response, config, headers or SQL data.
    console.error(
      error instanceof Error &&
        /^(Provide |Invalid container|Read-only PostgreSQL|The requested QA)/.test(
          error.message,
        )
        ? error.message
        : "Read-only evidence export failed; no response or credential content was printed.",
    );
    process.exitCode = 1;
  });
