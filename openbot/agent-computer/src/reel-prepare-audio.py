"""Prepare one saved narration for seven lip-sync jobs, without generating new audio."""

import argparse
from array import array
from difflib import SequenceMatcher
import hashlib
import json
import math
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
import unicodedata
import wave

FPS = 30
FRAMES = 1800
RATE = 48000
SAMPLES_PER_FRAME = RATE // FPS
PCM_BYTES = RATE * 60 * 2
MODEL = Path("/opt/openduet-reel-whisper-base")


def inside(root, value):
    path = (root / value).resolve()
    if Path(value).is_absolute() or not path.is_relative_to(root):
        raise ValueError("Todas las rutas deben estar dentro del proyecto.")
    return path


def file_hash(path):
    with path.open("rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def stable_hash(value):
    content = json.dumps(value, ensure_ascii=False, sort_keys=True).encode("utf-8")
    return hashlib.sha256(content).hexdigest()


def words(text):
    expanded = unicodedata.normalize("NFKD", text.casefold())
    plain = "".join(char for char in expanded if not unicodedata.combining(char))
    return re.findall(r"[a-z0-9]+", plain)


def planned_shots(plan):
    shots = plan["shots"]
    if len(shots) != 7 or [shot["take"] for shot in shots] != list(range(1, 8)):
        raise ValueError("Se requieren siete tomas numeradas en orden.")
    for shot in shots:
        if not isinstance(shot["text"], str) or len(words(shot["text"])) < 4:
            raise ValueError("Cada toma necesita su propio texto de narración.")
    return shots


def transcribe(path, model_dir):
    if not (model_dir / "model.bin").is_file() or not (model_dir / "tokenizer.json").is_file():
        raise ValueError("No encontré el modelo local de transcripción.")
    from faster_whisper import WhisperModel
    import numpy

    pcm = subprocess.run(
        ["ffmpeg", "-nostdin", "-v", "error", "-i", str(path), "-map", "0:a:0",
         "-t", "75", "-ar", "16000", "-ac", "1", "-f", "f32le", "-"],
        capture_output=True, check=True, timeout=90,
    ).stdout
    model = WhisperModel(str(model_dir), device="cpu", compute_type="int8",
                         cpu_threads=4, local_files_only=True)
    segments, details = model.transcribe(numpy.frombuffer(pcm, dtype="<f4"), language="es", beam_size=3,
                                         word_timestamps=True)
    return {
        "duration": details.duration,
        "segments": [
            {"words": [{"word": w.word, "start": w.start, "end": w.end} for w in segment.words or []]}
            for segment in segments
        ],
    }


def align(shots, transcript, duration):
    expected = [words(shot["text"]) for shot in shots]
    observed = [
        (word, float(row["start"]), float(row["end"]))
        for seg in transcript["segments"]
        for row in seg["words"]
        for word in words(row["word"])
    ]
    if not observed or any(not 0 <= start <= end <= duration + .1
                           for _, start, end in observed):
        raise ValueError("La transcripción tiene tiempos inválidos.")
    if any(observed[i][1] < observed[i - 1][1] for i in range(1, len(observed))):
        raise ValueError("La transcripción no conserva el orden de la locución.")
    match = SequenceMatcher(None, sum(expected, []), [word for word, _, _ in observed], autojunk=False)
    mapping = {block.a + i: block.b + i for block in match.get_matching_blocks() for i in range(block.size)}
    if match.ratio() < .83:
        raise ValueError("La narración completa no coincide con el guion.")
    evidence, boundaries, start = [], [], 0
    for take, section in enumerate(expected, start=1):
        end = start + len(section)
        hits = [idx for idx in range(start, end) if idx in mapping]
        if len(hits) / len(section) < .72 or hits[0] - start > 3 or end - 1 - hits[-1] > 3:
            raise ValueError(f"No pude alinear con seguridad la toma {take}.")
        observed_start = observed[mapping[hits[0]]][1]
        observed_end = observed[mapping[hits[-1]]][2]
        evidence.append({
            "take": take, "matched_words": len(hits), "script_words": len(section),
            "spoken_start": observed_start, "spoken_end": observed_end,
        })
        start = end
    for left, right in zip(evidence, evidence[1:]):
        low, high = left["spoken_end"], right["spoken_start"]
        if high < low - .05 or high - low > 2.5:
            raise ValueError(f"No encontré una separación confiable después de la toma {left['take']}.")
        boundaries.append((low, high))
    return boundaries, evidence


def ffmpeg_master(audio, duration):
    tempo = duration / 60
    if not .82 <= tempo <= 1.18:
        raise ValueError("Ajustar la locución a 60 segundos requeriría cambiar demasiado su ritmo.")
    result = subprocess.run(
        ["ffmpeg", "-nostdin", "-v", "error", "-i", str(audio), "-map", "0:a:0",
         "-af", f"atempo={tempo:.10f},apad=whole_dur=60", "-t", "60", "-ar", str(RATE),
         "-ac", "1", "-f", "s16le", "-"],
        capture_output=True, check=True, timeout=90,
    ).stdout
    if len(result) < PCM_BYTES:
        raise ValueError("El máster no llegó a 60 segundos.")
    return result[:PCM_BYTES], tempo


def choose_cuts(raw, boundaries, tempo):
    pcm = array("h", raw)
    if sys.byteorder != "little":
        pcm.byteswap()
    frames = [0]
    half_window = RATE // 100
    for left, right in boundaries:
        middle = (left + right) / (2 * tempo)
        low = max(1, math.ceil(left / tempo * FPS))
        high = min(FRAMES - 1, math.floor(right / tempo * FPS))
        candidates = range(low, high + 1) if low <= high else [round(middle * FPS)]

        def score(frame):
            center = frame * SAMPLES_PER_FRAME
            window = pcm[center - half_window:center + half_window]
            energy = sum(value * value for value in window) / max(1, len(window))
            return energy, abs(frame / FPS - middle)

        frames.append(min(candidates, key=score))
    frames.append(FRAMES)
    if any(not 2 * FPS <= end - start <= 16 * FPS for start, end in zip(frames, frames[1:])):
        raise ValueError("La duración de alguna toma está fuera del rango del plan.")
    return frames


def wav(path, pcm):
    with wave.open(str(path), "wb") as file:
        file.setparams((1, 2, RATE, 0, "NONE", "not compressed"))
        file.writeframes(pcm)


def reused(root, target, source):
    record = json.loads((target / "audio-receipt.json").read_text(encoding="utf-8"))
    if record.get("source") != source:
        raise ValueError("La carpeta ya contiene una preparación para otro audio o guion.")
    artifacts = [record["master"], *(shot["audio"] for shot in record["shots"])]
    for path in artifacts:
        file = inside(root, path)
        if not file.is_relative_to(target) or file_hash(file) != record["hashes"][path]:
            raise ValueError("Cambió un archivo de la locución preparada.")
    return {**record, "reused": True}


def prepare(root, plan_path, audio_path, target, model_dir, transcript_path=None):
    started = time.monotonic()
    plan = json.loads(plan_path.read_text(encoding="utf-8-sig"))
    shots = planned_shots(plan)
    source = {
        "version": 1, "voice_sha256": file_hash(audio_path),
        "plan_sha256": stable_hash({"date": plan.get("date"), "shots": [
            {"take": shot["take"], "text": shot["text"], "reference": shot.get("reference")}
            for shot in shots
        ]}),
        "transcript_sha256": file_hash(transcript_path) if transcript_path else None,
    }
    if target.exists():
        return reused(root, target, source)
    transcript = (json.loads(transcript_path.read_text(encoding="utf-8-sig"))
                  if transcript_path else transcribe(audio_path, model_dir))
    duration = float(transcript["duration"])
    boundaries, evidence = align(shots, transcript, duration)
    pcm, tempo = ffmpeg_master(audio_path, duration)
    cuts = choose_cuts(pcm, boundaries, tempo)
    with tempfile.TemporaryDirectory(prefix=".locucion-", dir=target.parent) as work:
        stage = Path(work) / "prepared"
        stage.mkdir()
        master = (target / "master.wav").relative_to(root).as_posix()
        wav(stage / "master.wav", pcm)
        segments, hashes = [], {master: file_hash(stage / "master.wav")}
        for shot, verification, start, end in zip(shots, evidence, cuts, cuts[1:]):
            filename = f"toma-{shot['take']:02}.wav"
            path = (target / filename).relative_to(root).as_posix()
            wav(stage / filename, pcm[start * SAMPLES_PER_FRAME * 2:end * SAMPLES_PER_FRAME * 2])
            hashes[path] = file_hash(stage / filename)
            segments.append({
                **shot, "start_frame": start, "end_frame": end, "seconds": (end - start) / FPS,
                "audio": path, "alignment": verification,
            })
        record = {
            "source": source, "master": master, "master_duration": 60, "shots": segments,
            "cuts": cuts, "tempo": round(tempo, 6), "hashes": hashes, "reused": False,
            "elapsed_seconds": round(time.monotonic() - started, 3),
        }
        (stage / "audio-receipt.json").write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")
        try:
            os.rename(stage, target)
        except OSError:
            if target.exists():
                return reused(root, target, source)
            raise
    return record


def main():
    command = argparse.ArgumentParser(description=__doc__)
    command.add_argument("--project", required=True, type=Path)
    command.add_argument("--plan", required=True)
    command.add_argument("--original", required=True)
    command.add_argument("--target", required=True)
    command.add_argument("--transcript")
    args = command.parse_args()
    root = args.project.resolve(strict=True)
    record = prepare(root, inside(root, args.plan), inside(root, args.original),
                     inside(root, args.target), MODEL,
                     inside(root, args.transcript) if args.transcript else None)
    print(json.dumps({key: record[key] for key in ("master", "cuts", "reused", "elapsed_seconds")} |
                     {"receipt": (inside(root, args.target) / "audio-receipt.json").relative_to(root).as_posix()},
                     ensure_ascii=False))


if __name__ == "__main__":
    main()
