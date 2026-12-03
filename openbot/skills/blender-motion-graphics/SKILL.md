---
name: blender-motion-graphics
description: Build or revise a reproducible Blender scene and camera animation for cinematic web chapters. Use for shared 3D geometry, product variants, procedural graphics and rendering to approved reference frames; not for assuming that a 2D image provides surveyed geometry or replacing an existing scene without inspection.
---

# Blender motion graphics

A forest clearing can be modeled by assigning `surface: forest` to a horizontal plane, centered along the subject's travel on X. For a stationary introduction before a roll, leave the base camera unkeyed. On the animation copy, `introOrbitSeconds` makes a complete tracking orbit and returns to that camera pose. `seconds` counts only the subsequent rolling shot. Read the measured motion and use the returned animated scene ID for export.

Produce editable 3D sources and rendered chapter assets from the delegated storyboard. Keep one shared world for continuous takes so geometry does not drift between chapters.

## Capability and source check

Inspect granted tools first. Use Blender MCP only if it is exposed and responds; otherwise an authorized terminal may run an observed Blender executable with `--background --python`. Neither importing this skill nor seeing a Blender logo establishes a connection. If both routes are unavailable, return the exact missing capability and complete any independent scene planning.

Read the actual `.blend` source, references and acceptance criteria. Save an approved source hash/version before modifications. Work in a new output file or a controlled copy; do not clear an existing scene unless replacement is within the task. Derive approximate geometry openly when references lack measurements.

For a reference-based rolling character, Modelador calls create_scene with the original catalogue PNG URL (referenceUrl), a sphere with surface artwork and a wide plane with surface grass. Aim the camera from negative Y, keep the subject on the ground, and leave the camera unkeyed if it will follow the roll. Pass the exact sphere name, artwork receipt and sceneId to Animador. Animador calls animate_roll and passes its new sceneId plus measured turns and duration to Técnico de Render. The render technician enqueues that version with render_animation once. A queued receipt means the handoff is complete; the worker delivers and verifies the final video asynchronously.

## Production

For an MP4 of an existing connector-owned scene, reuse its scene ID from the conversation. Start one export with the granted `blender-local/render_animation` tool. Acknowledge the queue receipt and let the turn finish. The background worker resumes missing frames, verifies playback and posts the final link to the originating chat. Use `blender-local/verify_animation` for an explicit recheck of a finished export.

1. Define stable object/collection names, world axes, scale, camera target, lens, color management and lighting. Keep approved landmarks fixed; record any intentional geometry change.
2. Prefer repeatable Python `bpy` operations for scene construction and batch rendering. Write scripts inside the authorized workspace and make repeated runs update the named task collection rather than duplicate it. Do not depend on selection, viewport state or UI context when the data API suffices.
3. Organize configurable trees/products as reusable collections or instances. Lock the camera, background and lighting across configurations. Use Geometry Nodes where procedural distribution adds value; preserve seeds when reproducibility matters.
4. Animate camera position, orientation and focal targets using explicit keyframes or paths. Specify render frame ranges and FPS separately from website logical units. Match adjacent chapter endpoint poses, framing and exposure; document intentional cuts.
5. Render inexpensive previews first, including the first/last frame and relevant intermediate views. Inspect occlusion, clipping, geometry, shadows and motion in both playback directions. Keep EEVEE/Cycles choice explicit; switching engines can change the result.
6. Render image sequences to a versioned output directory. Save the `.blend`, source script and manifest. Report completed files/counts; do not label an enqueued render completed. Resume failed renders from missing frames after validating existing ones.

## Handoff

Save a JSON artifact containing `sceneId`, `sourceBlend`, `script`, `renderEngine`, `fps`, `resolution`, `chapters` (stable `id`, `firstFrame`, `lastFrame`, `fromReference`, `toReference`), `renderedFiles`, `checks` and `limitations`. File paths must be real observed artifacts; unresolved inputs belong in `limitations`.

Return the runtime envelope `{"text":"scene changes and remaining limitations","evidence":["render/inspection observations"],"artifacts":["absolute .blend path","absolute manifest path"]}`. The Optimizador can encode these outputs; do not publish or initiate paid generations unless separately within the delegated authorization.
