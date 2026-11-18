import {
  type BrowserViewport,
  type BrowserViewportResult,
  parseBrowserViewport,
} from "../../shared/browser-viewport";

type ViewportPage = {
  viewportSize(): BrowserViewport | null;
  setViewportSize(size: BrowserViewport): Promise<void>;
  url(): string;
};

/** One controller per live profile. New/retargeted pages inherit it before use. */
export function createBrowserViewport(initial: BrowserViewport) {
  let desired = parseBrowserViewport(initial);
  let pending: Promise<unknown> = Promise.resolve();
  function serial<T>(action: () => Promise<T>): Promise<T> {
    const next = pending.then(action, action);
    pending = next.catch(() => undefined);
    return next;
  }
  const same = (a: BrowserViewport | null, b: BrowserViewport) =>
    a?.width === b.width && a.height === b.height;
  return {
    ensure(
      page: ViewportPage,
      admit?: () => (() => void) | null,
    ): Promise<void> {
      return serial(async () => {
        if (!same(page.viewportSize(), desired)) {
          const release = admit?.();
          if (admit && !release) return;
          try {
            await page.setViewportSize({ ...desired });
            if (!same(page.viewportSize(), desired))
              throw new Error(
                "The browser did not apply the profile viewport.",
              );
          } finally {
            release?.();
          }
        }
      });
    },
    resize(
      page: ViewportPage,
      input: BrowserViewport,
      invalidate: () => void,
      signal?: AbortSignal,
    ): Promise<BrowserViewportResult> {
      const size = parseBrowserViewport(input);
      return serial(async () => {
        signal?.throwIfAborted();
        const previous = page.viewportSize();
        if (!previous)
          throw new Error("The browser has no restorable viewport.");
        // Retire refs even if Chromium fails or the caller aborts after a partial resize.
        invalidate();
        await page.setViewportSize({ ...size });
        const actual = page.viewportSize();
        if (!same(actual, size))
          throw new Error("The browser did not apply the requested viewport.");
        desired = { ...size };
        signal?.throwIfAborted();
        return {
          previous: { ...previous },
          viewport: { ...size },
          url: page.url(),
          snapshotRequired: true,
          emulation: "viewport-only",
        };
      });
    },
  };
}
