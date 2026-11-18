---
name: cinematic-media-pipeline
description: Prepare and verify cinematic website media with aligned endpoints, seekable encodes, explicit reverse clips and reproducible delivery manifests. Use after source images or renders exist; not as permission to generate paid media, upscale all assets indiscriminately or publish them.
---

# Cinematic media pipeline

Convert approved source media into delivery assets while preserving scene continuity. Retain the source and previously accepted deliverables.

## Inputs and prerequisites

Inspect the storyboard, actual source files, target browsers and available FFmpeg/FFprobe executables through granted terminal/file tools. Pillow/OpenCV are optional for alignment measurements, not assumed dependencies. Report missing capabilities and never claim an encode or visual review that did not run.

## Procedure

1. Probe each source for dimensions, aspect ratio, frame rate, duration, codec, rotation, color metadata and audio streams. Record source hashes. Respect approved cropping and audio requirements; a metadata FPS change alone does not create motion detail.
2. Inspect first/last decoded frames against the chapter references. Prefer a shared rendered endpoint or a measured alignment. Do not hide geometric changes with arbitrary dissolves; report a source continuity problem to the Director/Animador/Modelador when correction requires regeneration.
3. Choose a delivery profile appropriate to the project. H.264 with a broadly supported pixel format, MP4 faststart and a short GOP is a useful starting point for seekable browser playback. GOP 12 at 24 FPS is an example, not a universal requirement. Measure quality, file size and seeking before applying the profile to every clip.
4. Encode to a new file using argument arrays or safely quoted CLI arguments. Keep output within the authorized workspace. For backward journeys, create a deliberate reverse derivative of the approved frame sequence and verify its endpoints. Budget memory for reversing large clips; segment or use frame sequences when required.
5. Decode the entire output with error reporting. Verify codec, actual FPS, dimensions, duration/frame count and MP4 startup metadata with FFprobe/FFmpeg. Inspect boundary frames and representative motion. Similarity metrics support compression checks but do not certify visual correctness.
6. Update the delivery manifest only after checks pass. Store immutable/hash-named assets where the project uses caching. A failed derivative must not replace the last approved reference.

## Contract and result

Write a JSON manifest with `version`, `profile`, and `clips`. Each clip records stable `id`, `source`, `sourceHash`, `forward`, optional `reverse`, `fps`, `durationSeconds`, `width`, `height`, `fromReference`, `toReference`, and observed `checks`. Link any actual provider job ID when a source came from generation; inspect its state before resubmitting an uncertain job. No generation is required for an encoding task.

Return `{"text":"prepared assets and limitations","evidence":["decode, metadata and endpoint check results"],"artifacts":["absolute delivery manifest path","absolute approved outputs"]}`. Only the coordinator accepts a result. Missing sources, unavailable tools and failed checks remain explicit; script creation is not proof of successful encoding.
