import { expect, test } from "bun:test";
import {
  GEO_CHAT_FAULT_ENDPOINT,
  GEO_CHAT_FAULT_MARKER,
  geospatialChatFaultFetch,
  type GeospatialChatFaultProof,
} from "./support/geospatial-chat-fault";

const markedBody = JSON.stringify({
  origin: { address: GEO_CHAT_FAULT_MARKER },
  destination: { address: "Aeropuerto de Querétaro" },
});

function upstreamStub() {
  const calls: Parameters<typeof fetch>[] = [];
  const fetchStub = Object.assign(
    async (...args: Parameters<typeof fetch>) => {
      calls.push(args);
      return new Response("upstream");
    },
    { preconnect: () => {} },
  ) as typeof fetch;
  return { fetchStub, calls };
}

test("disabled harness preserves fetch itself, including a marked request", async () => {
  const { fetchStub, calls } = upstreamStub();
  const proofs: GeospatialChatFaultProof[] = [];
  const wrapped = geospatialChatFaultFetch(fetchStub, {
    enabled: false,
    recordProof: (proof) => proofs.push(proof),
  });
  expect(wrapped).toBe(fetchStub);
  await wrapped(GEO_CHAT_FAULT_ENDPOINT, { method: "POST", body: markedBody });
  expect(calls).toHaveLength(1);
  expect(proofs).toEqual([]);
});

test("only the exact POST endpoint and origin marker are intercepted; repeats never reach upstream", async () => {
  const { fetchStub, calls } = upstreamStub();
  const proofs: GeospatialChatFaultProof[] = [];
  const wrapped = geospatialChatFaultFetch(fetchStub, {
    enabled: true,
    recordProof: (proof) => proofs.push(proof),
  });
  expect(wrapped.preconnect).toBe(fetchStub.preconnect);

  const unrelated: Parameters<typeof fetch>[] = [
    [
      "https://example.invalid/directions/v2:computeRoutes",
      { method: "POST", body: markedBody },
    ],
    [
      `${GEO_CHAT_FAULT_ENDPOINT}?different=1`,
      { method: "POST", body: markedBody },
    ],
    [GEO_CHAT_FAULT_ENDPOINT, { method: "PUT", body: markedBody }],
    [GEO_CHAT_FAULT_ENDPOINT],
    [GEO_CHAT_FAULT_ENDPOINT, { method: "POST", body: "{invalid-json" }],
    [
      GEO_CHAT_FAULT_ENDPOINT,
      {
        method: "POST",
        body: JSON.stringify({
          origin: { address: "Jardín Zenea" },
          destination: { address: GEO_CHAT_FAULT_MARKER },
        }),
        headers: { "X-Goog-Api-Key": "synthetic-test-secret" },
      },
    ],
    [
      GEO_CHAT_FAULT_ENDPOINT,
      {
        method: "POST",
        body: JSON.stringify({
          origin: { address: `${GEO_CHAT_FAULT_MARKER} extra` },
        }),
      },
    ],
  ];
  for (const args of unrelated) {
    expect(await (await wrapped(...args)).text()).toBe("upstream");
    expect(calls.at(-1)?.[0]).toBe(args[0]);
    expect(calls.at(-1)?.[1]).toBe(args[1]);
  }
  expect(proofs).toHaveLength(0);

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const response = await wrapped(GEO_CHAT_FAULT_ENDPOINT, {
      method: "POST",
      body: markedBody,
      headers: { "X-Goog-Api-Key": "synthetic-test-secret" },
    });
    expect(response.status).toBe(429);
    expect((await response.json()).error.status).toBe("RESOURCE_EXHAUSTED");
    expect(proofs.at(-1)?.counter).toBe(attempt);
  }
  expect(calls).toHaveLength(unrelated.length);
  expect(Object.keys(proofs[0]!).sort()).toEqual([
    "case",
    "counter",
    "endpoint",
    "timestamp",
  ]);
  expect(proofs[0]?.case).toBe("F16");
  expect(proofs[0]?.endpoint).toBe(GEO_CHAT_FAULT_ENDPOINT);
  expect(Number.isNaN(Date.parse(proofs[0]!.timestamp))).toBe(false);
  expect(JSON.stringify(proofs)).not.toContain("synthetic-test-secret");
  expect(JSON.stringify(proofs)).not.toContain(GEO_CHAT_FAULT_MARKER);
});

test("Request inputs are inspected without consuming their body; proof failure still blocks locally", async () => {
  const { fetchStub, calls } = upstreamStub();
  const wrapped = geospatialChatFaultFetch(fetchStub, {
    enabled: true,
    recordProof: () => {
      throw new Error("test evidence unavailable");
    },
  });
  const request = new Request(GEO_CHAT_FAULT_ENDPOINT, {
    method: "POST",
    body: markedBody,
  });
  await expect(wrapped(request)).rejects.toThrow("test evidence unavailable");
  expect(request.bodyUsed).toBe(false);
  expect(await request.text()).toBe(markedBody);
  expect(calls).toHaveLength(0);
});
