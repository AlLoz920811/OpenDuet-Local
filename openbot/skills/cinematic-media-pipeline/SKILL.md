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

## Influencer reel montage

Keep dated assets and the production manifest under `Influencer/Reels/fuentes/<date>/`. The Animador quotes one Eleven v4 narration with `params.get_cost=true` and one preset voice. Use only the saved `params.ref` for the paid action through the normal approval card. This binds the script, voice and exact amount to the saved quote. Retain the accepted job ID and follow its status instead of submitting the narration again.

When a job is completed, save the returned status as JSON in the dated folder. It must identify the exact accepted `job_id`, `status` and `result_url` for one completed job, or include them in the provider's `jobs` array. Recover the authorized result in the workspace through the normal governed terminal:

```sh
python3 /app/src/reel-fetch-media.py --project /workspace/Influencer --date <date> --job-id <accepted-job-id> --receipt Reels/fuentes/<date>/estado-voz.json
```

For a completed clip use its own accepted job ID, status receipt and `--take 1` through `--take 7` to store it in that date's `video` folder. This command only fetches a completed result from the verified media origin. It verifies the media, keeps a digest and reuses a matching local file. Never transcribe an expired experiment or another day's output as a substitute for the ordered reel.

The approved plan has seven ordered `shots` with an integer `take`, the spoken `text` and the project-relative `reference` path. Prepare the local audio from that saved original:

```sh
/opt/openduet-reels-v1/bin/python /app/src/reel-prepare-audio.py --project /workspace/Influencer --plan Reels/fuentes/<date>/plan.json --original Reels/fuentes/<date>/voz-original.mp3 --target Reels/fuentes/<date>/audio-preparado
```

This transcribes locally, matches the words against the plan, finds cuts around the actual pauses, and writes a 60-second master and the seven WAVs as a group. If interrupted after producing the group, run the same command. It checks the saved source and artifact hashes and returns the existing receipt. If alignment fails, preserve the original audio and review the transcript before considering another generation. Use the durations from `audio-preparado/audio-receipt.json` for the seven clip quotes. These durations and previously observed provider rates are not an accepted charge.

For the montage, require the continuous master and seven locally saved, lip-synced video takes. Copy the verified `master`, `shots` and frame ranges from the audio receipt into the dated production manifest, then attach each saved video path and provider job ID. The manifest uses project-relative `master` and `audio` paths, integer `start_frame` and `end_frame`, and optional project-relative `video` (default `video/toma-01-original.mp4` next to the manifest, numbered by take). Use the verified ranges that cover exactly 1800 frames at 30 fps.

The managed computer can run the verified montage with FFmpeg and Python:

```sh
python3 /app/src/reel-montage.py --project /workspace/Influencer --manifest Reels/fuentes/<date>/produccion.json --output Reels/<date>-noticias-ia-reel.mp4
```

Use the actual requested date and this project's applicable instructions before running the command. It checks source-audio correspondence and the finished MP4, then records source and output hashes, duration and elapsed time in a receipt beside the output. After an interruption, run the same command to recover the verified delivery. An existing MP4 with different inputs or missing evidence is never overwritten. Review the opening and representative frames for visual sync and framing before claiming a visual check. When verified, provide a Markdown link to `/api/computers/openduet/files/video?path=Influencer%2FReels%2F<date>-noticias-ia-reel.mp4` so the person can play the workspace file in chat. A media quote, seven pending jobs or an older dated reel never qualifies as delivery.

## Quoting Kling Avatars 2.0 Pro in Lipsync Studio

Use this procedure as Animador when the person asks for that exact model in the studio. Open https://higgsfield.ai/lipsync-studio in OpenDuet's browser. Use a fresh text snapshot before interacting; keep snapshots compact and use visible controls. If the studio shows Get started or Sign in, ask the person to sign in in this browser and return control.

For an existing reel, take the frame and exact audio cut for each shot from the dated, approved manifest. Choose Kling Avatars 2.0 and Pro in the studio. In the speech dialog's Upload tab, reuse a uniquely identified matching cut already in the same account. Use authorized workspace files if the browser offers a supported file chooser; if an exact asset cannot be selected, report which one and stop. Never substitute another cut or open the audio-generation action. After the exact sources are selected and the price is displayed, record the shot, selected file names, model, quality and credits. Read the price without clicking Generate. Report all verified prices and their sum, and wait for separate approval before the first submission. A saved price from an earlier run is only a reference.

## Contract and result

Write a JSON manifest with `version`, `profile`, and `clips`. Each clip records stable `id`, `source`, `sourceHash`, `forward`, optional `reverse`, `fps`, `durationSeconds`, `width`, `height`, `fromReference`, `toReference`, and observed `checks`. Link any actual provider job ID when a source came from generation; inspect its state before resubmitting an uncertain job. No generation is required for an encoding task.

Return `{"text":"prepared assets and limitations","evidence":["decode, metadata and endpoint check results"],"artifacts":["absolute delivery manifest path","absolute approved outputs"]}`. Only the coordinator accepts a result. Missing sources, unavailable tools and failed checks remain explicit; script creation is not proof of successful encoding.
