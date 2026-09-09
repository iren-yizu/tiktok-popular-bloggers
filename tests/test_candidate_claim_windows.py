import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from automation.candidate_analysis.safe_json import claimed_mapping


ATTACK_FIXED_FILE = """
import os
import sys

blocked = []
try:
    with open(sys.argv[1], "wb"):
        pass
except OSError:
    blocked.append("open")
try:
    os.unlink(sys.argv[1])
except OSError:
    blocked.append("unlink")
try:
    os.replace(sys.argv[2], sys.argv[1])
except OSError:
    blocked.append("replace")
print(",".join(blocked))
"""


@unittest.skipUnless(os.name == "nt", "Windows handle claim contract")
class CandidateWindowsClaimTests(unittest.TestCase):
    def test_fixed_handle_blocks_concurrent_writer_and_replacement(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            results = root / "results"
            results.mkdir()
            fixed = results / "recA.json"
            fixed.write_text('{"source":"original"}', encoding="utf-8")
            replacement = results / "replacement.json"
            replacement.write_text('{"source":"replacement"}', encoding="utf-8")

            with claimed_mapping(root, "results", "recA.json") as value:
                self.assertTrue(fixed.is_file())
                attack = subprocess.run(
                    [sys.executable, "-c", ATTACK_FIXED_FILE, str(fixed), str(replacement)],
                    check=True,
                    capture_output=True,
                    text=True,
                )
                self.assertEqual(attack.stdout.strip(), "open,unlink,replace")
                self.assertEqual(value, {"source": "original"})

            self.assertFalse(fixed.exists())
            self.assertTrue(replacement.exists())
            self.assertFalse(any(results.glob(".*.claimed.json")))

    def test_failure_keeps_fixed_original_without_restore(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            results = root / "results"
            results.mkdir()
            fixed = results / "recA.json"
            fixed.write_text('{"source":"original"}', encoding="utf-8")

            with self.assertRaisesRegex(RuntimeError, "complete failed"):
                with claimed_mapping(root, "results", "recA.json"):
                    self.assertTrue(fixed.is_file())
                    raise RuntimeError("complete failed")

            self.assertEqual(
                json.loads(fixed.read_text(encoding="utf-8")),
                {"source": "original"},
            )
            self.assertFalse(any(results.glob(".*.claimed.json")))


if __name__ == "__main__":
    unittest.main()
