/** A chat can project these fields from a receipt without displaying prompts or host paths. */
export type MediaKind = "image" | "video";
export type MediaAsset = {
  id?: string;
  url?: string;
  statusUrl?: string;
  failed?: boolean;
  progress?: number;
};
export type CreativeMedia = {
  kind: MediaKind;
  assets: MediaAsset[];
  phase?: "processing" | "verifying" | "waiting" | "ready" | "failed" | "cancelled";
};
export type MediaCall = {
  id: string;
  name: string;
  args?: unknown;
  result?: string;
};
const uuid = "[a-f\\d]{8}(?:-[a-f\\d]{4}){3}-[a-f\\d]{12}";
const idPattern = new RegExp("^" + uuid + "$", "i");
const exportPattern = new RegExp(
  "^/api/blender/exports/" + uuid + "/" + uuid + "$",
  "i",
);
const previewPattern = new RegExp("^preview-\\d+-" + uuid + "\\.png$", "i");
const op = (name: string) => name.split(/__|\//).at(-1);
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function unpack(value: unknown): unknown {
  for (let i = 0; i < 3 && typeof value === "string"; i++) {
    const match =
      /<untrusted_data source="[^"]+">\r?\n([\s\S]*?)\r?\n<\/untrusted_data>/.exec(
        value,
      );
    if (match) value = match[1]!;
    try {
      value = JSON.parse(value as string);
    } catch {
      break;
    }
  }
  return value;
}
export function isMediaQuote(args: unknown, result?: string) {
  const a = record(unpack(args));
  return (
    a.get_cost === true ||
    record(unpack(a.params)).get_cost === true ||
    /^Cost preflight\b/i.test(String(unpack(result) ?? ""))
  );
}
export function mediaKind(name: string): MediaKind | undefined {
  switch (op(name)) {
    case "generate_image":
    case "generate_image_batch":
    case "upscale_image":
    case "outpaint_image":
    case "remove_background":
    case "render_preview":
      return "image";
    case "generate_video":
    case "generate_video_batch":
    case "reframe":
    case "motion_control":
    case "upscale_video":
    case "render_animation":
      return "video";
  }
}
export function isMediaStatus(name: string) {
  return [
    "job_status",
    "jobs_wait",
    "show_generation_by_ids",
    "job_display",
  ].includes(op(name) ?? "");
}
function httpsAsset(value: unknown) {
  if (
    typeof value !== "string" ||
    value.length > 8192 ||
    !value.startsWith("https://")
  )
    return;
  try {
    const u = new URL(value);
    if (!u.username && !u.password) return u.href;
  } catch {}
}
function normalizeId(value: unknown) {
  return typeof value === "string" && idPattern.test(value)
    ? value.toLowerCase()
    : undefined;
}
function stateAsset(obj: Record<string, unknown>): MediaAsset {
  const id = normalizeId(obj.job_id ?? obj.jobId ?? obj.id);
  const status = String(obj.status ?? obj.state ?? "").toLowerCase();
  if (/^(?:failed|error|cancelled|canceled|rejected)$/.test(status))
    return { id, failed: true };
  const percent = obj.progress;
  const progress =
    typeof percent === "number" && percent >= 0 && percent < 100
      ? percent
      : undefined;
  const output = record(obj.output ?? obj.result);
  const url =
    !status || /^(?:completed|succeeded|success|ready|verified)$/.test(status)
      ? httpsAsset(
          obj.result_url ??
            obj.output_url ??
            obj.image_url ??
            obj.video_url ??
            output.url ??
            obj.url,
        )
      : undefined;
  return {
    id,
    ...(url ? { url } : {}),
    ...(progress !== undefined ? { progress } : {}),
  };
}
export function receiptAssets(result?: string): MediaAsset[] {
  const data = unpack(result);
  if (typeof data === "object" && data) {
    const obj = record(data);
    const entries = Array.isArray(data)
      ? data
      : (obj.jobs ?? obj.results ?? [obj]);
    return (Array.isArray(entries) ? entries : [])
      .slice(0, 16)
      .map((x) => stateAsset(record(x)))
      .filter((x) => x.id || x.url || x.failed);
  }
  if (typeof data !== "string") return [];
  const lines = data.trim().split(/\r?\n/);
  if (/^Submitted [1-4] jobs?\./.test(lines[0] ?? "")) {
    return lines
      .slice(1)
      .flatMap((line) => {
        const id = normalizeId(/^-\s+([\da-f-]+) {2}"/i.exec(line)?.[1]);
        return id ? [{ id }] : [];
      })
      .slice(0, 4);
  }
  const single = /^Job ([a-f0-9-]+)\s+[—–-]\s+(\w+)/i.exec(lines[0] ?? "");
  if (single)
    return [
      stateAsset({
        job_id: single[1],
        status: single[2],
        result_url: lines[1]?.trim().replace(/^uri:\s*/i, ""),
      }),
    ].filter((x) => x.id);
  // Native bulk status uses a table with named columns, including result_url.
  const header = /^jobs\[\d+\]\{([^}]+)\}:/.exec(lines[0] ?? "");
  if (!header) return [];
  const keys = header[1]!.split(",");
  const assets: MediaAsset[] = [];
  for (const line of lines.slice(1)) {
    if (!/^\s*\d+,/.test(line)) break;
    const cells = Array.from(
      line.trim().matchAll(/(?:^|,)(?:"((?:[^"]|"")*)"|([^,]*))/g),
      (m) => (m[1] ?? m[2] ?? "").replaceAll('""', '"'),
    );
    const asset = stateAsset(
      Object.fromEntries(keys.map((key, i) => [key, cells[i]])),
    );
    if (asset.id) assets.push(asset);
  }
  return assets;
}
export function mediaForCalls(calls: readonly MediaCall[]) {
  const updates = new Map<string, MediaAsset>();
  for (const call of calls)
    if (isMediaStatus(call.name)) {
      for (const asset of receiptAssets(call.result))
        if (asset.id)
          updates.set(asset.id, { ...updates.get(asset.id), ...asset });
    }
  const cards = new Map<string, CreativeMedia>();
  for (const call of calls) {
    const kind = mediaKind(call.name);
    if (!kind || isMediaQuote(call.args, call.result)) continue;
    let assets: MediaAsset[] = [];
    if (op(call.name) === "render_animation") {
      const url = record(unpack(call.result)).statusUrl;
      if (typeof url === "string" && exportPattern.test(url))
        assets = [{ statusUrl: url }];
    } else if (op(call.name) === "render_preview") {
      const { sceneId, imagePath } = record(unpack(call.result));
      const filename =
        typeof imagePath === "string"
          ? imagePath.split(/[\\/]/).at(-1)
          : undefined;
      if (normalizeId(sceneId) && filename && previewPattern.test(filename))
        assets = [{ url: "/api/blender/previews/" + sceneId + "/" + filename }];
    } else {
      assets = receiptAssets(call.result).map((a) =>
        a.id && updates.has(a.id) ? { ...a, ...updates.get(a.id) } : a,
      );
    }
    cards.set(call.id, { kind, assets });
  }
  return cards;
}
