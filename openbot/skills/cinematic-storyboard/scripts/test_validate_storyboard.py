import copy
import json
from pathlib import Path
import tempfile
import unittest

from validate_storyboard import validate


class StoryboardContractTests(unittest.TestCase):
    def setUp(self):
        self.document = json.loads((Path(__file__).parents[1] / "references/storyboard.example.json").read_text())

    def test_planning_does_not_claim_planned_files_exist(self):
        with tempfile.TemporaryDirectory() as directory:
            self.assertEqual(validate(self.document, directory), [])
            self.document["referenceFrames"][0]["state"] = "ready"
            self.assertTrue(any("not a file" in error for error in validate(self.document, directory)))

    def test_rejects_gaps_and_overlaps(self):
        for start in (0.5, 2):
            with self.subTest(start=start):
                altered = copy.deepcopy(self.document)
                altered["chapters"][1]["start"] = start
                self.assertTrue(any("gap or overlap" in error for error in validate(altered)))

    def test_continuity_requires_shared_boundary_or_documented_cut(self):
        chapter = self.document["chapters"][1]
        chapter["from"] = "garden"
        self.assertTrue(any("boundary continuity" in error for error in validate(self.document)))
        chapter["cut"] = True
        self.assertTrue(any("cutReason" in error for error in validate(self.document)))
        chapter["cutReason"] = "Approved editorial cut"
        self.assertEqual(validate(self.document), [])

    def test_rejects_duplicate_ids_and_unknown_references(self):
        self.document["referenceFrames"].append(copy.deepcopy(self.document["referenceFrames"][0]))
        self.document["chapters"][1]["id"] = "entry-hold"
        self.document["chapters"][1]["to"] = "unknown"
        errors = validate(self.document)
        self.assertTrue(any("Duplicate reference" in error for error in errors))
        self.assertTrue(any("Duplicate chapter" in error for error in errors))
        self.assertTrue(any("unknown frame" in error for error in errors))

    def test_workspace_escape_and_absolute_paths_are_refused(self):
        for source in ("../secret.png", "images/../../secret.png", "C:\\secret.png", "/secret.png", "\\\\host\\share\\secret.png", "https://example.com/asset.png"):
            with self.subTest(path=source):
                self.document["referenceFrames"][0]["path"] = source
                self.assertTrue(any("workspace" in error for error in validate(self.document)))

    def test_final_timeline_must_be_finite(self):
        for end in (float("inf"), float("nan"), False, "Infinity"):
            with self.subTest(end=end):
                self.document["chapters"][-1]["end"] = end
                self.assertTrue(any("finite" in error for error in validate(self.document)))

    def test_validator_does_not_mutate_contract(self):
        original = copy.deepcopy(self.document)
        self.assertEqual(validate(self.document), [])
        self.assertEqual(self.document, original)


if __name__ == "__main__":
    unittest.main()
