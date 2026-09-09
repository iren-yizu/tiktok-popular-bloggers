import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

from automation.candidate_analysis.batch_files import write_prepared
from automation.candidate_analysis.safe_json import claimed_mapping, opened_mapping
from automation.candidate_analysis.safe_directory import locked_verified_directory
from tests.test_candidate_batch_files import BATCH_ID


class CandidateFileRaceTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name).resolve()

    def tearDown(self):
        self.directory.cleanup()

    @unittest.skipUnless(os.name == "nt", "Windows handle deletion contract")
    def test_claim_success_never_path_unlinks_a_replacement(self):
        parent = self.root / "results"
        parent.mkdir()
        fixed = parent / "recA.json"
        fixed.write_text("{}", encoding="utf-8")
        replacement = parent / "replacement.json"
        replacement.write_text('{"replacement":true}', encoding="utf-8")
        original_unlink = Path.unlink

        def replace_before_unlink(path, *args, **kwargs):
            if path.name.endswith("claimed.json"):
                os.replace(replacement, path)
            return original_unlink(path, *args, **kwargs)

        with patch("pathlib.Path.unlink", replace_before_unlink):
            with claimed_mapping(self.root, "results", "recA.json"):
                pass
        self.assertTrue(replacement.exists())
        self.assertFalse(fixed.exists())

    @unittest.skipUnless(os.name == "nt", "Windows handle deletion contract")
    def test_fixed_handle_blocks_replacement_until_delete_is_marked(self):
        parent = self.root / "results"
        parent.mkdir()
        fixed = parent / "recA.json"
        fixed.write_text("{}", encoding="utf-8")
        replacement = parent / "replacement.json"
        replacement.write_text('{"replacement":true}', encoding="utf-8")
        with claimed_mapping(self.root, "results", "recA.json"):
            self.assertTrue(fixed.is_file())
            with self.assertRaises(OSError):
                os.replace(replacement, fixed)
        self.assertTrue(replacement.exists())
        self.assertFalse(fixed.exists())
        self.assertFalse(any(parent.glob(".*.claimed.json")))

    @unittest.skipIf(os.name == "nt", "Windows keeps the fixed result locked")
    def test_claim_rejects_fixed_replacement_immediately_before_rename(self):
        parent = self.root / "results"
        parent.mkdir()
        fixed = parent / "recA.json"
        fixed.write_text('{"source":"original"}', encoding="utf-8")
        replacement = parent / "replacement.json"
        replacement.write_text('{"source":"replacement"}', encoding="utf-8")
        backup = parent / "original-backup.json"
        original_rename = os.rename
        attacked = []

        def replace_before_claim(source, destination):
            if Path(source) == fixed and str(destination).endswith("claimed.json"):
                attacked.append(True)
                original_rename(fixed, backup)
                original_rename(replacement, fixed)
            return original_rename(source, destination)

        with patch("automation.candidate_analysis.safe_json.os.rename", replace_before_claim):
            with self.assertRaisesRegex(ValueError, "身份"):
                with claimed_mapping(self.root, "results", "recA.json"):
                    self.fail("replacement must never be consumed")
        self.assertEqual(attacked, [True])
        self.assertEqual(json.loads(backup.read_text(encoding="utf-8"))["source"], "original")
        self.assertEqual(json.loads(fixed.read_text(encoding="utf-8"))["source"], "replacement")
        self.assertFalse(any(parent.glob(".*.claimed.json")))

    @unittest.skipUnless(os.name == "nt", "Windows directory lock contract")
    def test_prepared_parent_cannot_move_during_atomic_write(self):
        safe = {"candidates": [], "skipped_record_ids": ["recA"]}
        original_mkstemp = tempfile.mkstemp
        rename_succeeded = []

        def attack_parent(*args, **kwargs):
            parent = Path(kwargs["dir"])
            try:
                os.rename(parent, self.root / "moved-out")
            except OSError:
                rename_succeeded.append(False)
            else:
                rename_succeeded.append(True)
            return original_mkstemp(*args, **kwargs)

        with patch("automation.candidate_analysis.batch_files.tempfile.mkstemp", attack_parent):
            target = write_prepared(self.root, BATCH_ID, safe)
        self.assertEqual(rename_succeeded, [False])
        self.assertTrue(target.is_file())
        self.assertTrue(target.resolve().is_relative_to(self.root))

    @unittest.skipUnless(os.name == "nt", "Windows handle close contract")
    def test_close_handle_failure_is_reported(self):
        from automation.candidate_analysis.safe_directory import _close_windows_handle
        library = MagicMock()
        library.CloseHandle.return_value = 0
        with patch("ctypes.WinDLL", return_value=library), patch(
            "ctypes.get_last_error", return_value=5,
        ):
            with self.assertRaises(OSError):
                _close_windows_handle(123)

    @unittest.skipUnless(os.name == "nt", "Windows handle close contract")
    def test_directory_close_failure_does_not_mask_body_error(self):
        from automation.candidate_analysis import safe_directory
        folder = self.root / "locked"
        folder.mkdir()
        original_close = safe_directory._close_windows_handle

        def close_then_fail(handle):
            original_close(handle)
            raise OSError("close failure")

        with patch(
            "automation.candidate_analysis.safe_directory._close_windows_handle",
            side_effect=close_then_fail,
        ):
            with self.assertRaisesRegex(RuntimeError, "body failure") as raised:
                with locked_verified_directory(self.root, folder):
                    raise RuntimeError("body failure")
        self.assertTrue(any("CloseHandle" in note for note in raised.exception.__notes__))

    def test_opened_mapping_does_not_translate_body_oserror(self):
        folder = self.root / "state"
        folder.mkdir()
        (folder / "value.json").write_text(json.dumps({"ok": True}), encoding="utf-8")
        with self.assertRaisesRegex(OSError, "body failure"):
            with opened_mapping(self.root, "state", "value.json"):
                raise OSError("body failure")


if __name__ == "__main__":
    unittest.main()
