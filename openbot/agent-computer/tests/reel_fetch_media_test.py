import importlib.util
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "reel_fetch_media", Path(__file__).resolve().parents[1] / "src" / "reel-fetch-media.py"
)
media = importlib.util.module_from_spec(spec)
spec.loader.exec_module(media)
JOB = "00000000-0000-4000-9000-000000000010"
OTHER = "00000000-0000-4000-9000-000000000020"
DAY = "2026-11-29"


def receipt(job=JOB, status="completed", origin=media.ORIGIN):
    return {"jobs": [{
        "job_id": job, "status": status, "result_url": f"https://{origin}/fixture?access=hidden",
    }]}


class ReelFetchMediaTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)

    def test_validates_completed_job_and_fixed_destination_before_network(self):
        with patch.object(media, "fetch") as fetch:
            for value in (receipt(OTHER), receipt(status="processing"),
                          receipt(origin=f"{media.ORIGIN}.example.org"),
                          receipt(origin=f"{media.ORIGIN}@example.org")):
                with self.assertRaises(ValueError):
                    media.save(self.root, DAY, JOB, value)
            with self.assertRaises(ValueError):
                media.save(self.root, DAY, JOB, receipt(), take=0)
            (self.root / "Reels").symlink_to("/tmp", target_is_directory=True)
            with self.assertRaises(ValueError):
                media.save(self.root, DAY, JOB, receipt())
            fetch.assert_not_called()

    def test_reuses_original_and_refuses_cross_job_or_altered_files(self):
        def fetch(_url, target):
            target.write_bytes(b"audio fixture")

        with patch.object(media, "fetch", side_effect=fetch) as send, patch.object(media, "inspect", return_value=59):
            first = media.save(self.root, DAY, JOB, receipt())
            replay = media.save(self.root, DAY, JOB, receipt())
            target = self.root / first["path"]
            self.assertEqual(first["sha256"], replay["sha256"])
            self.assertTrue(replay["reused"])
            self.assertNotIn("access", str(replay))
            self.assertEqual(1, send.call_count)
            with self.assertRaises(ValueError):
                media.save(self.root, DAY, OTHER, receipt(OTHER))
            target.write_bytes(b"replaced")
            with self.assertRaises(ValueError):
                media.save(self.root, DAY, JOB, receipt())
            self.assertEqual(b"replaced", target.read_bytes())
            self.assertEqual(1, send.call_count)

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg is not installed")
    def test_checks_real_audio_and_video_bytes(self):
        originals = [self.root / "fixture.mp3", self.root / "fixture.mp4"]
        base = ["ffmpeg", "-hide_banner", "-v", "error"]
        subprocess.run(base + ["-f", "lavfi", "-i", "sine=frequency=440:duration=55", str(originals[0])], check=True)
        subprocess.run(base + [
            "-f", "lavfi", "-i", "color=blue:size=64x64:rate=4:duration=3",
            "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
            "-c:v", "libx264", "-c:a", "aac", str(originals[1]),
        ], check=True)
        for original, take in zip(originals, [None, 1]):
            with patch.object(media, "fetch", side_effect=lambda _url, target: shutil.copyfile(original, target)):
                result = media.save(self.root, DAY, JOB, receipt(), take)
            self.assertEqual(original.read_bytes(), (self.root / result["path"]).read_bytes())
            self.assertGreater(result["seconds"], 0)


if __name__ == "__main__":
    unittest.main()
