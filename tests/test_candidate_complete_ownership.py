import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from automation.candidate_analysis.recovery import RETRY_STATUS, set_retry_verified
from automation.run_candidate_analysis import run_complete
from tests.test_candidate_batch_files import BATCH_ID, job
from tests.test_candidate_complete import candidate, prepared
from tests.test_candidate_validation import VALID


class RecoveryBase:
    def __init__(self, allowed):
        self.allowed = set(allowed)
        self.fields = {"首帧截图": [{"file_token": "cover"}]}
        self.retry_writes = 0

    def require_allowed(self, record_id):
        if record_id not in self.allowed:
            raise ValueError("not allowed")

    def update_fields(self, _record_id, fields):
        if fields.get("分析状态") == RETRY_STATUS:
            self.retry_writes += 1
        self.fields.update(fields)

    def verify_fields(self, _record_id, expected):
        if expected.get("分析状态", "").startswith("已完成"):
            raise ValueError("completed mismatch")
        if any(name != "首帧截图" and self.fields.get(name) != value
               for name, value in expected.items()):
            raise ValueError("mismatch")


class CandidateCompleteOwnershipTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name).resolve()
        job_path = self.root / f"state/candidate-analysis/processing/{BATCH_ID}.json"
        job_path.parent.mkdir(parents=True)
        job_path.write_text(json.dumps(job()), encoding="utf-8")
        prepared_path = self.root / f"state/candidate-analysis/prepared/{BATCH_ID}.json"
        prepared_path.parent.mkdir(parents=True)
        prepared_path.write_text(json.dumps(prepared(candidate())), encoding="utf-8")
        self.result = self.root / f"tmp/candidate-analysis-results/{BATCH_ID}/recA.json"
        self.result.parent.mkdir(parents=True)
        self.result.write_text(json.dumps(VALID), encoding="utf-8")
        self.environment = patch.dict(os.environ, {
            "HERMES_HOME": str(self.root), "CANDIDATE_ANALYSIS_BATCH_ID": BATCH_ID,
            "CANDIDATE_ANALYSIS_SKILL": "tiktok-feishu-monitor",
        })
        self.environment.start()
        self.bases = []

    def tearDown(self):
        self.environment.stop()
        self.directory.cleanup()

    def factory(self, _token, _table, allowed, *, project_root):
        base = RecoveryBase(allowed)
        self.bases.append(base)
        return base

    def test_default_complete_failure_recovers_only_once(self):
        with self.assertRaises((ValueError, RuntimeError)):
            run_complete(self.root, BATCH_ID, "recA", base_factory=self.factory)
        self.assertEqual(self.bases[0].retry_writes, 1)
        self.assertTrue(self.result.exists())

    def test_custom_operation_owns_its_single_recovery(self):
        calls = []

        def custom(_batch, _model, base, record_id):
            calls.append(record_id)
            set_retry_verified(base, record_id, "custom阶段失败：ValueError")
            raise RuntimeError("safe custom failure")

        with self.assertRaisesRegex(RuntimeError, "safe custom failure"):
            run_complete(self.root, BATCH_ID, "recA", base_factory=self.factory,
                         complete_operation=custom)
        self.assertEqual(calls, ["recA"])
        self.assertEqual(self.bases[0].retry_writes, 1)


if __name__ == "__main__":
    unittest.main()
