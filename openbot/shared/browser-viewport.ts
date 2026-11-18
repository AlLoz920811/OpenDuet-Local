/** CSS viewport sizing only: no touch, user-agent or browser-engine emulation. */
export const MIN_BROWSER_VIEWPORT = 320;
export const MAX_BROWSER_VIEWPORT = 2560;
export type BrowserViewport = { width: number; height: number };
export type BrowserViewportResult = {
  previous: BrowserViewport;
  viewport: BrowserViewport;
  url: string;
  snapshotRequired: true;
  emulation: "viewport-only";
};

export function parseBrowserViewport(value: unknown): BrowserViewport {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("A viewport needs width and height.");
  const body = value as Record<string, unknown>;
  if (Object.keys(body).some((key) => key !== "width" && key !== "height"))
    throw new Error("A viewport accepts only width and height.");
  for (const dimension of [body.width, body.height]) {
    if (
      typeof dimension !== "number" ||
      !Number.isInteger(dimension) ||
      dimension < MIN_BROWSER_VIEWPORT ||
      dimension > MAX_BROWSER_VIEWPORT
    )
      throw new Error(
        "Viewport width and height must be integers between 320 and 2560.",
      );
  }
  return { width: body.width as number, height: body.height as number };
}
