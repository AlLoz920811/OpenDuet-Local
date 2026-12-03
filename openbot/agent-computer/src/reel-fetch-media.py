"""Save a completed provider job to Influencer without submitting a generation."""

import argparse
from datetime import date
import fcntl
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
from urllib import error, parse, request
from uuid import UUID

ORIGIN = "d8j0ntlcm91z4.cloudfront.net"
MAX_BYTES = 32 * 1024 * 1024


class NoRedirect(request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def completed_result(receipt, job):
    if not isinstance(receipt, dict):
        raise ValueError("El recibo del proveedor no es válido.")
    rows = receipt.get("jobs", [receipt])
    if not isinstance(rows, list):
        raise ValueError("El recibo del proveedor no contiene trabajos.")
    matches = [row for row in rows if isinstance(row, dict) and (row.get("job_id") or row.get("id")) == job]
    if len(matches) != 1 or matches[0].get("status") != "completed":
        raise ValueError("El recibo no confirma un resultado único y terminado para este trabajo.")
    value = matches[0].get("result_url")
    if not isinstance(value, str):
        raise ValueError("El resultado del proveedor no contiene el archivo.")
    url = parse.urlsplit(value)
    if url.scheme != "https" or url.netloc != ORIGIN or not url.path or url.fragment:
        raise ValueError("El resultado no es del origen multimedia esperado.")
    return url.geturl()


def sha256(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def fetch(url, target):
    client = request.build_opener(NoRedirect())
    try:
        with client.open(request.Request(url), timeout=12) as response, target.open("xb") as file:
            if response.status != 200 or int(response.headers.get("Content-Length", "0")) > MAX_BYTES:
                raise ValueError("El resultado excede el tamaño permitido.")
            length = 0
            while data := response.read(256 * 1024):
                length += len(data)
                if length > MAX_BYTES:
                    raise ValueError("El resultado excede el tamaño permitido.")
                file.write(data)
            if not length:
                raise ValueError("El resultado está vacío.")
    except (error.URLError, TimeoutError) as exc:
        raise ValueError("No pude recuperar el resultado terminado del proveedor.") from exc


def inspect(path, take):
    probe = subprocess.run(
        ["ffprobe", "-v", "error", "-show_entries", "format=format_name,duration:stream=codec_type,codec_name",
         "-of", "json", str(path)],
        capture_output=True, check=True, timeout=20,
    )
    data = json.loads(probe.stdout)
    streams = {(stream["codec_type"], stream["codec_name"]) for stream in data["streams"]}
    seconds = float(data["format"]["duration"])
    formats = data["format"]["format_name"].split(",")
    if take is None:
        valid = ("audio", "mp3") in streams and all(kind == "audio" for kind, _ in streams) and 40 <= seconds <= 90
    else:
        valid = ("video", "h264") in streams and any(kind == "audio" for kind, _ in streams) and "mp4" in formats and 2 <= seconds <= 30
    if not valid:
        raise ValueError("El archivo no corresponde a la pista de voz o al clip solicitado.")
    return seconds


def save(root, day, job, receipt, take=None):
    if not isinstance(job, str) or str(UUID(job)) != job:
        raise ValueError("El identificador del trabajo no es válido.")
    canonical_day = date.fromisoformat(day).isoformat()
    if canonical_day != day or (take is not None and not 1 <= take <= 7):
        raise ValueError("Indica la fecha del reel y un número de toma entre 1 y 7.")
    source = completed_result(receipt, job)
    date_folder = root / "Reels" / "fuentes" / day
    output = date_folder / ("voz-original.mp3" if take is None else f"video/toma-{take:02}-original.mp4")
    if output.resolve() != output or not output.is_relative_to(root):
        raise ValueError("El destino debe estar dentro del proyecto del reel.")
    output.parent.mkdir(parents=True, exist_ok=True)
    journal = output.with_suffix(".provider.json")
    lock_path = output.with_name("." + output.name + ".fetch.lock")
    with os.fdopen(os.open(lock_path, os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600), "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if journal.is_symlink() or output.is_symlink():
            raise ValueError("El recibo y el archivo deben ser locales.")
        old = json.loads(journal.read_text(encoding="utf-8")) if journal.exists() else None
        relative = output.relative_to(root).as_posix()
        if old and (old["job_id"] != job or old["path"] != relative):
            raise ValueError("El archivo pertenece a otro trabajo.")
        if output.exists():
            if not old or old["sha256"] != sha256(output):
                raise ValueError("El archivo ya existe y no coincide con este trabajo.")
            return {**old, "reused": True}
        with tempfile.TemporaryDirectory(prefix=".proveedor-", dir=output.parent) as directory:
            stage = Path(directory) / output.name
            fetch(source, stage)
            seconds = inspect(stage, take)
            record = {
                "job_id": job, "path": relative, "sha256": sha256(stage),
                "bytes": stage.stat().st_size, "seconds": seconds, "origin": ORIGIN,
            }
            if old and old != record:
                raise ValueError("El resultado recuperado cambió respecto al recibo guardado.")
            if not old:
                candidate = Path(directory) / "receipt.json"
                candidate.write_text(json.dumps(record, ensure_ascii=False), encoding="utf-8")
                os.link(candidate, journal)
            os.link(stage, output)
            return {**record, "reused": False}


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--project", type=Path, required=True)
    cli.add_argument("--date", required=True)
    cli.add_argument("--job-id", required=True)
    cli.add_argument("--receipt", required=True, type=Path)
    cli.add_argument("--take", type=int)
    args = cli.parse_args()
    root = args.project.resolve(strict=True)
    receipt_path = (root / args.receipt).resolve(strict=True)
    if args.receipt.is_absolute() or not receipt_path.is_relative_to(root) or receipt_path.stat().st_size > 256 * 1024:
        cli.error("Indica un recibo guardado dentro del proyecto.")
    status = json.loads(receipt_path.read_text(encoding="utf-8-sig"))
    print(json.dumps(save(root, args.date, args.job_id, status, args.take), ensure_ascii=False))


if __name__ == "__main__":
    main()
