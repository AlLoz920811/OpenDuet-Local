import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "reel_montage", Path(__file__).resolve().parents[1] / "src" / "reel-montage.py"
)
montage = importlib.util.module_from_spec(spec)
spec.loader.exec_module(montage)


class ReelMontageTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        (self.root / "voz.wav").write_bytes(b"master")
        (self.root / "video.mp4").write_bytes(b"clip")
        self.manifest = self.root / "plan.json"
        cuts = [0, 240, 540, 780, 1140, 1380, 1650, 1800]
        self.manifest.write_text(json.dumps({
            "date": "2026-11-29",
            "master": "voz.wav",
            "shots": [{"take": index, "video": "video.mp4", "audio": "voz.wav",
                       "start_frame": start, "end_frame": end}
                      for index, (start, end) in enumerate(zip(cuts, cuts[1:]), 1)],
        }))
        self.output = self.root / "reel.mp4"

    def render(self, _master, _shots, pending):
        pending.write_bytes(b"verified fixture")
        return [], 1.0

    def test_reads_back_the_same_verified_delivery_without_rendering_again(self):
        with patch.object(montage, "render", side_effect=self.render) as render:
            first = montage.montage(self.root, self.manifest, self.output)
            replay = montage.montage(self.root, self.manifest, self.output)
            self.assertFalse(first["reused"])
            self.assertTrue(replay["reused"])
            self.assertEqual(first["sha256"], replay["sha256"])
            self.assertEqual(1, render.call_count)
            (self.root / "voz.wav").write_bytes(b"changed")
            with self.assertRaisesRegex(ValueError, "otro conjunto"):
                montage.montage(self.root, self.manifest, self.output)
            self.assertEqual(b"verified fixture", self.output.read_bytes())
            self.assertEqual(1, render.call_count)

    def test_resumes_after_the_saved_receipt_before_publishing_the_output(self):
        hard_link = os.link

        def interrupted(source, destination):
            if destination == self.output:
                raise OSError("stop after receipt")
            return hard_link(source, destination)

        with patch.object(montage, "render", side_effect=self.render) as render:
            with patch.object(montage.os, "link", side_effect=interrupted):
                with self.assertRaisesRegex(OSError, "stop after receipt"):
                    montage.montage(self.root, self.manifest, self.output)
            self.assertFalse(self.output.exists())
            self.assertTrue(montage.montage(self.root, self.manifest, self.output)["reused"])
            self.assertEqual(b"verified fixture", self.output.read_bytes())
            self.assertEqual(1, render.call_count)

    def test_leaves_an_unrelated_existing_output_intact(self):
        self.output.write_bytes(b"unrelated existing reel")
        with patch.object(montage, "render") as render:
            with self.assertRaisesRegex(ValueError, "no tiene un recibo"):
                montage.montage(self.root, self.manifest, self.output)
            render.assert_not_called()
        self.assertEqual(b"unrelated existing reel", self.output.read_bytes())


if __name__ == "__main__":
    unittest.main()
