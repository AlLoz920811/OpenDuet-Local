"""Validate storyboard contracts without loading or altering media files."""

import argparse
import json
import math
from pathlib import Path, PurePosixPath, PureWindowsPath
import re


ID = re.compile(r"^[a-z][a-z0-9_-]{0,63}$")


def finite_number(value):
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


def relative_path(value):
    if not isinstance(value, str) or not value.strip() or "\x00" in value:
        return False
    path = PurePosixPath(value.replace("\\", "/"))
    return not path.is_absolute() and not PureWindowsPath(value).drive and ".." not in path.parts and ":" not in value


def validate(document, root=None):
    errors = []
    if not isinstance(document, dict):
        return ["Storyboard must be a JSON object."]
    if document.get("version") != 1 or isinstance(document.get("version"), bool):
        errors.append("version must be 1.")
    if not isinstance(document.get("projectId"), str) or not ID.fullmatch(document["projectId"]):
        errors.append("projectId must be a stable lowercase identifier.")
    frames = document.get("referenceFrames")
    chapters = document.get("chapters")
    if not isinstance(frames, list) or not frames:
        errors.append("referenceFrames must be a nonempty list.")
        frames = []
    if not isinstance(chapters, list) or not chapters:
        errors.append("chapters must be a nonempty list.")
        chapters = []
    frame_ids = set()
    for index, frame in enumerate(frames):
        prefix = f"referenceFrames[{index}]"
        if not isinstance(frame, dict):
            errors.append(f"{prefix} must be an object.")
            continue
        frame_id = frame.get("id")
        if not isinstance(frame_id, str) or not ID.fullmatch(frame_id):
            errors.append(f"{prefix}.id is invalid.")
        elif frame_id in frame_ids:
            errors.append(f"Duplicate reference frame: {frame_id}.")
        else:
            frame_ids.add(frame_id)
        source = frame.get("path")
        valid_path = relative_path(source)
        if not valid_path:
            errors.append(f"{prefix}.path must stay inside the project workspace.")
        if frame.get("state") not in ("planned", "ready"):
            errors.append(f"{prefix}.state must be planned or ready.")
        if root is not None and valid_path and frame.get("state") == "ready":
            workspace = Path(root).resolve()
            target = (workspace / source.replace("\\", "/")).resolve()
            if not target.is_relative_to(workspace):
                errors.append(f"{prefix}.path resolves outside the project workspace.")
            elif not target.is_file():
                errors.append(f"{prefix}.path is marked ready but is not a file.")
    previous = None
    chapter_ids = set()
    for index, chapter in enumerate(chapters):
        prefix = f"chapters[{index}]"
        if not isinstance(chapter, dict):
            errors.append(f"{prefix} must be an object.")
            continue
        chapter_id = chapter.get("id")
        if not isinstance(chapter_id, str) or not ID.fullmatch(chapter_id):
            errors.append(f"{prefix}.id is invalid.")
        elif chapter_id in chapter_ids:
            errors.append(f"Duplicate chapter: {chapter_id}.")
        else:
            chapter_ids.add(chapter_id)
        if chapter.get("kind") not in ("still", "transition", "interactive"):
            errors.append(f"{prefix}.kind is invalid.")
        start, end = chapter.get("start"), chapter.get("end")
        valid_interval = finite_number(start) and finite_number(end) and 0 <= start < end
        if not valid_interval:
            errors.append(f"{prefix} requires a finite nonnegative start and end > start.")
        elif previous is None and start != 0:
            errors.append("The first chapter must start at 0.")
        elif previous is not None and finite_number(previous.get("end")) and not math.isclose(start, previous["end"], rel_tol=0, abs_tol=1e-8):
            errors.append(f"{prefix} has a timeline gap or overlap.")
        for boundary in ("from", "to"):
            value = chapter.get(boundary)
            if not isinstance(value, str) or value not in frame_ids:
                errors.append(f"{prefix}.{boundary} references an unknown frame.")
        if chapter.get("kind") == "still" and chapter.get("from") != chapter.get("to"):
            errors.append(f"{prefix}: a still chapter must keep the same reference.")
        cut = chapter.get("cut", False)
        if not isinstance(cut, bool):
            errors.append(f"{prefix}.cut must be boolean.")
        if cut is True and (not isinstance(chapter.get("cutReason"), str) or not chapter["cutReason"].strip()):
            errors.append(f"{prefix}: an intentional cut needs cutReason.")
        if previous is not None and previous.get("to") != chapter.get("from") and cut is not True:
            errors.append(f"{prefix} breaks boundary continuity without an intentional cut.")
        if not isinstance(chapter.get("camera"), str) or not chapter["camera"].strip():
            errors.append(f"{prefix}.camera must describe the view or movement.")
        for field in ("invariants", "acceptance"):
            values = chapter.get(field)
            if not isinstance(values, list) or not values or any(not isinstance(value, str) or not value.strip() for value in values):
                errors.append(f"{prefix}.{field} must contain nonempty statements.")
        previous = chapter
    return errors


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("storyboard", type=Path)
    parser.add_argument("--root", type=Path, help="Check ready media exists inside this workspace")
    args = parser.parse_args()
    try:
        document = json.loads(args.storyboard.read_text(encoding="utf-8-sig"))
        errors = validate(document, args.root)
    except (OSError, ValueError) as error:
        print(json.dumps({"ok": False, "errors": [str(error)]}))
        return 2
    print(json.dumps({"ok": not errors, "errors": errors}, ensure_ascii=False))
    return int(bool(errors))


if __name__ == "__main__":
    raise SystemExit(main())
