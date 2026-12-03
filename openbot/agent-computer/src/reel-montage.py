"""Assemble seven existing, lip-synced takes into a verified Influencer MP4."""

import argparse
from array import array
import fcntl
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

FPS = 30
FRAMES = 1800
SIZE = (1080, 1920)
SAMPLE_RATE = 2000
ZOOM = "1+0.05*min(on/119,1)*min(on/119,1)*(3-2*min(on/119,1))"


def run(command, *args, timeout=90):
    return subprocess.run(
        [command, *map(str, args)],
        capture_output=True,
        check=True,
        timeout=timeout,
    ).stdout


def ffmpeg(*args, timeout=90):
    return run("ffmpeg", "-hide_banner", "-nostdin", "-v", "error", *args, timeout=timeout)


def probe(path):
    return json.loads(run("ffprobe", "-v", "error", "-show_streams", "-of", "json", path))["streams"]


def asset(root, path):
    if Path(path).is_absolute():
        raise ValueError("Usa rutas relativas a la carpeta del proyecto.")
    full = (root / path).resolve()
    if not full.is_relative_to(root):
        raise ValueError("La ruta sale de la carpeta del proyecto.")
    return full


def sha256(path):
    with path.open("rb") as media:
        return hashlib.file_digest(media, "sha256").hexdigest()


def composition(root, manifest):
    with manifest.open(encoding="utf-8-sig") as source:
        plan = json.load(source)
    master = asset(root, plan["master"])
    shots = plan["shots"]
    if len(shots) != 7 or shots[-1]["end_frame"] != FRAMES:
        raise ValueError("El manifiesto debe cubrir siete tomas y 1800 fotogramas.")
    sources = []
    previous_end = 0
    for take, shot in enumerate(shots, start=1):
        end = shot["end_frame"]
        if (type(end) is not int or shot["take"] != take or
                shot["start_frame"] != previous_end or end <= previous_end):
            raise ValueError(f"Los cortes no son consecutivos en la toma {take}.")
        video = asset(root, shot["video"]) if "video" in shot else (
            manifest.parent / "video" / f"toma-{take:02}-original.mp4"
        ).resolve()
        if not video.is_relative_to(root):
            raise ValueError(f"El archivo de la toma {take} sale del proyecto.")
        sources.append((take, video, asset(root, shot["audio"]), end - previous_end))
        previous_end = end
    identity = {
        "version": 1, "date": plan.get("date"), "master": sha256(master),
        "shots": [{"take": take, "frames": count, "video": sha256(video), "audio": sha256(audio)}
                  for take, video, audio, count in sources],
    }
    return master, sources, identity


def samples(path, duration=65):
    pcm = ffmpeg("-i", path, "-map", "0:a:0", "-t", duration, "-ac", 1,
                 "-ar", SAMPLE_RATE, "-f", "s16le", "-")
    values = array("h", pcm)
    if sys.byteorder != "little":
        values.byteswap()
    return values


def correlation(actual, expected, lag=0, stride=1):
    a, b = max(lag, 0), max(-lag, 0)
    size = min(len(actual) - a, len(expected) - b)
    if size < SAMPLE_RATE // 2:
        return 0.0
    left, right = actual[a:a + size:stride], expected[b:b + size:stride]
    energy = sum(x * x for x in left) * sum(y * y for y in right)
    return sum(x * y for x, y in zip(left, right)) / math.sqrt(energy) if energy else 0.0


def align(video, audio):
    expected = samples(audio)
    actual = samples(video, len(expected) / SAMPLE_RATE + .7)
    zero = correlation(actual, expected)
    if zero >= .98:
        return 0.0, zero
    coarse = max(range(-480, 1201, 8), key=lambda lag: correlation(actual, expected, lag, 4))
    best = max(range(coarse - 7, coarse + 8), key=lambda lag: correlation(actual, expected, lag))
    return best / SAMPLE_RATE, correlation(actual, expected, best)


def verify(path, master):
    tracks = probe(path)
    video = next(track for track in tracks if track["codec_type"] == "video")
    audio = next(track for track in tracks if track["codec_type"] == "audio")
    if (video["width"], video["height"], video["r_frame_rate"],
            int(video.get("nb_frames", 0)), video["codec_name"], audio["codec_name"]) != (
            *SIZE, "30/1", FRAMES, "h264", "aac"):
        raise ValueError("El MP4 no coincide con las dimensiones, los códecs o los fotogramas del plan.")
    if abs(float(video["duration"]) - 60) > .001 or abs(float(audio["duration"]) - 60) > .04:
        raise ValueError("El video y la pista de voz deben durar 60 segundos.")
    ffmpeg("-xerror", "-threads", "4", "-i", path, "-f", "null", "-", timeout=150)
    score = correlation(samples(path), samples(master))
    if score < .98:
        raise ValueError("La pista final no coincide con el máster de voz.")
    return score


def render(master, sources, pending):
    args, filters, records = [], [], []
    for take, video, audio, count in sources:
        lag, score = align(video, audio)
        track = next(track for track in probe(video) if track["codec_type"] == "video")
        if score < .84 or lag < -.066 or float(track["duration"]) - max(0, lag) + .1 < count / FPS:
            raise ValueError(f"Toma {take} sin sincronía o duración suficiente ({score:.3f}, {lag:.3f} s).")
        unit = min(track["width"] // 18, track["height"] // 32) * 2
        width, height = 9 * unit, 16 * unit
        left = (track["width"] - width) // 4 * 2
        resize = ("scale=2160:3840:flags=lanczos,"
                  f"zoompan=z='{ZOOM}':x='0.51*(iw-iw/zoom)':"
                  "y='0.36*(ih-ih/zoom)':d=1:s=1080x1920:fps=30")
        if take != 1:
            resize = "scale=1080:1920:flags=lanczos"
        args.extend(("-threads", "2", "-i", video))
        filters.append(
            f"[{take - 1}:v]trim=start={max(0, lag):.6f},setpts=PTS-STARTPTS,"
            f"crop={width}:{height}:{left}:0,fps=30,{resize},setsar=1,format=yuv420p,"
            f"tpad=stop_mode=clone:stop_duration=0.12,trim=end_frame={count},"
            f"setpts=N/(30*TB)[t{take}]"
        )
        records.append({"take": take, "frames": count, "correlation": round(score, 6), "lag": lag})
    filters.append("".join(f"[t{take}]" for take in range(1, 8)) + "concat=n=7:v=1:a=0[v]")
    ffmpeg("-filter_complex_threads", "3", *args, "-i", master, "-filter_complex", ";".join(filters),
           "-map", "[v]", "-map", "7:a:0", "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
           "-threads", "6", "-c:a", "aac", "-b:a", "192k", "-t", "60", "-movflags", "+faststart",
           pending, timeout=240)
    return records, verify(pending, master)


def readback(output, relative, receipt, identity):
    if not receipt.is_file() or receipt.is_symlink():
        raise ValueError("La salida existente no tiene un recibo de montaje.")
    saved = json.loads(receipt.read_text(encoding="utf-8"))
    result = saved["result"]
    if saved["inputs"] != identity or result["path"] != relative:
        raise ValueError("El recibo corresponde a otro conjunto de tomas o a otra salida.")
    candidate = saved["candidate"]
    if re.fullmatch(r"\.reel-[a-zA-Z0-9_-]+/reel\.mp4", candidate) is None:
        raise ValueError("El recibo tiene una ruta de recuperación inválida.")
    staged = output.parent / candidate
    if not output.exists():
        if staged.resolve() != staged or sha256(staged) != result["sha256"]:
            raise ValueError("El archivo de recuperación no coincide con el recibo.")
        os.link(staged, output)
    if output.resolve() != output or sha256(output) != result["sha256"]:
        raise ValueError("El MP4 existente cambió después de la verificación.")
    if staged.is_file() and staged.resolve() == staged and os.path.samefile(staged, output):
        staged.unlink()
        old_receipt = staged.parent / "receipt.json"
        if old_receipt.is_file() and not old_receipt.is_symlink() and os.path.samefile(old_receipt, receipt):
            old_receipt.unlink()
        if not any(staged.parent.iterdir()):
            staged.parent.rmdir()
    return {**result, "reused": True}


def montage(root, manifest, output):
    started = time.monotonic()
    relative = output.relative_to(root).as_posix()
    master, sources, identity = composition(root, manifest)
    receipt = output.with_suffix(".receipt.json")
    lock_path = output.with_name("." + output.name + ".lock")
    with os.fdopen(os.open(lock_path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600), "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if output.exists() or receipt.exists():
            return readback(output, relative, receipt, identity)
        directory = Path(tempfile.mkdtemp(prefix=".reel-", dir=output.parent))
        pending = directory / "reel.mp4"
        staged_receipt = directory / "receipt.json"
        recorded = False
        try:
            records, score = render(master, sources, pending)
            if composition(root, manifest)[2] != identity:
                raise ValueError("Los archivos fuente cambiaron durante el montaje.")
            result = {
                "path": relative, "seconds": 60, "frames": FRAMES, "fps": FPS,
                "size": SIZE, "sha256": sha256(pending), "audio_correlation": round(score, 6),
                "takes": records, "opening_zoom": {"scale": 1.05, "seconds": 4, "anchor": [0.51, 0.36]},
                "elapsed_seconds": round(time.monotonic() - started, 3), "reused": False,
                "receipt": receipt.relative_to(root).as_posix(),
            }
            journal = {"inputs": identity, "candidate": pending.relative_to(output.parent).as_posix(), "result": result}
            staged_receipt.write_text(json.dumps(journal, ensure_ascii=False), encoding="utf-8")
            os.link(staged_receipt, receipt)
            recorded = True
            staged_receipt.unlink()
            os.link(pending, output)
            return result
        finally:
            staged_receipt.unlink(missing_ok=True)
            if not recorded or output.exists() and pending.exists() and os.path.samefile(pending, output):
                pending.unlink(missing_ok=True)
                directory.rmdir()


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--project", required=True, type=Path)
    cli.add_argument("--manifest", required=True)
    cli.add_argument("--output", required=True)
    args = cli.parse_args()
    root = args.project.resolve(strict=True)
    manifest = asset(root, args.manifest)
    output = asset(root, args.output)
    if output.suffix.lower() != ".mp4":
        cli.error("Especifica una salida MP4 dentro del proyecto.")
    print(json.dumps(montage(root, manifest, output), ensure_ascii=False))


if __name__ == "__main__":
    main()
