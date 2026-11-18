import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import type { BrowserViewportResult } from "../../shared/browser-viewport";
import type { ComputerControlState } from "../../shared/computer-control";
import type {
  ReadResult,
  ScreenshotResult,
  SnapshotResult,
} from "../../server/src/computer/schema";

// Opt-in real Chromium + native HTTP boundary, with isolated synthetic profiles and local fixture.
test.skipIf(process.env.OPENBOT_COMPUTER_BROWSER !== "1")(
  "viewport HTTP: responsive rendering, isolation, restore, stale refs and human handoff",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "openbot-viewport-"));
    if (!resolve(root).startsWith(resolve(tmpdir()) + sep))
      throw new Error("Unsafe fixture cleanup path.");
    const site = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () =>
        new Response(
          `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Viewport QA</title><style>#compact{display:none}@media(max-width:600px){#compact{display:block}#desktop{display:none}}</style><p id="desktop">Desktop layout</p><p id="compact">Compact layout</p><p id="state"></p><button onclick="localStorage.setItem('clicks',String(1+Number(localStorage.getItem('clicks')||0)));show()">Count</button><button onclick="window.open('/popup','_blank')">Popup</button><button style="position:fixed;bottom:0;right:0;width:40px;height:30px" onclick="document.getElementById('state').textContent+=' edge-hit'">Edge</button><script>document.cookie='qa=kept;path=/';function show(){document.getElementById('state').textContent=innerWidth+'x'+innerHeight+' cookie='+document.cookie+' clicks='+localStorage.getItem('clicks')}addEventListener('resize',show);show()</script>`,
          { headers: { "content-type": "text/html" } },
        ),
    });
    const origin = `http://127.0.0.1:${site.port}`;
    const probe = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => new Response(),
    });
    const port = probe.port;
    await probe.stop(true);
    const base = `http://127.0.0.1:${port}`;
    const child = Bun.spawn(
      [process.execPath, "--no-env-file", "src/index.ts"],
      {
        cwd: join(import.meta.dir, ".."),
        env: {
          ...process.env,
          COMPUTER_TOKEN: "viewport-test-token",
          COMPUTER_BROWSER_BACKEND: "managed",
          COMPUTER_BROWSER_MODE: "headless",
          PORT: String(port),
          PROFILES_DIR: join(root, "profiles"),
          WORKSPACE_DIR: join(root, "workspace"),
        },
        stdout: "ignore",
        stderr: "pipe",
      },
    );
    const errors = new Response(child.stderr).text();
    const call = (
      bot: string,
      path: string,
      body?: unknown,
      token = "viewport-test-token",
    ) =>
      fetch(base + path, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          "x-openbot-computer-token": token,
          "x-openbot-bot-id": bot,
          "content-type": "application/json",
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      });
    async function json<T = ReadResult>(
      bot: string,
      path: string,
      body?: unknown,
    ): Promise<T> {
      const response = await call(bot, path, body);
      const result = await response.json();
      expect({ status: response.status, error: result.error }).toEqual({
        status: 200,
        error: undefined,
      });
      return result as T;
    }
    async function until(check: () => Promise<boolean>, timeout = 5000) {
      const end = Date.now() + timeout;
      while (!(await check())) {
        if (Date.now() > end)
          throw new Error(
            "Viewport fixture did not reach the expected observable state.",
          );
        await Bun.sleep(20);
      }
    }
    try {
      await until(async () => {
        if (child.exitCode !== null)
          throw new Error(`Fixture exited: ${await errors}`);
        return fetch(`${base}/health`)
          .then((r) => r.ok)
          .catch(() => false);
      }, 10000);
      expect(
        (await call("a", "/viewport", { width: 390, height: 844 }, "wrong"))
          .status,
      ).toBe(401);
      expect(
        (await call("a", "/viewport", { width: 319, height: 844 })).status,
      ).toBe(400);
      // Only this isolated fixture's origin, through the normal authenticated policy endpoint.
      for (const bot of ["a", "b"]) {
        const policy = await fetch(`${base}/egress-policy`, {
          method: "PUT",
          headers: {
            "x-openbot-computer-token": "viewport-test-token",
            "x-openbot-bot-id": bot,
            "content-type": "application/json",
          },
          body: JSON.stringify({
            policy: {
              mode: "allowlist_only",
              rules: [
                {
                  type: "cidr",
                  value: "127.0.0.1/32",
                  ports: String(site.port),
                },
              ],
            },
          }),
        });
        expect(policy.status).toBe(200);
      }
      const navigated = await json("a", "/navigate", { url: origin });
      expect(navigated.text).toContain("Desktop layout");
      await json("b", "/navigate", { url: origin });
      const before = await json<SnapshotResult>("a", "/snapshot", {});
      const button = before.elements.find((entry) => entry.name === "Count");
      expect({
        names: before.elements.map((entry) => entry.name),
        found: !!button,
      }).toMatchObject({ found: true });
      if (!button) throw new Error("The fixture Count button is missing.");
      await json("a", "/click", {
        ref: button.ref,
        snapshotId: before.snapshotId,
      });
      const changed = await json<BrowserViewportResult>("a", "/viewport", {
        width: 390,
        height: 844,
      });
      expect(changed).toMatchObject({
        previous: { width: 1280, height: 800 },
        viewport: { width: 390, height: 844 },
        emulation: "viewport-only",
        snapshotRequired: true,
      });
      expect(
        (
          await call("a", "/click", {
            ref: button.ref,
            snapshotId: before.snapshotId,
          })
        ).status,
      ).toBe(409);
      await until(async () =>
        (await json("a", "/read")).text.includes("390x844"),
      );
      const read = await json("a", "/read");
      expect(read.url).toBe(`${origin}/`);
      expect(read.text).toContain("Compact layout");
      expect(read.text).toContain("cookie=qa=kept clicks=1");
      const image = await json<ScreenshotResult>("a", "/screenshot");
      expect([image.width, image.height]).toEqual([390, 844]);
      const png = Buffer.from(image.base64, "base64");
      expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([390, 844]);
      expect((await json("b", "/read")).text).toContain("1280x800");
      expect((await json("b", "/read")).text).toContain("clicks=null");
      const fresh = await json<SnapshotResult>("a", "/snapshot", {});
      const popup = fresh.elements.find((entry) => entry.name === "Popup");
      if (!popup) throw new Error("The fixture Popup button is missing.");
      await json("a", "/click", {
        ref: popup.ref,
        snapshotId: fresh.snapshotId,
      });
      await until(async () =>
        (await json("a", "/read")).url.endsWith("/popup"),
      );
      await until(async () =>
        (await json("a", "/read")).text.includes("390x844"),
      );
      const requested = await json<ComputerControlState>(
        "a",
        "/control/request",
        {
          reason: "Viewport test handoff",
          toolCallId: "viewport-handoff",
        },
      );
      if (!requested.request)
        throw new Error("The fixture handoff request is missing.");
      const requestId = requested.request.id;
      await json("a", "/control/take", { requestId });
      const refused = await call("a", "/viewport", changed.previous);
      expect(refused.status).toBe(409);
      expect(await refused.json()).toMatchObject({ humanHasControl: true });
      expect((await json<ScreenshotResult>("a", "/screenshot")).width).toBe(
        390,
      );
      await json("a", "/human/click", { x: 370, y: 829 });
      expect((await json("a", "/read")).text).toContain("edge-hit");
      await json("a", "/control/release", { requestId });
      const freshness = await call("a", "/viewport", changed.previous);
      expect(freshness.status).toBe(409);
      expect(await freshness.json()).toMatchObject({ snapshotRequired: true });
      await json("a", "/snapshot", {});
      await json("a", "/viewport", changed.previous);
      await until(async () =>
        (await json("a", "/read")).text.includes("1280x800"),
      );
      expect((await json("a", "/read")).text).toContain(
        "cookie=qa=kept clicks=1",
      );
      await json("a", "/viewport", { width: 1920, height: 1080 });
      await json("a", "/snapshot", {});
      const wideHandoff = await json<ComputerControlState>(
        "a",
        "/control/request",
        { reason: "Wide viewport test handoff", toolCallId: "wide-handoff" },
      );
      if (!wideHandoff.request)
        throw new Error("Wide handoff request missing.");
      await json("a", "/control/take", { requestId: wideHandoff.request.id });
      await json("a", "/human/click", { x: 1900, y: 1065 });
      expect((await json("a", "/read")).text).toContain("edge-hit");
      await json("a", "/control/release", {
        requestId: wideHandoff.request.id,
      });
      await json("a", "/snapshot", {});
      await json("a", "/viewport", changed.previous);
    } finally {
      for (const bot of ["a", "b"])
        await call(bot, "/computers/stop", {}).catch(() => undefined);
      child.kill();
      await child.exited;
      await site.stop(true);
      // Only the isolated directory minted above, never the active computer's profile volume.
      await rm(root, {
        recursive: true,
        force: true,
        maxRetries: 3,
        retryDelay: 100,
      });
    }
  },
  120000,
);
