import { expect, test } from "bun:test";
import { createOtelEventExporter } from "../src/telemetry/otel";

/**
 * The audit trail keeps the command a Bot ran in full; what leaves for an outside collector must
 * not carry the credentials in it. Checked against a real OTLP/HTTP collector on 127.0.0.1, because
 * the bytes on the wire are the thing that has to be clean.
 */
test("a command exported to the collector is scrubbed of the secrets in it", async () => {
  const secret = "fixture-value-7f3a91c0d2";
  const received: string[] = [];
  const collector = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      received.push(await request.text());
      return new Response("{}");
    },
  });
  try {
    const exporter = createOtelEventExporter({
      OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: `http://127.0.0.1:${collector.port}/v1/logs`,
    });
    exporter?.emit({
      eventType: "computer.action_allowed",
      targetType: "computer",
      targetId: "bot-1",
      actorUserId: null,
      initiatorKind: "person",
      initiatorId: null,
      payload: {
        bot: "bot-1",
        action: "computer_run_command",
        command: `curl -H "Authorization: Bearer ${secret}" https://api.example.test`,
        nested: { command: `export API_TOKEN=${secret}` },
        // A credential written positionally is the shape that used to survive: it is not a `NAME=value`
        // and not a named flag, so nothing matched it before it reached the wire.
        positional: { command: `redis-cli -a ${secret} SET k v` },
      },
    });
    await exporter?.shutdown();
  } finally {
    collector.stop(true);
  }
  const wire = received.join("");
  expect(wire).toContain("computer_run_command");
  expect(wire).toContain("[REDACTED]");
  expect(wire).not.toContain(secret);
});

test("Datadog can receive OTLP HTTP protobuf with an intake header", async () => {
  const received: { type: string | null; header: string | null; body: string }[] = [];
  const collector = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      received.push({
        type: request.headers.get("content-type"),
        header: request.headers.get("dd-api-key"),
        body: new TextDecoder().decode(await request.arrayBuffer()),
      });
      return new Response(new Uint8Array(), { headers: { "content-type": "application/x-protobuf" } });
    },
  });
  try {
    const exporter = createOtelEventExporter({
      OTEL_EXPORTER_OTLP_LOGS_ENDPOINT: `http://127.0.0.1:${collector.port}/v1/logs`,
      OTEL_EXPORTER_OTLP_LOGS_HEADERS: "dd-api-key=sample-test-key",
      OTEL_EXPORTER_OTLP_LOGS_PROTOCOL: "http/protobuf",
    });
    exporter?.emit({
      eventType: "chat_job.completed", targetType: "chat_job", initiatorKind: "system", payload: {},
    });
    await exporter?.shutdown();
  } finally {
    collector.stop(true);
  }
  expect(received).toHaveLength(1);
  expect(received[0]).toMatchObject({ type: "application/x-protobuf", header: "sample-test-key" });
  expect(received[0]?.body).toContain("chat_job.completed");
});
