import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

/** Temporary F16 chat harness. Load explicitly; production never imports this module. */
export const GEO_CHAT_FAULT_ENDPOINT =
  "https://routes.googleapis.com/directions/v2:computeRoutes";
export const GEO_CHAT_FAULT_MARKER = "GEO-F16-QUOTA-TEST";
export const GEO_CHAT_FAULT_PROOF_PATH = resolve(
  import.meta.dir,
  "../../../output/geo-chat-suite-20261111/fault-proof.json",
);

export type GeospatialChatFaultProof = {
  timestamp: string;
  case: "F16";
  counter: number;
  endpoint: typeof GEO_CHAT_FAULT_ENDPOINT;
};

function writeProof(proof: GeospatialChatFaultProof): void {
  mkdirSync(dirname(GEO_CHAT_FAULT_PROOF_PATH), { recursive: true });
  // Only fixed, non-sensitive metadata is persisted. Never serialize request data or headers.
  writeFileSync(
    GEO_CHAT_FAULT_PROOF_PATH,
    `${JSON.stringify(proof, null, 2)}\n`,
  );
}

/** Preserve fetch's properties and pass every non-matching call through unchanged. */
export function geospatialChatFaultFetch(
  upstream: typeof fetch,
  options: {
    enabled: boolean;
    recordProof: (proof: GeospatialChatFaultProof) => void;
  },
): typeof fetch {
  if (!options.enabled) return upstream;
  let counter = 0;

  return new Proxy(upstream, {
    async apply(target, thisArg, args: Parameters<typeof fetch>) {
      const [input, init] = args;
      const request = input instanceof Request ? input : undefined;
      const url = request?.url ?? String(input);
      const method = (init?.method ?? request?.method ?? "GET").toUpperCase();

      if (url === GEO_CHAT_FAULT_ENDPOINT && method === "POST") {
        let isFaultCase = false;
        try {
          const body =
            typeof init?.body === "string"
              ? init.body
              : init?.body == null && request
                ? await request.clone().text()
                : undefined;
          isFaultCase =
            body !== undefined &&
            JSON.parse(body)?.origin?.address === GEO_CHAT_FAULT_MARKER;
        } catch {
          // Parsing or cloning must not change unrelated requests' original fetch behavior.
        }

        if (isFaultCase) {
          counter += 1;
          // A repeat remains blocked locally. Its counter exposes an unwanted retry.
          // If evidence cannot be written, fail locally rather than ever reaching Google.
          options.recordProof({
            timestamp: new Date().toISOString(),
            case: "F16",
            counter,
            endpoint: GEO_CHAT_FAULT_ENDPOINT,
          });
          return Response.json(
            {
              error: {
                code: 429,
                status: "RESOURCE_EXHAUSTED",
                message:
                  "F16: simulated daily quota exhaustion for chat verification.",
              },
            },
            { status: 429 },
          );
        }
      }

      return Reflect.apply(target, thisArg, args);
    },
  });
}

if (process.env.OPENDUET_GEO_CHAT_FAULT === "1") {
  globalThis.fetch = geospatialChatFaultFetch(globalThis.fetch, {
    enabled: true,
    recordProof: writeProof,
  });
}
