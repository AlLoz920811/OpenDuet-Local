/**
 * Serve the built app, and pass its API calls to the server.
 *
 * NOT VITE. `vite preview` was doing this, run through `bun --bun` so that a machine with bun and
 * no Node could start it at all, and the combination is broken in a way that looks like the whole
 * product failing: Vite's proxy calls `socket.destroySoon()` when an upstream response ends, bun's
 * sockets do not implement it, and the process dies with `TypeError: socket.destroySoon is not a
 * function` on the FIRST call the app makes. So the app served its page, died, and the shell's
 * window went on saying "OpenBot is running" with nothing on the port. Measured on a real install.
 *
 * A development server was never the right thing to run in an installed application, which is what
 * the shell's own comment about this process already said. This serves a directory and forwards one
 * prefix, needs no Node, and has nothing in it that a dev server needs and an install does not.
 */

import { join, normalize, sep } from "node:path";
import { DICTATION_HTTP_IDLE_SECONDS } from "@openbot/shared/dictation";
import {
  LISTEN_HOST_VARIABLE,
  listenAddress,
  listenHosts,
} from "@openbot/shared/listen-host";
import { listenPort } from "@openbot/shared/listen-port";
import { file, type ServerWebSocket } from "bun";

const DIST = join(import.meta.dir, "dist");
const appPort = listenPort(process.env.APP_PORT, 3010);
if (!appPort.ok) {
  throw new Error(appPort.reason.replace(/^PORT /, "APP_PORT "));
}
const serverPort = listenPort(process.env.SERVER_PORT, 3001);
if (!serverPort.ok) {
  throw new Error(serverPort.reason.replace(/^PORT /, "SERVER_PORT "));
}
const PORT = appPort.port;
const SERVER = `http://127.0.0.1:${serverPort.port}`;

/**
 * Which file answers a path, or `null` when the app's own router should.
 *
 * Anything under `/assets` is a built file and a miss there is a genuine 404: answering index.html
 * would hand a script tag some HTML and fail in the console instead of in the network panel. Every
 * other miss is a client route (`/channel/...`), which is index.html.
 *
 * Pure, and tested, because the traversal guard lives here: a path is normalised and then checked
 * to be inside the directory, so `/../.env` cannot be served.
 */
export function fileFor(pathname: string): string | null {
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch (error) {
    if (error instanceof URIError) return null;
    throw error;
  }
  if (decoded.includes("\0")) return null;
  const wanted = normalize(join(DIST, decoded));
  if (wanted !== DIST && !wanted.startsWith(`${DIST}${sep}`)) return null;
  if (wanted === DIST || pathname.endsWith("/"))
    return join(DIST, "index.html");
  return wanted;
}

/** Whether the app's router should answer instead of the file system. */
export function isClientRoute(pathname: string): boolean {
  return !pathname.startsWith("/assets/") && !pathname.includes(".");
}

/** Whether this is a call for the server rather than the app. */
export function isApiCall(pathname: string): boolean {
  return pathname === "/api" || pathname.startsWith("/api/");
}

/** Respect an explicit gzip refusal even when a wildcard is also present. */
export function acceptsGzip(value: string | null): boolean {
  const encodings = (value ?? "")
    .toLowerCase()
    .split(",")
    .map((part) => {
      const [name, ...parameters] = part.trim().split(";");
      const quality = parameters
        .map((p) => p.trim())
        .find((p) => p.startsWith("q="));
      return { name, quality: quality ? Number(quality.slice(2)) : 1 };
    });
  const encoding =
    encodings.find((item) => item.name === "gzip") ??
    encodings.find((item) => item.name === "*");
  return Boolean(encoding && encoding.quality > 0 && encoding.quality <= 1);
}

/** HTML is revalidated; only content-addressed build assets are immutable. */
export async function staticResponse(
  request: Request,
  filename: string,
): Promise<Response> {
  const original = file(filename);
  const compressed = file(`${filename}.gz`);
  const useGzip =
    acceptsGzip(request.headers.get("accept-encoding")) &&
    (await compressed.exists());
  const body = useGzip ? compressed : original;
  const hashedAsset = /[\\/]assets[\\/].+-[\w-]{8,}\.[\w]+$/.test(filename);
  const etag = `"${body.size}-${body.lastModified}-${useGzip ? "gzip" : "identity"}"`;
  const headers = new Headers({
    "Content-Type": original.type,
    "Cache-Control": hashedAsset
      ? "public, max-age=31536000, immutable"
      : "no-cache",
    Vary: "Accept-Encoding",
    ETag: etag,
  });
  if (useGzip) headers.set("Content-Encoding", "gzip");
  if (
    request.headers
      .get("if-none-match")
      ?.split(",")
      .map((tag) => tag.trim().replace(/^W\//, ""))
      .includes(etag)
  ) {
    return new Response(null, { status: 304, headers });
  }
  headers.set("Content-Length", String(body.size));
  return new Response(request.method === "HEAD" ? null : body, { headers });
}

export function upstreamWebSocketHeaders(requestHeaders: Headers): Headers {
  const headers = new Headers();
  for (const name of ["authorization", "cookie", "origin"]) {
    const value = requestHeaders.get(name);
    if (value) headers.set(name, value);
  }
  return headers;
}

/**
 * Bun's WebSocket client: the DOM one, plus the two things Bun adds and the browser does not.
 *
 * `bun-types` hands the global `WebSocket` over to `lib.dom` whenever DOM is in `lib`, and this
 * project has DOM in `lib` for the browser code that is the rest of `app/`. What is left describes
 * the BROWSER's client, which has no `terminate()` and takes subprotocols where Bun takes options.
 * This file only ever runs under Bun and uses both.
 *
 * Stated as an extension of the DOM type rather than by reaching for `Bun.WebSocket`, because that
 * interface is written for projects WITHOUT DOM in `lib` and degrades to `{}` here — its events
 * come back untyped, which costs more than the two members it would buy. Same socket either way;
 * this is a type-level correction, not a different client.
 */
export type BunWebSocket = WebSocket & { terminate(): void };
export const BunWebSocket = globalThis.WebSocket as unknown as {
  new (url: string | URL, options?: { headers?: HeadersInit }): BunWebSocket;
  readonly OPEN: number;
};

type WebSocketBridge = {
  upstream: BunWebSocket;
  attach: (downstream: ServerWebSocket<WebSocketBridge>) => void;
  dispose: () => void;
};

/** Own the upstream before awaiting its handshake, including any immediate welcome frames. */
function prepareWebSocketBridge(upstream: BunWebSocket, signal: AbortSignal) {
  upstream.binaryType = "arraybuffer";
  let downstream: ServerWebSocket<WebSocketBridge> | undefined;
  const pending: (string | ArrayBuffer)[] = [];
  let pendingBytes = 0;
  let disposed = false;
  let timedOut = false;
  const { promise: opened, resolve } = Promise.withResolvers<boolean>();
  const timeout = setTimeout(() => {
    timedOut = true;
    dispose();
  }, 5_000);

  function finishHandshake(success: boolean) {
    clearTimeout(timeout);
    upstream.removeEventListener("open", onOpen);
    signal.removeEventListener("abort", dispose);
    resolve(success);
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    finishHandshake(false);
    upstream.removeEventListener("message", onMessage);
    upstream.removeEventListener("error", onError);
    upstream.removeEventListener("close", onClose);
    pending.length = 0;
    pendingBytes = 0;
    // close() can wait for a handshake or a close reply that will never arrive.
    upstream.terminate();
  }

  function onOpen() {
    finishHandshake(true);
  }

  function onError() {
    downstream?.close(1011, "Upstream connection failed");
    dispose();
  }

  function onClose(event: CloseEvent) {
    downstream?.close(event.code === 1000 ? 1000 : 1011);
    dispose();
  }

  function onMessage(event: MessageEvent<string | ArrayBuffer>) {
    if (downstream) {
      downstream.send(event.data);
      return;
    }
    // Only bridge-transition frames are buffered, never input for a peer that has not accepted.
    // Bound both frame count and bytes so an upstream cannot grow this queue indefinitely.
    const size =
      typeof event.data === "string"
        ? Buffer.byteLength(event.data)
        : event.data.byteLength;
    if (pending.length >= 64 || pendingBytes + size > 8 * 1024 * 1024) {
      onError();
      return;
    }
    pending.push(event.data);
    pendingBytes += size;
  }

  upstream.addEventListener("open", onOpen);
  upstream.addEventListener("message", onMessage);
  upstream.addEventListener("error", onError);
  upstream.addEventListener("close", onClose);
  signal.addEventListener("abort", dispose, { once: true });
  if (signal.aborted) dispose();

  const data: WebSocketBridge = {
    upstream,
    dispose,
    attach(socket) {
      downstream = socket;
      if (disposed) {
        socket.close(1011, "Upstream connection closed");
        return;
      }
      for (const message of pending) socket.send(message);
      pending.length = 0;
      pendingBytes = 0;
    },
  };
  return { data, opened, failureStatus: () => (timedOut ? 504 : 502) };
}

if (import.meta.main) {
  /*
   * Both loopbacks, 127.0.0.1 and ::1, as two listeners, unless OPENBOT_HOST names others
   * (shared/listen-host.ts). This was `::`, which its comment called both loopbacks and which is
   * every interface: an installed OpenDuet, which is one administrator with no sign-in, proxied its
   * `/api` to anybody on the same network.
   */
  const hosts = listenHosts(process.env[LISTEN_HOST_VARIABLE], "loopback");
  if (!hosts.ok) throw new Error(hosts.reason);
  const options: Parameters<typeof Bun.serve<WebSocketBridge>>[0] = {
    port: PORT,
    // `ws: true` on the old proxy was required for the live screen, so the upgrade is forwarded
    // rather than answered with the app's HTML, which failed with an opaque socket error.
    websocket: {
      open(ws) {
        ws.data.attach(ws);
      },
      message(ws, message) {
        const { upstream } = ws.data;
        if (upstream.readyState === BunWebSocket.OPEN) {
          upstream.send(message);
        } else {
          ws.close(1011, "Upstream connection closed");
          ws.data.dispose();
        }
      },
      close(ws) {
        ws.data.dispose();
      },
    },
    async fetch(request, server) {
      const url = new URL(request.url);
      if (url.pathname === "/api/audio/transcriptions") {
        server.timeout(request, DICTATION_HTTP_IDLE_SECONDS);
      }
      if (url.pathname === "/api/voice/calls") server.timeout(request, 30);
      if (url.pathname === "/api/voice/sessions") server.timeout(request, 30);

      if (isApiCall(url.pathname)) {
        const target = SERVER + url.pathname + url.search;
        if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
          const upstream = new BunWebSocket(target.replace(/^http/, "ws"), {
            headers: upstreamWebSocketHeaders(request.headers),
          });
          const bridge = prepareWebSocketBridge(upstream, request.signal);
          if (
            !(await bridge.opened) ||
            upstream.readyState !== BunWebSocket.OPEN
          ) {
            bridge.data.dispose();
            return new Response("Could not connect to the upstream WebSocket", {
              status: bridge.failureStatus(),
            });
          }
          if (server.upgrade(request, { data: bridge.data })) return undefined;
          bridge.data.dispose();
          return new Response("expected a websocket upgrade", { status: 400 });
        }
        // The body is streamed rather than buffered, and redirects are left to the caller so a
        // 302 from the server is not silently followed to a different origin.
        return fetch(target, {
          method: request.method,
          headers: request.headers,
          body: request.body,
          redirect: "manual",
          ...(url.pathname === "/api/audio/transcriptions" ||
          url.pathname === "/api/voice/calls"
            ? { signal: request.signal }
            : {}),
          // @ts-expect-error duplex is required by fetch for a streamed body and is not yet typed.
          duplex: "half",
        });
      }

      const wanted = fileFor(url.pathname);
      if (!wanted) return new Response("not found", { status: 404 });

      const found = file(wanted);
      if (await found.exists()) return staticResponse(request, wanted);
      if (isClientRoute(url.pathname)) {
        return staticResponse(request, join(DIST, "index.html"));
      }
      return new Response("not found", { status: 404 });
    },
  };

  const listening: string[] = [];
  for (const { host, required } of hosts.hosts) {
    try {
      Bun.serve<WebSocketBridge>({
        ...options,
        ...(host === undefined ? {} : { hostname: host }),
      });
      listening.push(listenAddress(host, PORT));
    } catch (error) {
      // Only ::1 may be missing, on a machine with IPv6 switched off.
      if (required) throw error;
    }
  }
  console.log(`OpenBot app on ${listening.join(" and ")}`);
}
