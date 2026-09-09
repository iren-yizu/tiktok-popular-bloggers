import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from PIL import Image

from automation.candidate_analysis.base_client import CandidateBaseClient
from automation.candidate_analysis.cover import upload_cover_to_base
from automation.candidate_analysis.runner import ANALYZING_STATUS, RETRY_STATUS, prepare_batch
from tests.test_candidate_runner import FakeBase, record


class AttachmentRunner:
    def __init__(self):
        self.jpeg_headers = []
        self.tokens = []
        self.changes_tokens = True
        self.fields = {"分析状态": "待分析（已入选未处理）", "分析说明": None}

    def __call__(self, argv, **options):
        if "+record-upload-attachment" in argv:
            staged_path = Path(options["cwd"]) / argv[argv.index("--file") + 1]
            self.jpeg_headers.append(staged_path.read_bytes()[:2])
            if self.changes_tokens:
                self.tokens.append(f"cover-token-{len(self.tokens) + 1}")
        if "+record-batch-update" in argv:
            reference = argv[argv.index("--json") + 1]
            payload = json.loads((Path(options["cwd"]) / reference[1:]).read_text(encoding="utf-8"))
            self.fields.update(payload["update_records"]["recA"])
        if "+record-get" in argv:
            fields = [argv[index + 1] for index, value in enumerate(argv) if value == "--field-id"]
            values = [([{"file_token": token} for token in self.tokens]
                       if field == "首帧截图" else self.fields.get(field)) for field in fields]
            body = {"ok": True, "data": {"data": [values], "record_id_list": ["recA"]}}
        else:
            body = {"ok": True, "data": {}}
        return subprocess.CompletedProcess(argv, 0, json.dumps(body, ensure_ascii=False), "")


class CandidateCoverIntegrationTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name).resolve()
        self.runner = AttachmentRunner()
        self.base = CandidateBaseClient(
            "basetoken", "tblA", {"recA"}, self.runner,
            project_root=self.root, lark_executable="lark-cli",
        )

    def tearDown(self):
        self.directory.cleanup()

    def download_png(self, _url, destination):
        destination = Path(destination).resolve()
        self.assertTrue(destination.is_relative_to(Path(tempfile.gettempdir()).resolve()))
        self.assertFalse(destination.is_relative_to(self.root))
        Image.new("RGB", (2, 2), "red").save(destination, format="PNG")

    def test_real_cover_pipeline_reencodes_uploads_and_verifies_before_prepare_success(self):
        result = prepare_batch(
            {"records": [record()]}, self.base, transcribe=Mock(),
            upload_cover=lambda record_id, url: upload_cover_to_base(
                self.base, record_id, url, download=self.download_png
            ),
        )

        self.assertEqual(self.runner.jpeg_headers, [b"\xff\xd8"])
        self.assertEqual(result["candidates"][0]["final_status"], ANALYZING_STATUS)

    def test_prepare_default_uses_base_cover_adapter(self):
        base = FakeBase({"recA"})
        with patch(
            "automation.candidate_analysis.runner.upload_cover_to_base",
            return_value=True,
        ) as adapter:
            prepare_batch(
                {"records": [record()]}, base,
                transcribe=Mock(), upload_cover=None,
            )
        adapter.assert_called_once_with(base, "recA", record()["coverUrl"])

    def test_default_cover_download_uses_system_temp_then_project_upload_copy(self):
        download_destinations = []
        def default_download(_url, destination):
            destination = Path(destination).resolve()
            download_destinations.append(destination)
            self.assertFalse(destination.is_relative_to(self.root))
            Image.new("RGB", (2, 2), "blue").save(destination, format="PNG")
        with patch(
            "automation.candidate_analysis.cover.download_http_file",
            side_effect=default_download,
        ):
            self.assertTrue(upload_cover_to_base(
                self.base, "recA", "https://media.example/cover.png",
            ))
        self.assertEqual(len(download_destinations), 1)
        self.assertEqual(self.runner.jpeg_headers, [b"\xff\xd8"])

    def test_falsey_upload_and_verify_mismatch_cannot_report_success(self):
        base = FakeBase({"recA"})
        falsey_upload = Mock()
        falsey_result = prepare_batch(
            {"records": [record()]}, base, transcribe=Mock(), upload_cover=falsey_upload,
        )
        self.assertEqual(falsey_upload.call_count, 2)
        self.assertEqual(falsey_result["candidates"][0]["final_status"], RETRY_STATUS)

        self.runner.changes_tokens = False
        mismatch_result = prepare_batch(
            {"records": [record()]}, self.base, transcribe=Mock(),
            upload_cover=lambda record_id, url: upload_cover_to_base(
                self.base, record_id, url, download=self.download_png
            ),
        )
        self.assertEqual(mismatch_result["candidates"][0]["final_status"], RETRY_STATUS)


if __name__ == "__main__":
    unittest.main()
