import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from automation.candidate_analysis.batch_files import MAX_JSON_BYTES, load_job, write_prepared
from automation.run_candidate_analysis import run_prepare
from tests.test_candidate_batch_files import BATCH_ID, job


class CandidateRuntimeSecurityTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name).resolve()
        self.job_dir = self.root / "state/candidate-analysis/processing"
        self.job_dir.mkdir(parents=True)
        self.job_path = self.job_dir / f"{BATCH_ID}.json"

    def tearDown(self):
        self.directory.cleanup()

    def test_dispatcher_binding_rejects_mismatch_before_job_read(self):
        correct = {
            "HERMES_HOME": str(self.root),
            "CANDIDATE_ANALYSIS_BATCH_ID": BATCH_ID,
            "CANDIDATE_ANALYSIS_SKILL": "tiktok-feishu-monitor",
        }
        cases = [
            {}, {**correct, "HERMES_HOME": str(self.root.parent)},
            {**correct, "CANDIDATE_ANALYSIS_BATCH_ID": "other"},
            {**correct, "CANDIDATE_ANALYSIS_SKILL": "other"},
        ]
        for environment in cases:
            with self.subTest(environment=environment):
                with patch.dict(os.environ, environment, clear=True), patch(
                    "automation.run_candidate_analysis.load_job"
                ) as load_job_mock:
                    with self.assertRaisesRegex(RuntimeError, "能力绑定"):
                        run_prepare(self.root, BATCH_ID)
                    load_job_mock.assert_not_called()

    def test_job_read_uses_opened_object_when_public_path_is_replaced(self):
        original = job(records=[{**job()["records"][0], "title": "original"}])
        replacement = job(records=[{
            **job()["records"][0], "title": "replacement" + "x" * MAX_JSON_BYTES,
        }])
        self.job_path.write_text(json.dumps(original), encoding="utf-8")
        replacement_path = self.root / "oversized.json"
        replacement_path.write_text(json.dumps(replacement), encoding="utf-8")
        from automation.candidate_analysis import safe_json
        original_parse = safe_json._parse_open_file
        replacement_attempted = []

        def replace_then_parse(opened_file):
            replacement_attempted.append(True)
            try:
                os.replace(replacement_path, self.job_path)
            except PermissionError:
                pass
            return original_parse(opened_file)

        with patch("automation.candidate_analysis.safe_json._parse_open_file", replace_then_parse):
            loaded, _ids = load_job(self.root, BATCH_ID)
        self.assertEqual(replacement_attempted, [True])
        self.assertEqual(loaded["records"][0]["title"], "original")

    def test_write_prepared_closes_descriptor_when_fdopen_fails(self):
        prepared = {"candidates": [], "skipped_record_ids": ["recA"]}
        with patch("automation.candidate_analysis.batch_files.os.fdopen", side_effect=OSError), patch(
            "automation.candidate_analysis.batch_files.os.close", wraps=os.close,
        ) as close:
            with self.assertRaises(OSError):
                write_prepared(self.root, BATCH_ID, prepared)
        close.assert_called_once()

    def test_write_prepared_close_failure_does_not_mask_fdopen_error(self):
        prepared = {"candidates": [], "skipped_record_ids": ["recA"]}
        leaked_descriptors = []

        def close_fails(descriptor):
            leaked_descriptors.append(descriptor)
            raise OSError("secondary close failure")

        try:
            with patch(
                "automation.candidate_analysis.batch_files.os.fdopen",
                side_effect=OSError("original fdopen failure"),
            ), patch("automation.candidate_analysis.batch_files.os.close", close_fails):
                with self.assertRaisesRegex(OSError, "original fdopen failure"):
                    write_prepared(self.root, BATCH_ID, prepared)
        finally:
            for descriptor in leaked_descriptors:
                os.close(descriptor)


if __name__ == "__main__":
    unittest.main()
