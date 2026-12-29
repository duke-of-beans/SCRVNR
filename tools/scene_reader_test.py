import io
import json
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).parent))

import scene_reader  # noqa: E402


SAMPLE = """\
# SCRVNR

SCENE 7 - TEST ROOM

INT. TEST ROOM - DAY

MARA: Read it the way **you** wrote it.

> The dotted line is the seam.
"""


class CleanSceneTextTests(unittest.TestCase):
    def test_drops_slug_heading_and_speaker_cue(self):
        text = scene_reader.clean_scene_text(SAMPLE)
        self.assertEqual(
            text,
            "Read it the way you wrote it.\n\nThe dotted line is the seam.",
        )

    def test_keeps_dialogue_and_collapses_blank_runs(self):
        text = scene_reader.clean_scene_text("A\n\n\n\nB\n")
        self.assertEqual(text, "A\n\nB")

    def test_counts_words(self):
        self.assertEqual(scene_reader.word_count("one two three's four"), 4)


class WavTests(unittest.TestCase):
    def test_write_wav_round_trips(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "tone.wav"
            scene_reader.write_wav(path, [0, 1000, -1000, 32767, -32768], 8000)
            self.assertTrue(path.exists())
            info = scene_reader.wav_info(path)
            self.assertEqual(info["sample_rate"], 8000)
            self.assertEqual(info["frames"], 5)
            self.assertAlmostEqual(info["duration_seconds"], 0.001)

    def test_sha256_is_stable(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "a.txt"
            path.write_text("scene", encoding="utf-8")
            self.assertEqual(scene_reader.sha256_file(path), scene_reader.sha256_file(path))


class RenderTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)
        self.scene = self.dir / "scene-28.txt"
        self.scene.write_text(SAMPLE, encoding="utf-8")

    def tearDown(self):
        self.tmp.cleanup()

    def test_mock_render_writes_audio_and_sidecar(self):
        out = self.dir / "scene-28.wav"
        metadata = scene_reader.render(self.scene, out, engine="mock")

        self.assertTrue(out.exists())
        self.assertTrue(out.with_suffix(".wav.json").exists())
        self.assertEqual(metadata["engine"], "mock")
        self.assertEqual(metadata["words"], 13)
        self.assertGreater(metadata["duration_seconds"], 0)
        self.assertEqual(metadata["attempts"], [])

        sidecar = json.loads(out.with_suffix(".wav.json").read_text(encoding="utf-8"))
        self.assertEqual(sidecar["sha256"], metadata["sha256"])

    def test_missing_reference_fails_with_install_hint(self):
        with self.assertRaises(scene_reader.EngineUnavailable) as caught:
            scene_reader.render(self.scene, self.dir / "x.wav", engine="neutts")
        self.assertIn("--ref-audio", str(caught.exception))

    def test_auto_falls_through_to_next_engine(self):
        out = self.dir / "fallback.wav"
        with mock.patch.object(scene_reader, "detect_engines", return_value=["neutts", "mock"]):
            metadata = scene_reader.render(self.scene, out, engine="auto")

        self.assertEqual(metadata["engine"], "mock")
        self.assertEqual(metadata["attempts"][0]["engine"], "neutts")
        self.assertTrue(out.exists())

    def test_no_fallback_raises_on_first_failure(self):
        with self.assertRaises(scene_reader.EngineUnavailable):
            scene_reader.render(
                self.scene, self.dir / "x.wav", engine="neutts", allow_fallback=False
            )

    def test_no_engine_available_raises(self):
        with mock.patch.object(scene_reader, "detect_engines", return_value=[]):
            with self.assertRaises(scene_reader.EngineUnavailable):
                scene_reader.render(self.scene, self.dir / "x.wav", engine="auto")

    def test_empty_scene_raises(self):
        empty = self.dir / "empty.txt"
        empty.write_text("# heading\nSCENE 1\n", encoding="utf-8")
        with self.assertRaises(scene_reader.SynthesisError):
            scene_reader.render(empty, self.dir / "x.wav", engine="mock")


class PiperTests(unittest.TestCase):
    def test_voice_download_failure_is_reported(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "x.wav"
            failure = subprocess.CalledProcessError(1, ["piper"], stderr=b"boom")
            with mock.patch.object(scene_reader.importlib.util, "find_spec", return_value=object()), \
                    mock.patch.object(scene_reader.subprocess, "run", side_effect=failure):
                with self.assertRaises(scene_reader.SynthesisError) as caught:
                    scene_reader.synthesize_piper(
                        "hello", out, piper_model="en_US-lessac-medium", download=True
                    )
            self.assertIn("piper voice download failed", str(caught.exception))
            self.assertIn("boom", str(caught.exception))


class CliTests(unittest.TestCase):
    def test_dry_run_prints_cleaned_text(self):
        with tempfile.TemporaryDirectory() as tmp:
            scene = Path(tmp) / "scene.txt"
            scene.write_text(SAMPLE, encoding="utf-8")
            buffer = io.StringIO()
            with redirect_stdout(buffer):
                code = scene_reader.main([str(scene), "--dry-run"])
            self.assertEqual(code, 0)
            plan = json.loads(buffer.getvalue())
            self.assertEqual(plan["words"], 13)
            self.assertIn("Read it the way you wrote it.", plan["text"])

    def test_missing_scene_returns_2(self):
        code = scene_reader.main(["/nope/scene.txt", "--dry-run"])
        self.assertEqual(code, 2)

    def test_list_engines_runs(self):
        buffer = io.StringIO()
        with redirect_stdout(buffer):
            code = scene_reader.main(["--list-engines"])
        self.assertEqual(code, 0)
        self.assertTrue(buffer.getvalue().strip())


if __name__ == "__main__":
    unittest.main()
