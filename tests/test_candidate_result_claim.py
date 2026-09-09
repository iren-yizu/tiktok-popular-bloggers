import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from automation.run_candidate_analysis import run_complete
from tests.candidate_cli_fake import FakeBase
from tests.test_candidate_batch_files import BATCH_ID, job


class CandidateResultClaimTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.root = Path(self.directory.name).resolve()
        job_path = self.root / f"state/candidate-analysis/processing/{BATCH_ID}.json"
        job_path.parent.mkdir(parents=True)
        job_path.write_text(json.dumps(job()), encoding="utf-8")
        prepared_path = self.root / f"state/candidate-analysis/prepared/{BATCH_ID}.json"
        prepared_path.parent.mkdir(parents=True)
        prepared_path.write_text(json.dumps({
            "candidates": [], "skipped_record_ids": ["recA"],
        }), encoding="utf-8")
        self.result = self.root / f"tmp/candidate-analysis-results/{BATCH_ID}/recA.json"
        self.result.parent.mkdir(parents=True)
        self.environment = patch.dict(os.environ, {
            "HERMES_HOME": str(self.root), "CANDIDATE_ANALYSIS_BATCH_ID": BATCH_ID,
            "CANDIDATE_ANALYSIS_SKILL": "tiktok-feishu-monitor",
        })
        self.environment.start()

    def tearDown(self):
        self.environment.stop()
        self.directory.cleanup()

    def factory(self, _token, _table, allowed, *, project_root):
        return FakeBase(allowed)

    def test_complete_claims_result_then_deletes_or_restores_it(self):
        self.result.write_text("{}", encoding="utf-8")

        def succeed(_batch, _model, _base, _record_id):
            self.assertEqual(self.result.exists(), os.name == "nt")
            claimed_count = len(list(self.result.parent.glob("*.claimed.json")))
            self.assertEqual(claimed_count, 0 if os.name == "nt" else 1)
            return {"record_id": "recA", "status": "manual"}

        run_complete(self.root, BATCH_ID, "recA", base_factory=self.factory,
                     complete_operation=succeed)
        self.assertFalse(self.result.exists())
        self.result.write_text("{}", encoding="utf-8")
        with self.assertRaises((ValueError, RuntimeError)):
            run_complete(
                self.root, BATCH_ID, "recA", base_factory=self.factory,
                complete_operation=lambda *_args: (_ for _ in ()).throw(ValueError("private")),
            )
        self.assertTrue(self.result.exists())

    @unittest.skipIf(os.name == "nt", "Windows keeps the fixed file locked in place")
    def test_restore_conflict_preserves_claim_and_is_explicit(self):
        self.result.write_text("{}", encoding="utf-8")

        def conflict(*_args):
            self.result.write_text("{}", encoding="utf-8")
            raise ValueError("private")

        with self.assertRaisesRegex(RuntimeError, "恢复冲突.*claimed 已保留"):
            run_complete(self.root, BATCH_ID, "recA", base_factory=self.factory,
                         complete_operation=conflict)
        self.assertTrue(self.result.exists())
        self.assertEqual(len(list(self.result.parent.glob("*.claimed.json"))), 1)

    def test_result_symlink_is_rejected_before_claim(self):
        outside = self.root / "outside.json"
        outside.write_text("{}", encoding="utf-8")
        try:
            os.symlink(outside, self.result)
        except OSError:
            with patch(
                "automation.candidate_analysis.safe_json._has_reparse",
                side_effect=lambda path: path.name == "recA.json",
            ):
                with self.assertRaises((ValueError, RuntimeError)):
                    run_complete(self.root, BATCH_ID, "recA", base_factory=self.factory)
        else:
            with self.assertRaises((ValueError, RuntimeError)):
                run_complete(self.root, BATCH_ID, "recA", base_factory=self.factory)
        self.assertTrue(outside.exists())


if __name__ == "__main__":
    unittest.main()
