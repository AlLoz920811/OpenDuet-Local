---
name: scroll-film-runtime
description: Integrate cinematic media with a responsive scroll timeline and autoplay, preserving forward/reverse continuity, buffering behavior and completion. Use for a filmed website runtime or its playback defects; not for generating its media or replacing the site's visual design without a requirement.
---

# Scroll film runtime

Implement the requested journey against the actual storyboard and delivery manifest, preserving approved visual content and existing application conventions.

## Contracts and boundaries

Read the runtime and tests before editing. Use stable chapter/reference/clip IDs and finite logical intervals; FPS and video seconds belong to media metadata. Browser, terminal and file access must be available through granted tools. A skill does not install Playwright, expose a local filesystem or authorize deployment.

## Playback design

1. Maintain a single logical position and explicit active chapter. Map progress into clip time or a fixed reference. Define the final position and visible final frame. Check neighboring endpoints and retain the selected product when crossing applicable chapters.
2. Use a display-synchronized animation loop. Maintain the last successfully painted frame while a new clip decodes; never clear to an empty canvas solely because a pending image/video is not ready. Keep camera crops tied to the painted frame, not a future requested frame.
3. Avoid repeated seeks while a decoder is already seeking. Use continuous playback where it matches progression, bounded exact seeks for jumps, and a validated reverse derivative when available. Cancel or supersede stale decoder callbacks after direction/chapter changes.
4. Preload nearby assets and release distant resources within a measured memory budget. Preserve intrinsic dimensions/aspect ratio. Verify server range requests, content types and relevant CORS headers when media is remote.
5. Separate wheel, trackpad and touch handling. Do not stack smooth-scroll inertia on top of native touch inertia. Keep form/card scrolling, taps and pinch zoom available. Use reduced-motion behavior and accessible labels/focus for controls.
6. Autoplay uses an independent monotonic clock, pauses advancement during media waits and does not accumulate a later jump. Cross chapter boundaries despite scroll pixel rounding. Ordinary pointer movement and delayed programmatic scroll events are not manual interruption; deliberate navigation/scroll input follows the agreed pause behavior.

## Verification and handoff

Use the available browser automation to test start-to-finish playback, reverse traversal, fast direction changes, pause/resume/replay, resize, selected variants and the final still. Capture page errors and media wait/frame-gap observations. Run resource-intensive performance profiles sequentially when they share a host. A mobile emulator does not prove Safari on a physical iPhone passed; label the environment and omissions.

Save a JSON evidence artifact with `build`, `environment`, `viewport`, `scenarios`, `pageErrors`, `mediaObservations`, `artifacts` and `limitations`; populate measurements from real runs. Preserve tests for demonstrated boundary, stale-frame or interruption failures without testing incidental implementation details.

Return `{"text":"implemented behavior and remaining limitations","evidence":["checks run and their actual results"],"artifacts":["absolute evidence path","changed source paths"]}`. Do not mark browser behavior verified based solely on compilation or mocks, and do not publish unless deployment is included in the task authorization.
