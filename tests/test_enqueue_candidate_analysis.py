import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path

from automation.enqueue_candidate_analysis import enqueue


BATCH = "55555555-5555-4555-8555-555555555555"
PROJECT = Path(__file__).resolve().parents[1]
JOB = {
    "batchId": BATCH, "baseToken": "baseid", "tableId": "tblA",
    "records": [{"recordId": "recA", "rawTags": [], "videoTags": "#x"}],
}


class EnqueueCandidateAnalysisTests(unittest.TestCase):
    def test_enqueue_creates_once_and_spawns_sanitized_hidden_dispatcher(self):
        calls = []
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            path = enqueue(
                root, PROJECT, JOB,
                spawn=lambda *args, **kwargs: calls.append((args, kwargs)) or object(),
            )
            self.assertEqual(json.loads(path.read_text(encoding="utf-8")), JOB)
        argv, options = calls[0]
        self.assertNotIn("baseid", repr((argv, options)))
        self.assertFalse(options["shell"])
        self.assertTrue(options["close_fds"])
        self.assertEqual(options["stdin"], subprocess.DEVNULL)
        self.assertNotIn("TIKHUB_API_TOKEN", options["env"])
        self.assertLessEqual(set(options["env"]), {
            "PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "APPDATA",
            "LOCALAPPDATA", "PROGRAMDATA", "COMSPEC",
        })

    def test_duplicate_batch_never_overwrites_or_spawns_again(self):
        calls = []
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            spawn = lambda *args, **kwargs: calls.append((args, kwargs)) or object()
            queued = enqueue(root, PROJECT, JOB, spawn=spawn)
            original = queued.read_bytes()
            with self.assertRaises(FileExistsError):
                enqueue(root, PROJECT, {**JOB, "tableId": "tblChanged"}, spawn=spawn)
            self.assertEqual(queued.read_bytes(), original)
        self.assertEqual(len(calls), 1)

    def test_reparse_queue_directory_is_rejected_before_spawn(self):
        calls = []
        with tempfile.TemporaryDirectory() as directory, tempfile.TemporaryDirectory() as outside:
            root = Path(directory).resolve()
            parent = root / "state/candidate-analysis"
            parent.mkdir(parents=True)
            try:
                os.symlink(outside, parent / "queue", target_is_directory=True)
            except OSError as error:
                self.skipTest(f"symlink unavailable: {error}")
            with self.assertRaisesRegex(ValueError, "symlink"):
                enqueue(
                    root, PROJECT, JOB,
                    spawn=lambda *args, **kwargs: calls.append((args, kwargs)),
                )
        self.assertEqual(calls, [])


if __name__ == "__main__":
    unittest.main()
