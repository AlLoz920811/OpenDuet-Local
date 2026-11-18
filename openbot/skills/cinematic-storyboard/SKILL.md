---
name: cinematic-storyboard
description: Define a cinematic website storyboard with stable frame IDs, chapter intervals, camera movements and continuity contracts. Use for planning or revising a scroll-controlled visual journey before producing its media; not for generating paid media or changing a deployed website.
---

# Cinematic storyboard

Turn the requested experience and available references into an actionable scene manifest. Work within the delegated chapter or project; keep approved IDs stable when revising it.

## Inputs and capabilities

Use the objective, source documents/images, approved assets, target screen classes and acceptance criteria supplied with the task. Read local references through granted file/computer tools; use assigned PDF or document tools only when present. A skill does not install tools or authorize generation. Identify unavailable inputs explicitly and continue independent planning.

## Procedure

1. Inspect the actual references. Record which elements are source-backed and which are proposed. A single photograph is not a surveyed 3D model.
2. Define the purpose of each chapter and its starting/ending reference frame. Distinguish a **reference frame** (approved image), **video frame** (one decoded sample), **FPS** and **logical timeline units**; logical units are neither seconds nor literal wheel gestures.
3. State camera direction, focal subject, fixed geometry, lighting, permitted subject motion and exit conditions. For a configurator, preserve camera/background and name the components that may change.
4. Assign finite contiguous chapter intervals, including holds and an explicit final state. Mark intentional cuts with a reason. Otherwise adjacent chapters must share the same boundary reference. Preserve forward and reverse traversal expectations.
5. Save `storyboard.json` using the shape in [references/storyboard.example.json](references/storyboard.example.json). Mark assets `planned` until a real file has been observed; never present a planned path as a generated deliverable.
6. If terminal access is available, run `python <skill-dir>/scripts/validate_storyboard.py <storyboard.json>`. Add `--root <project-workspace>` to verify files marked ready. This checks structure and continuity references, not the visual correctness of images.
7. Return the manifest and unresolved decisions to the Director. The supervisor/engine evaluates the result; do not self-approve or recursively delegate.

## Result

Use the runtime outcome envelope: `{"text":"what is defined and what remains","evidence":["source or validation observation"],"artifacts":["absolute storyboard path"]}`. Keep evidence tied to inspected references. Report missing files or permissions in `text`; never fabricate a successful tool call.
