import { expect, test } from "bun:test";
import { parseBrowserViewport } from "../../shared/browser-viewport";
import {
  actsOnTheComputer,
  isOpenPath,
  mutatesBrowser,
} from "../src/authorisation";
import { createBrowserViewport } from "../src/viewport";

const desktop = { width: 1280, height: 800 };
const compact = { width: 390, height: 844 };
function page() {
  let size = { ...desktop };
  const writes: unknown[] = [];
  return {
    writes,
    viewportSize: () => ({ ...size }),
    url: () => "https://test.invalid/qa",
    async setViewportSize(next: typeof size) {
      writes.push(next);
      size = { ...next };
    },
  };
}

test("viewport validates both integer dimensions and keeps the authenticated acting boundary", () => {
  expect(parseBrowserViewport({ width: 320, height: 2560 })).toEqual({
    width: 320,
    height: 2560,
  });
  for (const value of [
    null,
    [],
    {},
    { ...compact, width: "390" },
    { ...compact, width: 319 },
    { ...compact, height: 2561 },
    { ...compact, height: 400.5 },
    { ...compact, height: NaN },
    { ...compact, width: Infinity },
    { ...compact, isMobile: true },
  ])
    expect(() => parseBrowserViewport(value)).toThrow();
  expect(isOpenPath("/viewport")).toBe(false);
  expect(actsOnTheComputer("/viewport")).toBe(true);
  expect(mutatesBrowser("/viewport")).toBe(true);
});

test("resize is per profile, restorable, and new/retargeted tabs inherit only when admitted", async () => {
  const one = createBrowserViewport(desktop),
    two = createBrowserViewport(desktop);
  const first = page(),
    second = page(),
    popup = page();
  let generation = 7;
  const changed = await one.resize(first, compact, () => generation++);
  expect(changed).toEqual({
    previous: desktop,
    viewport: compact,
    url: first.url(),
    snapshotRequired: true,
    emulation: "viewport-only",
  });
  expect(generation).toBe(8);
  await two.ensure(second);
  expect(second.viewportSize()).toEqual(desktop);
  await one.ensure(popup, () => null); // Human owns the wheel: reading must not resize.
  expect(popup.writes).toEqual([]);
  let released = false;
  await one.ensure(popup, () => () => {
    released = true;
  });
  expect(released).toBe(true);
  expect(popup.viewportSize()).toEqual(compact);
  await one.resize(popup, changed.previous, () => generation++);
  await one.ensure(first);
  expect(first.viewportSize()).toEqual(desktop);
});

test("cancel before mutation is inert; cancel after mutation never reports success", async () => {
  const profile = createBrowserViewport(desktop),
    target = page();
  const early = AbortSignal.abort();
  await expect(
    profile.resize(
      target,
      compact,
      () => {
        throw new Error("must not invalidate");
      },
      early,
    ),
  ).rejects.toThrow();
  expect(target.writes).toEqual([]);
  const controller = new AbortController();
  const original = target.setViewportSize;
  target.setViewportSize = async (size) => {
    await original(size);
    controller.abort();
  };
  let invalidated = false;
  await expect(
    profile.resize(
      target,
      compact,
      () => {
        invalidated = true;
      },
      controller.signal,
    ),
  ).rejects.toThrow();
  expect(invalidated).toBe(true);
  expect(target.viewportSize()).toEqual(compact);
});

test("failed/mismatched resize retires refs but does not adopt a fictitious profile size", async () => {
  const profile = createBrowserViewport(desktop),
    target = page(),
    next = page();
  target.setViewportSize = async () => {};
  let invalidated = false;
  await expect(
    profile.resize(target, compact, () => {
      invalidated = true;
    }),
  ).rejects.toThrow("did not apply");
  expect(invalidated).toBe(true);
  await profile.ensure(next);
  expect(next.writes).toEqual([]);
  const failing = page();
  failing.setViewportSize = async () => {
    throw new Error("closed");
  };
  let released = false;
  await profile.resize(page(), compact, () => {});
  await expect(
    profile.ensure(failing, () => () => {
      released = true;
    }),
  ).rejects.toThrow("closed");
  expect(released).toBe(true);
});
