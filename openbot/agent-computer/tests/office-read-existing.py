"""Inspect existing synthetic office artifacts without recreating or changing them."""
import sys

sys.dont_write_bytecode = True

import hashlib
import io
import json
import os
import stat
from pathlib import Path


AUTHORIZED_ROOT = Path("/workspace/office-validation/20261111T110013Z")
EXPECTED = {
    "prueba-pdf.pdf", "prueba-pdf.png",
    "prueba-word.docx", "prueba-word.pdf", "prueba-word.png",
    "prueba-excel.xlsx", "prueba-excel.pdf", "prueba-excel.png",
    "recalculated/prueba-excel.xlsx",
    "prueba-ppt.pptx", "prueba-ppt.pdf", "prueba-ppt.png",
    "verification.json",
}


def allowed_root(argument):
    candidate = Path(argument)
    if not candidate.is_absolute() or ".." in candidate.parts:
        raise ValueError("Root must be an absolute path without parent traversal")
    for component in (candidate, *candidate.parents):
        if component.is_symlink():
            raise ValueError("Symbolic links are not allowed in the root path")
    root = candidate.resolve(strict=True)
    if root != AUTHORIZED_ROOT or not root.is_dir():
        raise ValueError("Only the existing synthetic office-validation root is allowed")
    return root


def snapshot(root):
    inventory, contents = {}, {}
    for directory, directories, files in os.walk(root, followlinks=False):
        for name in sorted(directories + files):
            path = Path(directory) / name
            if path.is_symlink() or not path.resolve(strict=True).is_relative_to(root):
                raise ValueError("Symbolic link or path escape in fixture tree")
        for name in sorted(files):
            path = Path(directory) / name
            relative = path.relative_to(root).as_posix()
            flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0)
            descriptor = os.open(path, flags)
            with os.fdopen(descriptor, "rb") as source:
                before = os.fstat(source.fileno())
                if not stat.S_ISREG(before.st_mode):
                    raise ValueError("Only regular fixture files may be read")
                if before.st_size > 16 * 1024 * 1024:
                    raise ValueError("Unexpected oversized fixture")
                data = source.read()
                after = os.fstat(source.fileno())
            if (before.st_ino, before.st_size, before.st_mtime_ns) != (
                after.st_ino, after.st_size, after.st_mtime_ns
            ) or len(data) != before.st_size:
                raise ValueError("Fixture changed while being read")
            contents[relative] = data
            inventory[relative] = {
                "sha256": hashlib.sha256(data).hexdigest(),
                "size": before.st_size,
                "mtime_ns": before.st_mtime_ns,
            }
    return dict(sorted(inventory.items())), contents


def digest(inventory):
    encoded = json.dumps(inventory, sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(encoded).hexdigest()


def existing_export(contents, stem):
    from PIL import Image
    from pypdf import PdfReader

    reader = PdfReader(io.BytesIO(contents[f"{stem}.pdf"]))
    pdf_checks = {
        "exported_pdf_one_page": len(reader.pages) == 1,
        "exported_pdf_readable": bool(reader.pages and reader.pages[0].extract_text().strip()),
    }
    with Image.open(io.BytesIO(contents[f"{stem}.png"])) as picture:
        png = picture.format == "PNG" and picture.width > 0 and picture.height > 0
        dimensions = list(picture.size)
        picture.verify()
    return {**pdf_checks, "existing_png_valid": png}, dimensions


def pdf_checks(contents):
    from pypdf import PdfReader

    reader = PdfReader(io.BytesIO(contents["prueba-pdf.pdf"]))
    text = "\n".join(page.extract_text() for page in reader.pages)
    exports, dimensions = existing_export(contents, "prueba-pdf")
    return {
        "one_page": len(reader.pages) == 1,
        "title": "Prueba de PDF de OpenDuet" in text,
        "table_concept_and_200": "Concepto" in text and "200" in text,
        **exports,
    }, {"pages": len(reader.pages), "png_dimensions": dimensions}


def word_checks(contents):
    from docx import Document

    document = Document(io.BytesIO(contents["prueba-word.docx"]))
    text = "\n".join(paragraph.text for paragraph in document.paragraphs)
    cells = [cell.text for table in document.tables for row in table.rows for cell in row.cells]
    exports, dimensions = existing_export(contents, "prueba-word")
    return {
        "title": "Prueba de Word de OpenDuet" in text,
        "completed_edit": "Edición confirmada." in text,
        "table_verified": "Verificado" in cells,
        **exports,
    }, {"tables": len(document.tables), "png_dimensions": dimensions}


def excel_checks(contents):
    from openpyxl import load_workbook

    original = load_workbook(io.BytesIO(contents["prueba-excel.xlsx"]), read_only=True, data_only=False)
    recalculated = load_workbook(
        io.BytesIO(contents["recalculated/prueba-excel.xlsx"]), read_only=True, data_only=True
    )
    try:
        formula = original["Prueba"]["D4"].value
        total = recalculated["Prueba"]["D4"].value
    finally:
        original.close()
        recalculated.close()
    exports, dimensions = existing_export(contents, "prueba-excel")
    return {
        "original_formula": formula == "=SUM(D2:D3)",
        "existing_cached_total_200": total == 200,
        **exports,
    }, {"formula": formula, "cached_total": total, "png_dimensions": dimensions}


def powerpoint_checks(contents):
    from pptx import Presentation

    deck = Presentation(io.BytesIO(contents["prueba-ppt.pptx"]))
    text = "\n".join(
        shape.text for slide in deck.slides for shape in slide.shapes if shape.has_text_frame
    )
    exports, dimensions = existing_export(contents, "prueba-ppt")
    return {
        "one_slide": len(deck.slides) == 1,
        "title": "Prueba de PowerPoint de OpenDuet" in text,
        "completed_edit": "Edición confirmada" in text,
        **exports,
    }, {"slides": len(deck.slides), "png_dimensions": dimensions}


def main():
    report = {
        "status": "failed",
        "mode": "read_existing_only",
        "root": str(AUTHORIZED_ROOT),
        "formats": {name: {"status": "not_checked"} for name in ("pdf", "word", "excel", "powerpoint")},
        "checks": {},
    }
    try:
        if len(sys.argv) > 2:
            raise ValueError("Usage: office-read-existing.py [existing-root]")
        root = allowed_root(sys.argv[1] if len(sys.argv) == 2 else str(AUTHORIZED_ROOT))
        before, contents = snapshot(root)
        report["inventory"] = before
        report["file_count"] = len(before)
        report["checks"]["expected_artifacts_present"] = EXPECTED.issubset(contents)
        if not EXPECTED.issubset(contents):
            raise ValueError("Required preexisting artifacts are missing")
        manifest = json.loads(contents["verification.json"])
        report["checks"]["existing_manifest"] = (
            manifest.get("workspace") == str(root)
            and manifest.get("pdf") == "passed"
            and manifest.get("word") == "passed"
            and manifest.get("powerpoint") == "passed"
            and manifest.get("excel", {}).get("status") == "passed"
            and manifest.get("excel", {}).get("recalculatedTotal") == 200
            and manifest.get("renderedPages") == 4
            and manifest.get("data") == "synthetic"
        )
        for name, check in (
            ("pdf", pdf_checks), ("word", word_checks),
            ("excel", excel_checks), ("powerpoint", powerpoint_checks),
        ):
            try:
                checks, details = check(contents)
                report["formats"][name] = {
                    "status": "passed" if all(checks.values()) else "failed",
                    "checks": checks, **details,
                }
            except Exception as error:
                report["formats"][name] = {"status": "failed", "error": str(error)[:500]}
        after, _ = snapshot(root)
        changed = sorted(name for name in set(before) | set(after) if before.get(name) != after.get(name))
        report["integrity"] = {
            "before_sha256": digest(before), "after_sha256": digest(after),
            "changed_files": changed,
        }
        report["checks"]["all_files_unchanged"] = before == after
        if all(report["checks"].values()) and all(
            item["status"] == "passed" for item in report["formats"].values()
        ):
            report["status"] = "passed"
    except Exception as error:
        report["error"] = str(error)[:500]
    print(json.dumps(report, ensure_ascii=False, separators=(",", ":")))
    return 0 if report["status"] == "passed" else 1


if __name__ == "__main__":
    sys.exit(main())
