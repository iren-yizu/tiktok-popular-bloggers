import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from automation.candidate_analysis.base_client import CandidateBaseClient
from automation.candidate_analysis.cover import upload_cover_to_base


def record_response(value):
    body = {"ok": True, "data": {"data": [[value]], "record_id_list": ["recA"]}}
    return subprocess.CompletedProcess([], 0, json.dumps(body), "")


class TokenBase:
    def __init__(self, root, changes):
        self.project_root = root
        self.tokens = {"old"}
        self.changes = changes

    def attachment_tokens(self, _record_id):
        return frozenset(self.tokens)

    def upload_attachment(self, _record_id, _field, _path):
        if self.changes:
            self.tokens.add("new")


class CandidateAttachmentTokenTests(unittest.TestCase):
    def test_attachment_tokens_is_strict_and_returns_frozenset(self):
        valid = record_response([{"file_token": " old "}, {"file_token": "new"}])
        client = CandidateBaseClient(
            "token", "tblA", {"recA"}, lambda *_a, **_k: valid,
            project_root=Path.cwd(), lark_executable="lark-cli",
        )
        self.assertEqual(client.attachment_tokens("recA"), frozenset({"old", "new"}))
        for value in (None, {}, [{"file_token": ""}], [{"name": "x"}]):
            bad = CandidateBaseClient(
                "token", "tblA", {"recA"}, lambda *_a, value=value, **_k: record_response(value),
                project_root=Path.cwd(), lark_executable="lark-cli",
            )
            with self.subTest(value=value), self.assertRaises(ValueError):
                bad.attachment_tokens("recA")

    def test_cover_requires_a_new_token_from_this_upload(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            jpeg = root / "cover.jpg"
            jpeg.write_bytes(b"\xff\xd8jpeg")

            def invoke_upload(_url, upload, **_kwargs):
                return upload(jpeg)

            with patch("automation.candidate_analysis.cover.upload_cover_from_url", invoke_upload):
                with self.assertRaisesRegex(RuntimeError, "新增附件 token"):
                    upload_cover_to_base(TokenBase(root, False), "recA", "https://x")
                self.assertIs(
                    upload_cover_to_base(TokenBase(root, True), "recA", "https://x"), True,
                )


if __name__ == "__main__":
    unittest.main()
