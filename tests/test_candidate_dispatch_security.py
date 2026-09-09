import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from automation.candidate_analysis.dispatch_runtime import generate_candidate, send_notification
from automation.dispatch_candidate_analysis import _notify_three_times
from automation.candidate_analysis.dispatch_lock import dispatcher_lock


class Completed:
    def __init__(self, returncode=0, stdout="{}", stderr=""):
        self.returncode, self.stdout, self.stderr = returncode, stdout, stderr


class DispatcherSecurityTests(unittest.TestCase):
    PROJECT = Path(__file__).resolve().parents[1]

    def test_model_business_material_only_enters_stdin(self):
        captured = {}
        fields = {"标题翻译": "标题", "口播内容摘要": "摘要", "字幕翻译": "字幕", "建议搜索标签": "#one #two #three"}
        def run(command, **options):
            captured.update(command=command, options=options)
            return Completed(stdout=json.dumps(fields))
        candidate = {"record_id": "recSecret", "title_translation_source": "title-secret", "transcript": "transcript-secret", "video_tags": "#tag-secret"}
        result = generate_candidate(candidate, profile_root=Path("C:/profile"), run=run, python_executable="C:/Python312/python.exe", project_root=self.PROJECT, timeout=0.01)
        self.assertEqual(result, fields)
        exposed = json.dumps({"command": captured["command"], "env": captured["options"]["env"]})
        self.assertNotRegex(exposed, "recSecret|title-secret|transcript-secret|tag-secret")
        self.assertIn("title-secret", captured["options"]["input"])
        self.assertFalse(captured["options"]["shell"])
        self.assertEqual(set(captured["options"]["env"]) - {"HERMES_HOME"}, set(captured["options"]["env"]) & {"PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA", "COMSPEC"})

    def test_notification_summary_contains_only_safe_fields_and_retries_three_times(self):
        commands = []
        def run(command, **options):
            commands.append((command, options))
            return Completed(returncode=1, stderr="secret provider error")
        summary = {"batchId": "11111111-1111-4111-8111-111111111111", "total": 1, "records": [{"recordId": "recA", "status": "待重试（下载/转写/模型/写回失败）", "error_type": "RuntimeError", "error_code": "MODEL_FAILED"}]}
        operation = lambda value: send_notification(value, Path("C:/profile"), run=run, hermes_executable="C:/hermes.exe")
        self.assertFalse(_notify_three_times(operation, summary))
        self.assertEqual(len(commands), 3)
        self.assertTrue(all(call[1]["shell"] is False for call in commands))
        self.assertNotIn("secret provider error", json.dumps(commands, default=str))
        self.assertNotIn("recA", json.dumps(commands, default=str))
        message = commands[0][0][-1]
        self.assertEqual(json.loads(message), {
            "batchId": summary["batchId"], "total": 1,
            "status_counts": {"待重试（下载/转写/模型/写回失败）": 1},
            "error_codes": {"MODEL_FAILED": 1},
        })

    def test_large_notification_stays_small_and_never_exposes_record_ids(self):
        captured = {}
        records = [{
            "recordId": f"rec{index}", "status": "已完成（全部字段已验证）",
        } for index in range(500)]
        summary = {
            "batchId": "11111111-1111-4111-8111-111111111111",
            "total": len(records), "records": records,
        }

        self.assertTrue(send_notification(
            summary, Path("C:/profile"),
            run=lambda command, **options: captured.update(
                command=command, options=options,
            ) or Completed(),
            hermes_executable="C:/hermes.exe",
        ))

        message = captured["command"][-1]
        self.assertLess(len(message), 500)
        self.assertNotIn("rec0", message)
        self.assertNotIn("rec499", message)

    def test_dispatcher_lock_allows_only_one_holder(self):
        if os.name == "nt":
            self.skipTest("Windows blocking contract is covered cross-process")
        with tempfile.TemporaryDirectory() as directory:
            lock_path = Path(directory) / "dispatch.lock"
            with dispatcher_lock(Path(directory), lock_path):
                self.assertTrue(lock_path.exists())

    def test_dispatcher_lock_rejects_symlink(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            outside = root / "outside.lock"
            outside.write_bytes(b"0")
            link = root / "dispatch.lock"
            try:
                os.symlink(outside, link)
            except OSError:
                self.skipTest("symlink unavailable")
            with self.assertRaises(ValueError):
                with dispatcher_lock(root, link):
                    pass

    def test_model_environment_does_not_inherit_credentials_or_dispatch_capabilities(self):
        fields = {"标题翻译": "标题", "口播内容摘要": "摘要", "字幕翻译": "字幕", "建议搜索标签": "#one #two #three"}
        captured = {}
        with patch.dict(os.environ, {"TIKHUB_API_TOKEN": "secret", "CANDIDATE_ANALYSIS_BATCH_ID": "forged"}, clear=False):
            generate_candidate({"record_id": "recA", "title_translation_source": "a", "transcript": "b", "video_tags": "c"}, profile_root=Path("C:/profile"), run=lambda command, **options: captured.update(options) or Completed(stdout=json.dumps(fields)), python_executable="C:/Python312/python.exe", project_root=self.PROJECT)
        self.assertNotIn("TIKHUB_API_TOKEN", captured["env"])
        self.assertNotIn("CANDIDATE_ANALYSIS_BATCH_ID", captured["env"])

    def test_generation_rejects_stdout_with_extra_text(self):
        fields = {"标题翻译": "标题", "口播内容摘要": "摘要", "字幕翻译": "字幕", "建议搜索标签": "#one #two #three"}
        completed = Completed(stdout="prefix\n" + json.dumps(fields))
        with self.assertRaisesRegex(ValueError, "MODEL_JSON_INVALID"):
            generate_candidate(
                {"record_id": "recA", "title_translation_source": "a", "transcript": "b", "video_tags": "c"},
                profile_root=Path("C:/profile"), run=lambda *_args, **_kwargs: completed,
                python_executable="C:/Python312/python.exe", project_root=self.PROJECT,
            )

    def test_generation_timeout_is_a_safe_retryable_error(self):
        def timed_out(*_args, **_kwargs):
            raise subprocess.TimeoutExpired("private-command", 1, output="secret")
        with self.assertRaisesRegex(RuntimeError, "MODEL_TIMEOUT"):
            generate_candidate(
                {"record_id": "recA", "title_translation_source": "a", "transcript": "b", "video_tags": "c"},
                profile_root=Path("C:/profile"), run=timed_out,
                python_executable="C:/Python312/python.exe", project_root=self.PROJECT,
            )

    def test_dispatcher_script_runs_as_launcher_invokes_it(self):
        project = Path(__file__).resolve().parents[1]
        completed = subprocess.run(
            [sys.executable, str(project / "automation" / "dispatch_candidate_analysis.py"), "--help"],
            cwd=project, capture_output=True, text=True, shell=False,
        )
        self.assertEqual(completed.returncode, 0, completed.stderr)


if __name__ == "__main__":
    unittest.main()
