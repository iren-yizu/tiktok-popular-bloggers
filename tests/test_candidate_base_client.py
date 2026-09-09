import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from automation.candidate_analysis.base_client import CandidateBaseClient


TOKEN = "secretbasetoken"


class FakeRunner:
    def __init__(self, *responses):
        self.responses = list(responses)
        self.calls = []
        self.payloads = []

    def __call__(self, argv, **kwargs):
        self.calls.append((list(argv), kwargs))
        if "--json" in argv and argv[argv.index("--json") + 1].startswith("@"):
            path = Path(kwargs["cwd"]) / argv[argv.index("--json") + 1][1:]
            self.payloads.append(json.loads(path.read_text(encoding="utf-8")))
        response = self.responses.pop(0) if self.responses else {"ok": True, "data": {}}
        if isinstance(response, subprocess.CompletedProcess):
            return response
        return subprocess.CompletedProcess(argv, 0, json.dumps(response, ensure_ascii=False), "")


def completed(returncode=0, stdout="", stderr=""):
    return subprocess.CompletedProcess(["fake"], returncode, stdout, stderr)


class CandidateBaseClientTests(unittest.TestCase):
    def setUp(self):
        self.temporary_directory = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary_directory.name).resolve()
        (self.root / "assets").mkdir()
        (self.root / "assets" / "cover.jpg").write_bytes(b"\xff\xd8jpeg")
        self.fake = FakeRunner()
        self.client = CandidateBaseClient(
            TOKEN, "tblTqGv6ROs7NhgN", {"recA"}, self.fake,
            project_root=self.root, lark_executable="lark-cli",
        )

    def tearDown(self):
        self.temporary_directory.cleanup()

    def test_constructor_validates_boundaries_and_copies_allowlist(self):
        invalid_arguments = [
            ("", "tblA", {"recA"}),
            ("token", "table-A", {"recA"}),
            ("token", "tblA", set()),
            ("token", "tblA", {"rec-bad"}),
        ]
        for token, table_id, record_ids in invalid_arguments:
            with self.subTest(token=token, table_id=table_id, record_ids=record_ids):
                with self.assertRaises(ValueError):
                    CandidateBaseClient(token, table_id, record_ids, self.fake, self.root, "lark-cli")

        mutable_ids = {"recA"}
        client = CandidateBaseClient(TOKEN, "tblA", mutable_ids, self.fake, self.root, "lark-cli")
        mutable_ids.add("recB")
        with self.assertRaisesRegex(ValueError, "记录 'recB' 不在本批 allowlist"):
            client.require_allowed("recB")
        self.assertNotIn(TOKEN, repr(client))

    def test_allowlist_blocks_every_operation_before_runner(self):
        operations = [
            lambda: self.client.get_record("recB", ["分析状态"]),
            lambda: self.client.analysis_status("recB"),
            lambda: self.client.update_fields("recB", {"分析状态": "分析中"}),
            lambda: self.client.upload_attachment("recB", "首帧截图", "assets/cover.jpg"),
            lambda: self.client.verify_fields("recB", {"分析状态": "分析中"}),
        ]
        for operation in operations:
            with self.subTest(operation=operation):
                with self.assertRaisesRegex(ValueError, "记录 'recB' 不在本批 allowlist"):
                    operation()
        self.assertEqual(self.fake.calls, [])

    def test_update_fields_uses_exact_payload_and_keeps_null(self):
        self.client.update_fields("recA", {"分析状态": "分析中", "分析说明": None})

        argv, options = self.fake.calls[0]
        self.assertEqual(argv[:3], ["lark-cli", "base", "+record-batch-update"])
        self.assertEqual(argv[3:9], ["--as", "user", "--base-token", TOKEN, "--table-id", "tblTqGv6ROs7NhgN"])
        self.assertEqual(self.fake.payloads[0], {
            "update_records": {"recA": {"分析状态": "分析中", "分析说明": None}}
        })
        self.assertEqual(argv[9], "--json")
        self.assertTrue(argv[10].startswith("@"))
        self.assertEqual(options, {
            "cwd": self.root, "capture_output": True, "text": True,
            "shell": False, "check": False,
        })

    def test_update_rejects_empty_invalid_and_protected_fields(self):
        for fields, message in [
            ({}, "非空 mapping"),
            ({"": "x"}, "字段名"),
            ({"播放量显示": "x"}, "公式字段"),
            ({"首帧截图": []}, "附件字段"),
        ]:
            with self.subTest(fields=fields):
                with self.assertRaisesRegex(ValueError, message):
                    self.client.update_fields("recA", fields)
        self.assertEqual(self.fake.calls, [])

    def test_upload_attachment_uses_field_id_and_relative_file(self):
        self.client.upload_attachment("recA", "首帧截图", "assets/cover.jpg")

        argv, options = self.fake.calls[0]
        self.assertEqual(argv[:-2], [
            "lark-cli", "base", "+record-upload-attachment", "--as", "user",
            "--base-token", TOKEN, "--table-id", "tblTqGv6ROs7NhgN",
            "--record-id", "recA", "--field-id", "首帧截图",
        ])
        self.assertEqual(argv[-2], "--file")
        self.assertNotEqual(argv[-1], str(Path("assets") / "cover.jpg"))
        self.assertEqual(Path(argv[-1]).suffix, ".jpg")
        self.assertFalse((self.root / argv[-1]).exists())
        self.assertEqual(options["cwd"], self.root)

    def test_upload_rejects_wrong_field_and_unsafe_paths(self):
        with tempfile.TemporaryDirectory() as outside_directory:
            outside = Path(outside_directory) / "outside-cover.jpg"
            outside.write_bytes(b"outside")
            cases = [
                ("其他附件", "assets/cover.jpg", "只允许"),
                ("首帧截图", str((self.root / "assets/cover.jpg").resolve()), "相对路径"),
                ("首帧截图", "../outside-cover.jpg", "\.\."),
                ("首帧截图", "assets/missing.jpg", "不存在"),
                ("首帧截图", "assets", "普通文件"),
            ]
            for field_name, file_path, message in cases:
                with self.subTest(file_path=file_path):
                    with self.assertRaisesRegex(ValueError, message):
                        self.client.upload_attachment("recA", field_name, file_path)

            with patch(
                "automation.candidate_analysis.safe_attachment._open_source_file",
                side_effect=lambda _path: outside.open("rb"),
            ):
                with self.assertRaisesRegex(ValueError, "项目目录"):
                    self.client.upload_attachment("recA", "首帧截图", "link.jpg")
        self.assertEqual(self.fake.calls, [])

    def test_command_failures_are_specific_and_redact_token(self):
        responses = [
            completed(2, stderr=f"denied {TOKEN}"),
            completed(0, stdout="not-json"),
            completed(0, stdout=json.dumps({"ok": False, "error": TOKEN})),
        ]
        for response, message in zip(responses, ["退出码 2", "JSON", "ok"]):
            client = CandidateBaseClient(TOKEN, "tblA", {"recA"}, FakeRunner(response), self.root, "lark-cli")
            with self.assertRaisesRegex(RuntimeError, message) as raised:
                client.get_record("recA", ["分析状态"])
            self.assertNotIn(TOKEN, str(raised.exception))

    def test_get_record_analysis_status_and_verification(self):
        response = {"ok": True, "data": {"data": [["中文", [{"file_token": "f1"}]]], "record_id_list": ["recA"]}}
        status_response = {"ok": True, "data": {"data": [[{"value": "分析中"}]], "record_id_list": ["recA"]}}
        fake = FakeRunner(response, status_response, response)
        client = CandidateBaseClient(TOKEN, "tblA", {"recA"}, fake, self.root, "lark-cli")

        self.assertEqual(client.get_record("recA", ["标题翻译", "首帧截图"]), {
            "标题翻译": "中文", "首帧截图": [{"file_token": "f1"}],
        })
        self.assertEqual(client.analysis_status("recA"), "分析中")
        client.verify_fields("recA", {"标题翻译": "中文", "首帧截图": True})
        first_argv = fake.calls[0][0]
        self.assertEqual(first_argv[-6:], ["--field-id", "标题翻译", "--field-id", "首帧截图", "--format", "json"])
        for argv, _ in fake.calls:
            self.assertIn(["--as", "user"], [argv[index:index + 2] for index in range(len(argv) - 1)])
            self.assertNotIn("api.tikhub.io", " ".join(argv))

    def test_analysis_status_and_verify_fail_fast_on_bad_readback(self):
        bad_status = {"ok": True, "data": {"data": [[["a", "b"]]], "record_id_list": ["recA"]}}
        mismatch = {"ok": True, "data": {"data": [["实际", []]], "record_id_list": ["recA"]}}
        client = CandidateBaseClient(TOKEN, "tblA", {"recA"}, FakeRunner(bad_status, mismatch), self.root, "lark-cli")
        with self.assertRaisesRegex(ValueError, "分析状态"):
            client.analysis_status("recA")
        with self.assertRaisesRegex(ValueError, "recA.*标题翻译.*期望.*中文.*实际"):
            client.verify_fields("recA", {"标题翻译": "中文", "首帧截图": True})

        malformed = {"ok": True, "data": {"data": [["only-one"]], "record_id_list": ["recA"]}}
        malformed_client = CandidateBaseClient(TOKEN, "tblA", {"recA"}, FakeRunner(malformed), self.root, "lark-cli")
        with self.assertRaisesRegex(RuntimeError, "列数"):
            malformed_client.get_record("recA", ["标题翻译", "字幕翻译"])
        for field_ids in ([], [""]):
            with self.assertRaisesRegex(ValueError, "field_ids"):
                malformed_client.get_record("recA", field_ids)


if __name__ == "__main__":
    unittest.main()
