import { expect, test } from "bun:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { acceptsGzip, staticResponse } from "../serve";

test("gzip negotiation respects exclusions and absent headers", () => {
  expect(acceptsGzip(null)).toBe(false);
  expect(acceptsGzip("br, gzip;q=0.8")).toBe(true);
  expect(acceptsGzip("gzip;q=0, *;q=1")).toBe(false);
  expect(acceptsGzip("gzip;q=invalid")).toBe(false);
  expect(acceptsGzip("*")).toBe(true);
});

test("static assets compress losslessly, revalidate and keep HTML refreshable", async () => {
  const directory = await mkdtemp(join(tmpdir(), "openduet-static-"));
  try {
    await mkdir(join(directory, "assets"));
    const asset = join(directory, "assets", "entry-abcdefgh.js");
    const html = join(directory, "index.html");
    const source = "export const saludo = 'Hola';".repeat(100);
    await writeFile(asset, source);
    await writeFile(`${asset}.gz`, gzipSync(source));
    await writeFile(html, "<!doctype html><title>OpenDuet</title>");
    const request = (headers = {}, method = "GET") =>
      new Request("http://localhost/assets/entry-abcdefgh.js", {
        headers,
        method,
      });
    const compressed = await staticResponse(
      request({ "accept-encoding": "gzip" }),
      asset,
    );
    expect(compressed.headers.get("content-encoding")).toBe("gzip");
    expect(compressed.headers.get("content-type")).toContain("javascript");
    expect(compressed.headers.get("vary")).toBe("Accept-Encoding");
    expect(compressed.headers.get("cache-control")).toContain("immutable");
    expect(gunzipSync(await compressed.arrayBuffer()).toString()).toBe(source);
    const plain = await staticResponse(
      request({ "accept-encoding": "gzip;q=0" }),
      asset,
    );
    expect(plain.headers.get("content-encoding")).toBeNull();
    expect(await plain.text()).toBe(source);
    const cached = await staticResponse(
      request({
        "accept-encoding": "gzip",
        "if-none-match": compressed.headers.get("etag")!,
      }),
      asset,
    );
    expect(cached.status).toBe(304);
    expect(await cached.text()).toBe("");
    const head = await staticResponse(
      request({ "accept-encoding": "gzip" }, "HEAD"),
      asset,
    );
    expect(await head.text()).toBe("");
    expect(head.headers.get("content-length")).toBe(
      compressed.headers.get("content-length"),
    );
    const entry = await staticResponse(request(), html);
    expect(entry.headers.get("cache-control")).toBe("no-cache");
    expect(entry.headers.get("content-type")).toContain("text/html");
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
