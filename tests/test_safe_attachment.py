import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from automation.candidate_analysis import safe_attachment


class SafeAttachmentTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name).resolve()
        self.source = self.root / "source.jpg"
        self.source.write_bytes(b"\xff\xd8original")

    def tearDown(self):
        self.directory.cleanup()

    def test_source_is_validated_and_copied_from_same_open_handle(self):
        replacement = self.root / "replacement.jpg"
        replacement.write_bytes(b"\xff\xd8replacement")
        original_open = safe_attachment._open_source_file

        def open_then_replace(path):
            opened_file = original_open(path)
            os.rename(self.source, self.root / "opened-original.jpg")
            os.rename(replacement, self.source)
            return opened_file

        with patch.object(safe_attachment, "_open_source_file", side_effect=open_then_replace):
            with safe_attachment.open_verified_source(self.root, "source.jpg") as source_file:
                self.assertEqual(source_file.read(), b"\xff\xd8original")
        self.assertEqual(self.source.read_bytes(), b"\xff\xd8replacement")

    @unittest.skipUnless(os.name == "nt", "Windows share-mode contract")
    def test_windows_staged_handle_allows_read_but_blocks_write_and_rename(self):
        with safe_attachment.open_verified_source(self.root, "source.jpg") as source_file:
            with safe_attachment.locked_staged_copy(self.root, source_file) as relative_path:
                staged_path = self.root / relative_path
                self.assertEqual(staged_path.read_bytes(), b"\xff\xd8original")
                with self.assertRaises(OSError):
                    staged_path.write_bytes(b"changed")
                replacement = self.root / "other.jpg"
                replacement.write_bytes(b"\xff\xd8other")
                with self.assertRaises(OSError):
                    os.replace(replacement, staged_path)
            self.assertFalse(staged_path.parent.exists())

    @unittest.skipUnless(os.name == "nt", "Windows handle ownership contract")
    def test_fdopen_failure_closes_transferred_descriptor(self):
        staged_directory = self.root / "fdopen-failure"
        staged_directory.mkdir()
        staged_path = staged_directory / "attachment.jpg"
        captured_descriptors = []
        actual_open_osfhandle = safe_attachment.msvcrt.open_osfhandle

        def capture_descriptor(handle, flags):
            descriptor = actual_open_osfhandle(handle, flags)
            captured_descriptors.append(descriptor)
            return descriptor

        expected_error = RuntimeError("fdopen failed")
        with patch.object(safe_attachment.msvcrt, "open_osfhandle", side_effect=capture_descriptor), patch.object(
            safe_attachment.os, "fdopen", side_effect=expected_error
        ), patch.object(safe_attachment.os, "close", wraps=os.close) as close_descriptor:
            with self.assertRaises(RuntimeError) as raised:
                safe_attachment._open_staged_file(staged_path)
        self.assertIs(raised.exception, expected_error)
        try:
            staged_path.unlink()
        finally:
            if not close_descriptor.called:
                os.close(captured_descriptors[0])
        close_descriptor.assert_called_once_with(captured_descriptors[0])
        staged_directory.rmdir()

    @unittest.skipUnless(os.name == "nt", "Windows handle ownership contract")
    def test_open_osfhandle_failure_closes_original_handle_only(self):
        staged_path = self.root / "open-osfhandle-failure.jpg"
        captured_handles = []
        expected_error = RuntimeError("open_osfhandle failed")

        def reject_handle(handle, _flags):
            captured_handles.append(handle)
            raise expected_error

        with patch.object(safe_attachment.msvcrt, "open_osfhandle", side_effect=reject_handle), patch.object(
            safe_attachment.os, "close", wraps=os.close
        ) as close_descriptor:
            with self.assertRaises(RuntimeError) as raised:
                safe_attachment._open_staged_file(staged_path)
        self.assertIs(raised.exception, expected_error)
        close_descriptor.assert_not_called()
        try:
            staged_path.unlink()
        finally:
            if staged_path.exists():
                safe_attachment.ctypes.WinDLL("kernel32").CloseHandle(captured_handles[0])

    def test_final_handle_path_outside_root_is_rejected(self):
        with tempfile.TemporaryDirectory() as outside_directory:
            outside = Path(outside_directory) / "outside.jpg"
            outside.write_bytes(b"\xff\xd8outside")
            with patch.object(safe_attachment, "_final_path", return_value=outside):
                with self.assertRaisesRegex(ValueError, "项目目录"):
                    with safe_attachment.open_verified_source(self.root, "source.jpg"):
                        self.fail("escaped handle yielded")


if __name__ == "__main__":
    unittest.main()
