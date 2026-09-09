import json
import os
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from automation.candidate_analysis.base_client import CandidateBaseClient


TOKEN = "secretbasetoken"


class RecordingRunner:
    def __init__(self, response=None, returncode=0):
        self.response = response or {"ok": True, "data": {}}
        self.returncode = returncode
        self.calls = []

    def __call__(self, argv, **kwargs):
        self.calls.append((list(argv), kwargs))
        return subprocess.CompletedProcess(
            argv, self.returncode, json.dumps(self.response, ensure_ascii=False), "failed"
        )


class CandidateBaseClientSecurityTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name).resolve()
        self.source = self.root / "cover.jpg"
        self.source.write_bytes(b"\xff\xd8original-image")

    def tearDown(self):
        self.directory.cleanup()

    def client(self, runner, **overrides):
        arguments = {
            "base_token": TOKEN,
            "table_id": "tblA",
            "allowed_record_ids": {"recA"},
            "run_command": runner,
            "project_root": self.root,
            "lark_executable": "lark-cli",
        }
        arguments.update(overrides)
        return CandidateBaseClient(**arguments)

    def test_windows_default_runner_resolves_absolute_cmd_with_pathext(self):
        cli_path = self.root / "lark-cli.cmd"
        cli_path.write_text("@exit /b 0", encoding="utf-8")
        runner = RecordingRunner()
        environment = {"PATH": str(self.root), "PATHEXT": ".COM;.EXE;.BAT;.CMD"}
        with patch.dict(os.environ, environment), patch(
            "automation.candidate_analysis.base_client.platform.system", return_value="Windows"
        ), patch("automation.candidate_analysis.base_client.subprocess.run", runner):
            client = CandidateBaseClient(TOKEN, "tblA", {"recA"}, project_root=self.root)
            client.update_fields("recA", {"分析说明": None})
        self.assertEqual(runner.calls[0][0][0], str(cli_path.resolve()))
        self.assertFalse(runner.calls[0][1]["shell"])

    def test_system_runner_uses_timeout_and_minimal_environment(self):
        cli_path = self.root / "lark-cli.cmd"
        cli_path.write_text("@exit /b 0", encoding="utf-8")
        response = {
            "ok": True,
            "data": {"data": [["分析中"]], "record_id_list": ["recA"]},
        }
        runner = RecordingRunner(response)
        environment = {
            "PATH": str(self.root),
            "PATHEXT": ".COM;.EXE;.BAT;.CMD",
            "SYSTEMROOT": r"C:\Windows",
            "APPDATA": str(self.root / "appdata"),
            "USERPROFILE": str(self.root / "profile"),
            "TIKHUB_API_KEY": "must-not-leak",
            "HERMES_MODEL_API_KEY": "must-not-leak",
            "UNRELATED_TOKEN": "must-not-leak",
        }
        with patch.dict(os.environ, environment, clear=True), patch(
            "automation.candidate_analysis.base_client.platform.system", return_value="Windows"
        ), patch(
            "automation.candidate_analysis.base_client.shutil.which",
            return_value=str(cli_path),
        ), patch(
            "automation.candidate_analysis.base_client.subprocess.run", runner
        ):
            client = CandidateBaseClient(TOKEN, "tblA", {"recA"}, project_root=self.root)
            self.assertEqual(client.analysis_status("recA"), "分析中")

        options = runner.calls[0][1]
        self.assertEqual(options["timeout"], 120)
        self.assertEqual(options["env"]["PATH"], str(self.root))
        self.assertEqual(options["env"]["APPDATA"], str(self.root / "appdata"))
        self.assertNotIn("TIKHUB_API_KEY", options["env"])
        self.assertNotIn("HERMES_MODEL_API_KEY", options["env"])
        self.assertNotIn("UNRELATED_TOKEN", options["env"])

    def test_timeout_is_reported_without_base_token(self):
        cli_path = self.root / "lark-cli.cmd"
        cli_path.write_text("@exit /b 0", encoding="utf-8")

        def timeout_runner(argv, **_kwargs):
            raise subprocess.TimeoutExpired(argv, 120, stderr=f"late {TOKEN}")

        with patch(
            "automation.candidate_analysis.base_client.platform.system", return_value="Windows"
        ), patch(
            "automation.candidate_analysis.base_client.shutil.which",
            return_value=str(cli_path),
        ), patch(
            "automation.candidate_analysis.base_client.subprocess.run",
            timeout_runner,
        ):
            client = CandidateBaseClient(TOKEN, "tblA", {"recA"}, project_root=self.root)
            with self.assertRaisesRegex(RuntimeError, "读取记录失败.*120 秒.*超时") as raised:
                client.get_record("recA", ["分析状态"])
        self.assertNotIn(TOKEN, str(raised.exception))
        self.assertIsNone(raised.exception.__cause__)

    @unittest.skipUnless(os.name == "nt", "Windows 文件共享锁语义")
    def test_system_runner_locks_cmd_against_replacement_during_execution(self):
        cli_path = self.root / "lark-cli.cmd"
        cli_path.write_text("@exit /b 0", encoding="utf-8")
        replacement = self.root / "replacement.cmd"
        replacement.write_text("@exit /b 1", encoding="utf-8")
        replacement_blocked = []

        def replacing_runner(argv, **_kwargs):
            try:
                os.replace(replacement, cli_path)
            except OSError:
                replacement_blocked.append(True)
            return subprocess.CompletedProcess(argv, 0, '{"ok":true,"data":{}}', "")

        with patch(
            "automation.candidate_analysis.base_client.platform.system", return_value="Windows"
        ), patch(
            "automation.candidate_analysis.base_client.shutil.which",
            return_value=str(cli_path),
        ), patch(
            "automation.candidate_analysis.base_client.subprocess.run",
            replacing_runner,
        ):
            client = CandidateBaseClient(TOKEN, "tblA", {"recA"}, project_root=self.root)
            client.update_fields("recA", {"分析说明": None})
        self.assertEqual(replacement_blocked, [True])

    def test_default_runner_rejects_missing_or_bare_executable(self):
        with patch("automation.candidate_analysis.base_client.shutil.which", return_value=None), patch(
            "automation.candidate_analysis.base_client.platform.system", return_value="Windows"
        ):
            with self.assertRaisesRegex(RuntimeError, "lark-cli.cmd"):
                CandidateBaseClient(TOKEN, "tblA", {"recA"}, project_root=self.root)
        with self.assertRaisesRegex(ValueError, "绝对路径"):
            CandidateBaseClient(
                TOKEN, "tblA", {"recA"}, project_root=self.root,
                lark_executable="lark-cli",
            )

    def test_system_runner_rejects_absolute_other_executable(self):
        other_executable = self.root / "other.exe"
        other_executable.touch()
        with patch("automation.candidate_analysis.base_client.platform.system", return_value="Windows"), self.assertRaisesRegex(ValueError, "lark-cli.cmd"):
            CandidateBaseClient(TOKEN, "tblA", {"recA"}, project_root=self.root, lark_executable=str(other_executable))
    def test_explicit_subprocess_runner_rejects_relative_or_wrong_name(self):
        wrong_executable = self.root / "other.cmd"
        wrong_executable.touch()
        with patch("automation.candidate_analysis.base_client.platform.system", return_value="Windows"):
            for executable in ("lark-cli.cmd", str(wrong_executable), str(self.root / "missing" / "lark-cli.cmd")):
                with self.subTest(executable=executable), self.assertRaisesRegex(ValueError, "lark-cli.cmd"):
                    CandidateBaseClient(TOKEN, "tblA", {"recA"}, subprocess.run, self.root, executable)
    def test_mutations_reject_nonempty_ignored_fields_and_redact_token(self):
        ignored = {"ok": True, "data": {"ignored_fields": {"分析说明": f"readonly {TOKEN}"}}}
        client = self.client(RecordingRunner(ignored))
        with self.assertRaisesRegex(RuntimeError, "ignored_fields.*分析说明") as raised:
            client.update_fields("recA", {"分析说明": "x"})
        self.assertNotIn(TOKEN, str(raised.exception))

        upload_client = self.client(RecordingRunner({
            "ok": True, "data": {"ignored_fields": ["首帧截图"]},
        }))
        with self.assertRaisesRegex(RuntimeError, "ignored_fields.*首帧截图"):
            upload_client.upload_attachment("recA", "首帧截图", "cover.jpg")

    def test_verify_normalizes_wrapped_text_and_requires_valid_attachments(self):
        response = {
            "ok": True,
            "data": {
                "data": [[[{"text": "中文"}], {"name": "分析中"}, [{"file_token": "fileA"}]]],
                "record_id_list": ["recA"],
            },
        }
        client = self.client(RecordingRunner(response))
        client.verify_fields("recA", {
            "标题翻译": "中文", "分析状态": "分析中", "首帧截图": True,
        })

    def test_verify_rejects_invalid_attachment_expectations_and_values(self):
        for expected in ("uploaded", False, {}, 1):
            with self.subTest(expected=expected):
                client = self.client(RecordingRunner())
                with self.assertRaisesRegex(ValueError, "首帧截图.*True"):
                    client.verify_fields("recA", {"首帧截图": expected})
                self.assertEqual(client.run_command.calls, [])

        invalid_values = [[], {}, [{}], [{"file_token": ""}], [{"file_token": "f"}, "bad"]]
        for actual in invalid_values:
            with self.subTest(actual=actual):
                response = {"ok": True, "data": {"data": [[actual]], "record_id_list": ["recA"]}}
                client = self.client(RecordingRunner(response))
                with self.assertRaisesRegex(ValueError, "首帧截图.*期望 True.*实际"):
                    client.verify_fields("recA", {"首帧截图": True})

    def test_upload_stages_immutable_private_copy_and_cleans_it(self):
        observed = {}

        def inspect_staged_file(argv, **kwargs):
            staged = self.root / argv[argv.index("--file") + 1]
            observed["path"] = staged
            observed["before"] = staged.read_bytes()
            try:
                staged.write_bytes(b"changed")
            except OSError:
                observed["write_blocked"] = True
            replacement = self.root / "replacement.jpg"
            replacement.write_bytes(b"\xff\xd8replacement")
            try:
                os.replace(replacement, staged)
            except OSError:
                observed["rename_blocked"] = True
            observed["after"] = staged.read_bytes()
            return subprocess.CompletedProcess(argv, 0, '{"ok":true,"data":{}}', "")

        client = self.client(inspect_staged_file)
        client.upload_attachment("recA", "首帧截图", "cover.jpg")
        self.assertEqual(observed["before"], b"\xff\xd8original-image")
        self.assertEqual(observed["after"], b"\xff\xd8original-image")
        self.assertTrue(observed.get("write_blocked"))
        self.assertTrue(observed.get("rename_blocked"))
        self.assertEqual(observed["path"].suffix, ".jpg")
        self.assertNotEqual(observed["path"], self.source)
        self.assertFalse(observed["path"].exists())
        self.assertFalse(observed["path"].parent.exists())

    def test_upload_rejects_open_handle_resolved_outside_project(self):
        with tempfile.TemporaryDirectory() as outside_directory:
            outside = Path(outside_directory) / "swapped.jpg"
            outside.write_bytes(b"\xff\xd8swapped-image")
            runner = RecordingRunner()

            with patch(
                "automation.candidate_analysis.safe_attachment._open_source_file",
                side_effect=lambda _path: outside.open("rb"),
            ):
                with self.assertRaisesRegex(ValueError, "项目目录"):
                    self.client(runner).upload_attachment(
                        "recA", "首帧截图", "cover.jpg"
                    )
            self.assertEqual(runner.calls, [])

    def test_upload_cleans_staged_copy_when_cli_fails(self):
        runner = RecordingRunner(returncode=2)
        client = self.client(runner)
        with self.assertRaisesRegex(RuntimeError, "退出码 2"):
            client.upload_attachment("recA", "首帧截图", "cover.jpg")
        staged = self.root / runner.calls[0][0][runner.calls[0][0].index("--file") + 1]
        self.assertFalse(staged.exists())
        self.assertFalse(staged.parent.exists())

    def test_upload_rejects_png_extension_and_fake_jpeg_magic(self):
        png = self.root / "cover.png"
        png.write_bytes(b"\x89PNG")
        fake_jpeg = self.root / "fake.jpg"
        fake_jpeg.write_bytes(b"\x89PNG")
        for relative_path, message in [("cover.png", "JPEG"), ("fake.jpg", "magic")]:
            with self.subTest(relative_path=relative_path):
                client = self.client(RecordingRunner())
                with self.assertRaisesRegex(ValueError, message):
                    client.upload_attachment("recA", "首帧截图", relative_path)
                self.assertEqual(client.run_command.calls, [])


if __name__ == "__main__":
    unittest.main()
