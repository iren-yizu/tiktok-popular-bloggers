import json
import tempfile
import unittest
from pathlib import Path

from automation.candidate_analysis.base_client import CandidateBaseClient


class InspectPayloadRunner:
    def __init__(self):
        self.payload_path = None
        self.payload = None
        self.argv_length = None
        self.write_blocked = False

    def __call__(self, argv, **options):
        argument = argv[argv.index("--json") + 1]
        self.argv_length = sum(len(item) for item in argv)
        if not argument.startswith("@"):
            raise AssertionError("JSON payload must use @relative-path")
        self.payload_path = Path(options["cwd"]) / argument[1:]
        self.payload = json.loads(self.payload_path.read_text(encoding="utf-8"))
        try:
            with self.payload_path.open("r+b"):
                pass
        except PermissionError:
            self.write_blocked = True
        return type("Completed", (), {
            "returncode": 0, "stdout": '{"ok":true,"data":{}}', "stderr": "",
        })()


class CandidateUpdatePayloadTests(unittest.TestCase):
    def test_large_update_uses_short_locked_relative_payload_and_cleans_it(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder).resolve()
            runner = InspectPayloadRunner()
            client = CandidateBaseClient(
                "token", "tblA", {"recA"}, runner,
                project_root=root, lark_executable="lark-cli",
            )
            transcript = "字" * 300_000
            client.update_fields("recA", {"字幕翻译": transcript})
            self.assertLess(runner.argv_length, 500)
            self.assertEqual(
                runner.payload, {"update_records": {"recA": {"字幕翻译": transcript}}},
            )
            self.assertTrue(runner.payload_path.is_relative_to(root))
            self.assertTrue(runner.write_blocked)
            self.assertFalse(runner.payload_path.exists())


if __name__ == "__main__":
    unittest.main()
