import { createHash } from "node:crypto";
import { z } from "zod";
import { decodeParams, portraitModel } from "./portrait-plan";

const fastModel = z.enum(["nano_banana_2", "nano_banana_2_lite", "seedream_5_0_flash", "z_image"]);
const zImageRatios = new Set(["1:1", "3:4", "4:3", "9:16", "16:9"]);
const higherDetail =
  /\b(?:(?:mas|mucho|muchisimo|maximo|mayor|alto nivel de|lujo de) detalles?|(?:alta|maxima|mayor) calidad|(?:mas|muy|altamente) detallad[oa]s?|prioriza (?:el detalle|la calidad)|razonamiento alto|(?:more|maximum|high) detail|high quality|highly detailed|high reasoning)\b/;
const declinesDetail =
  /\b(?:sin (?:mas|mucho) detalles?|no\s+(?:(?:necesito|quiero|requiere)\s+|hace falta\s+)?mas detalles?|no priorices (?:el detalle|la calidad)|(?:without|no) more detail)\b/g;

const order = z.strictObject({
  model: z.enum([portraitModel, ...fastModel.options]),
  prompt: z.string().min(1).max(7000),
  count: z.literal(1),
  output_format: z.literal("png").optional(),
  aspect_ratio: z
    .enum(["1:1", "9:16", "16:9", "3:2", "2:3", "3:4", "4:3"])
    .optional(),
  resolution: z.enum(["1k", "2k", "4k"]).optional(),
  size: z.enum(["2160x3840", "3840x2160"]).optional(),
  thinking: z.enum(["MINIMAL", "HIGH"]).optional(),
  quality: z.literal("high").optional(),
}).refine((params) => {
  if (params.model === portraitModel)
    return params.output_format === "png" && params.thinking === undefined;
  if (params.size || params.output_format || params.quality) return false;
  if (params.model === "z_image")
    return !params.resolution && !params.thinking && (!params.aspect_ratio || zImageRatios.has(params.aspect_ratio));
  return params.resolution === "1k" &&
    (params.model === "nano_banana_2_lite" ? params.thinking !== undefined : params.thinking === undefined);
});
export type CreativeImageOrder = z.infer<typeof order>;
export function creativeImageOrder(
  direction: string,
  avatarReference: boolean,
  configuredFastModel = process.env.OPENDUET_IMAGE_FAST_MODEL,
): CreativeImageOrder {
  const text = direction.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const explicit = text.match(/\b(1:1|9:16|16:9|3:2|2:3|3:4|4:3)\b/)?.[1];
  const aspect = avatarReference
    ? "9:16"
    : (explicit ??
      (/\b(vertical|retrato vertical|portrait orientation)\b/.test(text)
        ? "9:16"
        : /\b(horizontal|panoramica|landscape orientation)\b/.test(text)
          ? "16:9"
          : /\b(cuadrad[ao]|square)\b/.test(text)
            ? "1:1"
            : undefined));
  const resolution = avatarReference
    ? "4k"
    : text.match(/\b([124])\s*k\b/)?.[1]?.concat("k");
  const fast = fastModel.safeParse(configuredFastModel);
  const exactSize = /\b(\d{2,5})\s*[x×]\s*(\d{2,5})\b/.exec(text);
  const detailed = !avatarReference && higherDetail.test(text.replace(declinesDetail, ""));
  if (!avatarReference && (!resolution || resolution === "1k") && !exactSize && fast.success &&
      (!detailed || fast.data === "nano_banana_2_lite") &&
      (fast.data !== "z_image" || !aspect || zImageRatios.has(aspect))) {
    // The chat encoder converts native image output to a verified PNG. These models
    // do not advertise the portrait model's output_format or exact size properties.
    return order.parse({
      model: fast.data, prompt: direction, count: 1, aspect_ratio: aspect,
      resolution: fast.data === "z_image" ? undefined : "1k",
      ...(fast.data === "nano_banana_2_lite" ? { thinking: detailed ? "HIGH" : "MINIMAL" } : {}),
    });
  }
  const size =
    resolution === "4k" && aspect === "9:16"
      ? "2160x3840"
      : resolution === "4k" && aspect === "16:9"
        ? "3840x2160"
        : undefined;
  const prompt = avatarReference
    ? "Create only the still reference portrait for the described character. Full-body 3D character illustration in a neutral frontal standing pose, arms resting at sides, both hands and feet visible, centered against an uncluttered background, with space around the figure. Depict the specified identity, clothes, colors and style. The motion descriptions concern the later animation. " +
      direction
    : direction;
  return order.parse({
    model: portraitModel,
    prompt,
    count: 1,
    output_format: "png",
    aspect_ratio: aspect,
    resolution,
    size,
    ...(detailed ? { quality: "high" } : {}),
  });
}
export function quotedCreativeImage(
  raw: unknown,
): CreativeImageOrder | undefined {
  const value = decodeParams(raw);
  if (
    !value ||
    typeof value !== "object" ||
    !("get_cost" in value) ||
    value.get_cost !== true
  )
    return;
  const { get_cost, ...params } = value;
  const parsed = order.safeParse(params);
  return parsed.success ? parsed.data : undefined;
}
export function creativeImageDigest(raw: unknown) {
  return createHash("sha256")
    .update(JSON.stringify(order.parse(decodeParams(raw))))
    .digest("hex");
}
export function matchesCreativeImageCharge(
  raw: unknown,
  charge: { ref: string; digest: string },
) {
  const value = decodeParams(raw);
  if (
    !value ||
    typeof value !== "object" ||
    !("ref" in value) ||
    value.ref !== charge.ref
  )
    return false;
  const { ref, ...params } = value;
  const parsed = order.safeParse(params);
  return parsed.success && creativeImageDigest(parsed.data) === charge.digest;
}
