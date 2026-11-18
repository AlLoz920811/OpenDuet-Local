import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import tailwindcss from "@tailwindcss/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { LISTEN_HOST_VARIABLE, listenHosts } from "@openbot/shared/listen-host";
import { listenPort } from "@openbot/shared/listen-port";

/*
 * Announce the server's port to the two runtimes that serve the app through Vite, and to no other.
 *
 * The dev server and the desktop's `vite preview` serve the app on APP_PORT and proxy `/api` to the
 * server, but under bun that proxy cannot carry a WebSocket (oven-sh/bun#24127), so the app's
 * sockets address the server directly on this port. `socketUrl` reads it off `window`.
 *
 * It is deliberately kept OUT of the built HTML. In production the server serves that same HTML on
 * its own origin and answers the upgrade there, so the socket is same-origin; a baked port would
 * point it at a container port an ingress terminating TLS on 443 does not expose, which is how a
 * build-time constant broke the fleet. The dev injection is gated on `ctx.server` so it never runs
 * during `vite build`; `vite preview` serves the static build unchanged and so is handled by its
 * own middleware below.
 */
function announceServerPort(port: number): Plugin {
  const tag = `<script>window.__OPENBOT_WS_PORT__=${JSON.stringify(String(port))};</script>`;
  const inject = (html: string) =>
    html.includes("__OPENBOT_WS_PORT__")
      ? html
      : html.replace("</head>", `    ${tag}\n  </head>`);
  return {
    name: "openbot-announce-server-port",
    transformIndexHtml(html, ctx) {
      return ctx.server ? inject(html) : html;
    },
    configurePreviewServer(server) {
      const indexPath = path.resolve(__dirname, "dist", "index.html");
      server.middlewares.use((request, response, next) => {
        const requestPath = (request.url ?? "/").split("?")[0];
        // Only the SPA entry, and this middleware runs before Vite's own — so everything Vite must
        // still handle has to fall through: a non-GET, an `/api` call the proxy carries to the
        // server (extension-less GETs like `/api/bots` included), and an asset with a file
        // extension. What is left is a navigation, which gets the app shell with the port announced.
        if (
          request.method !== "GET" ||
          requestPath.startsWith("/api") ||
          /\.[^/]+$/.test(requestPath)
        ) {
          return next();
        }
        let html: string;
        try {
          html = readFileSync(indexPath, "utf8");
        } catch {
          return next();
        }
        response.setHeader("content-type", "text/html; charset=utf-8");
        response.end(inject(html));
      });
    },
  };
}

/*
 * The same address and the same proxy whether this is the dev server or the preview of a build.
 *
 * `preview` is a separate config key with its own defaults, so a deployment that serves the built
 * app rather than the dev server gets no `/api` proxy unless it is repeated here. A desktop install
 * serves the build, and without this every call it makes returns the app's own HTML.
 */
const appPort = listenPort(process.env.APP_PORT, 3010);
if (!appPort.ok) {
  throw new Error(appPort.reason.replace(/^PORT /, "APP_PORT "));
}
const apiPort = listenPort(process.env.SERVER_PORT, 3001);
if (!apiPort.ok) {
  throw new Error(apiPort.reason.replace(/^PORT /, "SERVER_PORT "));
}
/*
 * Loopback unless OPENBOT_HOST says otherwise (shared/listen-host.ts), whatever the server's own
 * mode: this proxies `/api` to the server from this machine, so a dev server open to the network
 * hands the server to the network too, and with OPENBOT_SINGLE_USER that is its administrator.
 *
 * One address, because Vite listens on one. 127.0.0.1 for loopback, and a browser told `localhost`
 * tries it after ::1; every interface is `::`, the dual-stack socket this listened on before.
 */
const appHosts = listenHosts(process.env[LISTEN_HOST_VARIABLE], "loopback");
if (!appHosts.ok) throw new Error(appHosts.reason);
const appHost = appHosts.hosts[0]?.host ?? "::";

const serving = {
  // An address, never `localhost`: left to itself Vite binds whichever address this runtime
  // resolves that name to, ::1 under Node and 127.0.0.1 under bun, and whoever is told the URL has
  // no way to know which they were given. See `appHost` above for which one and why.
  // Empty APP_PORT=/SERVER_PORT= is unset (compose / leftover .env), not NaN — same trap as Bot PORT.
  host: appHost,
  port: appPort.port,
  strictPort: true,
  proxy: {
    "/api": {
      target: `http://localhost:${apiPort.port}`,
    },
  },
};

type RouteSplitGroupings = Array<
  Array<
    "component" | "pendingComponent" | "errorComponent" | "notFoundComponent"
  >
>;

const componentRouteSplit: RouteSplitGroupings = [["component"]];

export function selectedRouteSplitBehavior({
  routeId,
}: {
  routeId: string;
}): RouteSplitGroupings | undefined {
  if (routeId === "/" || routeId.startsWith("/__root")) {
    return undefined;
  }
  return componentRouteSplit;
}

export const routeCodeSplittingOptions = {
  defaultBehavior: [],
  splitBehavior: selectedRouteSplitBehavior,
};

function normalizedModuleId(id: string): string {
  return id.replaceAll("\\", "/");
}

function routeComponentSplitPath(id: string): string | undefined {
  const normalized = normalizedModuleId(id);
  const [filePath, query = ""] = normalized.split("?");
  if (new URLSearchParams(query).get("tsr-split") !== "component") {
    return undefined;
  }
  const routesMarker = "/src/routes/";
  const routesIndex = filePath.lastIndexOf(routesMarker);
  if (routesIndex === -1) {
    return undefined;
  }
  return filePath.slice(routesIndex + routesMarker.length);
}

export function selectOpenBotManualChunk(id: string): string | undefined {
  const routePath = routeComponentSplitPath(id);
  if (!routePath) {
    return undefined;
  }
  // A section-wide chunk eagerly downloads every sibling screen. Keep the route
  // boundary selected by the router; Rollup can still share common dependencies.
  return `route-${routePath
    .replace(/\.tsx$/, "")
    .replaceAll("/", "-")
    .replaceAll("$", "param-")}`;
}

export const routeBuildRollupOutputOptions = {
  onlyExplicitManualChunks: true,
  manualChunks: selectOpenBotManualChunk,
};

export default defineConfig({
  plugins: [
    {
      name: "openbot-compressed-assets",
      apply: "build",
      writeBundle(options, bundle) {
        for (const entry of Object.values(bundle)) {
          if (!/\.(?:js|css|svg|json)$/.test(entry.fileName)) continue;
          // Vite rewrites preload imports and CSS after generateBundle. Compress
          // the final file on disk so both representations execute identical code.
          const filename = path.resolve(options.dir ?? "dist", entry.fileName);
          if (!existsSync(filename)) continue;
          const bytes = readFileSync(filename);
          if (bytes.length < 1024) continue;
          const compressed = gzipSync(bytes, { level: 9 });
          if (compressed.length >= bytes.length) continue;
          writeFileSync(`${filename}.gz`, compressed);
        }
      },
    },
    // Opt-in diagnostics stay outside dist; no source paths are published with the app.
    ...(process.env.OPENBOT_ANALYZE_BUNDLE === "1"
      ? [
          {
            name: "openbot-bundle-report",
            writeBundle(_options, bundle) {
              const directory = path.resolve(
                __dirname,
                "../output/ui-audit/load",
              );
              mkdirSync(directory, { recursive: true });
              writeFileSync(
                path.join(directory, "build-modules.json"),
                JSON.stringify(
                  Object.values(bundle)
                    .filter((entry) => entry.type === "chunk")
                    .map((entry) => ({
                      file: entry.fileName,
                      imports: entry.imports,
                      dynamicImports: entry.dynamicImports,
                      modules: Object.entries(entry.modules)
                        .map(([id, info]) => ({
                          id: path.relative(__dirname, id),
                          bytes: info.renderedLength,
                        }))
                        .sort((a, b) => b.bytes - a.bytes),
                    })),
                  null,
                  2,
                ),
              );
            },
          } satisfies Plugin,
        ]
      : []),
    announceServerPort(apiPort.port),
    tanstackRouter({
      autoCodeSplitting: true,
      codeSplittingOptions: routeCodeSplittingOptions,
    }),
    react(),
    tailwindcss(),
  ],
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "./src"),
    },
  },
  server: serving,
  preview: serving,
  build: {
    rollupOptions: {
      output: routeBuildRollupOutputOptions,
    },
  },
});
