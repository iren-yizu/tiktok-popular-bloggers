import json
import platform
import sys
import tempfile
import unittest
from pathlib import Path

from automation.candidate_analysis.base_client import CandidateBaseClient


SHIM = r'''import json, sys
from pathlib import Path
args = sys.argv[1:]
def option(name): return args[args.index(name) + 1]
state_path = Path("state.json")
state = json.loads(state_path.read_text(encoding="utf-8"))
command = args[1]
if command == "+record-batch-update":
    reference = option("--json")
    if not reference.startswith("@"):
        raise SystemExit(3)
    payload = json.loads(Path(reference[1:]).read_text(encoding="utf-8"))
    state.update(payload["update_records"]["recA"])
elif command == "+record-upload-attachment":
    if not Path(option("--file")).read_bytes().startswith(b"\xff\xd8"):
        raise SystemExit(4)
    state["首帧截图"].append({"file_token": "new-token"})
elif command == "+record-get":
    fields = [args[index + 1] for index, value in enumerate(args) if value == "--field-id"]
    result = {"ok": True, "data": {
        "data": [[state.get(field) for field in fields]], "record_id_list": ["recA"],
    }}
    print(json.dumps(result, ensure_ascii=False))
    raise SystemExit(0)
state_path.write_text(json.dumps(state, ensure_ascii=False), encoding="utf-8")
print('{"ok":true,"data":{}}')
'''


@unittest.skipUnless(platform.system() == "Windows", "Windows subprocess shim")
class CandidateBaseClientSubprocessTests(unittest.TestCase):
    def test_cmd_metacharacter_token_is_rejected_before_process_start(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            executable = root / "lark-cli.cmd"
            executable.write_text(
                "@echo off\r\necho CALLED>runner-called.txt\r\necho %*\r\n",
                encoding="utf-8",
            )
            injected = root / "injected.txt"
            token = "x&echo.PWNED>injected.txt&rem"
            with self.assertRaisesRegex(ValueError, "base_token") as raised:
                client = CandidateBaseClient(
                    token, "tblA", {"recA"}, project_root=root,
                    lark_executable=str(executable),
                )
                client.get_record("recA", ["分析状态"])
            self.assertNotIn(token, str(raised.exception))
            self.assertFalse(injected.exists())
            self.assertFalse((root / "runner-called.txt").exists())

    def test_free_form_field_id_is_rejected_before_process_start(self):
        calls = []

        def runner(*args, **kwargs):
            calls.append((args, kwargs))

        with tempfile.TemporaryDirectory() as folder:
            client = CandidateBaseClient(
                "SafeToken1", "tblA", {"recA"}, run_command=runner,
                project_root=folder, lark_executable="lark-cli",
            )
            with self.assertRaisesRegex(ValueError, "field_ids"):
                client.get_record("recA", ["分析状态&echo.PWNED"])
        self.assertEqual(calls, [])

    def test_real_cmd_reads_relative_payload_and_locked_attachment(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            executable = root / "lark-cli.cmd"
            shim = root / "shim.py"
            executable.write_text(
                f'@echo off\r\n"{sys.executable}" "%~dp0shim.py" %*\r\n',
                encoding="utf-8",
            )
            shim.write_text(SHIM, encoding="utf-8")
            (root / "state.json").write_text(
                json.dumps({"首帧截图": []}), encoding="utf-8",
            )
            assets = root / "assets"
            assets.mkdir()
            (assets / "cover.jpg").write_bytes(b"\xff\xd8jpeg")
            client = CandidateBaseClient(
                "token", "tblA", {"recA"}, project_root=root,
                lark_executable=str(executable),
            )
            transcript = "字" * 300_000
            client.update_fields("recA", {"字幕翻译": transcript})
            client.verify_fields("recA", {"字幕翻译": transcript})
            before = client.attachment_tokens("recA")
            client.upload_attachment("recA", "首帧截图", "assets/cover.jpg")
            after = client.attachment_tokens("recA")
            self.assertEqual(after - before, {"new-token"})
            self.assertEqual(list(root.glob(".candidate-payload-*")), [])


if __name__ == "__main__":
    unittest.main()
