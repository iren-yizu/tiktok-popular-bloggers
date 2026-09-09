import json
import math
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from automation.candidate_analysis.dispatch_checkpoint import load_checkpoint
from automation.candidate_analysis.dispatch_engine import lease_is_active
from automation.candidate_analysis.dispatch_runtime import append_safe_log
from automation.candidate_analysis.dispatch_notifications import load_failure_notification
from automation.candidate_analysis.dispatch_state import atomic_write_json, create_json
from automation.candidate_analysis.dispatch_cleanup import archive_batch, resume_archived_batch, safe_archive_summary
from automation.candidate_analysis.dispatch_state import delete_profile_file


BATCH = "33333333-3333-4333-8333-333333333333"


class DispatcherHardeningTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name).resolve()

    def tearDown(self):
        self.temporary.cleanup()

    def test_new_checkpoint_persists_attempt_and_notification_budgets(self):
        checkpoint = load_checkpoint(self.root, BATCH, ["recA"])
        self.assertEqual(checkpoint["notification_attempts"], 0)
        self.assertEqual(checkpoint["records"]["recA"]["model_attempts"], 0)
        self.assertEqual(checkpoint["records"]["recA"]["state"], "pending")

    def test_checkpoint_rejects_deep_unknown_keys_and_large_ids(self):
        atomic_write_json(self.root, "checkpoints", f"{BATCH}.json", {
            "batchId": BATCH, "prepared": False,
            "records": {"recA": {
                "state": "pending", "status": "", "model_attempts": 0,
                "nested": {"secret": True},
            }},
            "notification": "pending", "notification_attempts": 0,
        })
        with self.assertRaisesRegex(ValueError, "checkpoint record"):
            load_checkpoint(self.root, BATCH, ["recA"])
        atomic_write_json(self.root, "checkpoints", f"{BATCH}.json", {
            "batchId": BATCH, "prepared": False,
            "records": {"recA": {
                "state": "completed", "status": "skipped", "model_attempts": 0,
                "error_type": "X" * 129, "error_code": "bad-code",
            }},
            "notification": "pending", "notification_attempts": 0,
        })
        with self.assertRaisesRegex(ValueError, "checkpoint.*error"):
            load_checkpoint(self.root, BATCH, ["recA"])

    def test_failure_notification_rejects_untrusted_nested_summary(self):
        atomic_write_json(self.root, "failure-notifications", f"{BATCH}.json", {
            "batchId": BATCH, "attempts": 0, "status": "pending",
            "summary": {"batchId": BATCH, "total": 1, "records": [{
                "recordId": "recA", "status": "skipped", "private": "secret",
            }]},
        })
        with self.assertRaisesRegex(ValueError, "失败通知状态"):
            load_failure_notification(self.root, BATCH)
        other_batch = "66666666-6666-4666-8666-666666666666"
        atomic_write_json(self.root, "failure-notifications", f"{BATCH}.json", {
            "batchId": BATCH, "attempts": 0, "status": "pending",
            "summary": {"batchId": other_batch, "total": 0, "records": []},
        })
        with self.assertRaisesRegex(ValueError, "失败通知状态"):
            load_failure_notification(self.root, BATCH)

    def test_lease_requires_exact_finite_recent_shape(self):
        now = 100.0
        invalid = [
            {"batchId": BATCH, "updated_at": math.nan},
            {"batchId": BATCH, "updated_at": now + 60},
            {"batchId": BATCH, "updated_at": now, "extra": True},
        ]
        for lease in invalid:
            with self.subTest(lease=lease):
                atomic_write_json(self.root, "processing", f"{BATCH}.lease", lease)
                self.assertFalse(lease_is_active(self.root, BATCH, now, 10))
        atomic_write_json(self.root, "processing", f"{BATCH}.lease", {
            "batchId": BATCH, "updated_at": now + 0.5,
        })
        self.assertTrue(lease_is_active(self.root, BATCH, now, 10))

    def test_archive_contains_only_safe_aggregate_and_never_overwrites(self):
        processing = self.root / "state/candidate-analysis/processing"
        processing.mkdir(parents=True, exist_ok=True)
        secret = "private title transcript https://signed.example/token"
        (processing / f"{BATCH}.json").write_text(json.dumps({
            "batchId": BATCH, "baseToken": "baseid", "tableId": "tblA",
            "records": [{"recordId": "recA", "rawTags": [secret], "videoTags": secret}],
        }), encoding="utf-8")
        summary = {"batchId": BATCH, "total": 1, "records": [{
            "recordId": "recA", "status": "skipped", "error_type": "RuntimeError",
            "error_code": "MODEL_FAILED",
        }]}
        archive_batch(self.root, BATCH, "done", summary)
        archived = (self.root / f"state/candidate-analysis/done/{BATCH}.json").read_text(encoding="utf-8")
        self.assertNotIn(secret, archived)
        self.assertNotIn("recA", archived)
        (processing / f"{BATCH}.json").write_text("{}", encoding="utf-8")
        with self.assertRaises(FileExistsError):
            archive_batch(self.root, BATCH, "done", {
                "batchId": BATCH, "total": 1,
                "records": [{"recordId": "recA", "status": "different"}],
            })

    def test_matching_partial_archive_is_resumed_and_sensitive_state_is_cleaned(self):
        summary = {"batchId": BATCH, "total": 1, "records": [{
            "recordId": "recA", "status": "skipped",
            "error_type": "RuntimeError", "error_code": "MODEL_FAILED",
        }]}
        for directory in ("processing", "prepared", "checkpoints"):
            atomic_write_json(self.root, directory, f"{BATCH}.json", {
                "private": "signed-url-or-transcript",
            })
        create_json(
            self.root, "done", f"{BATCH}.json", safe_archive_summary(summary),
        )
        archive_batch(self.root, BATCH, "done", summary)
        for directory in ("processing", "prepared", "checkpoints"):
            self.assertFalse(
                (self.root / f"state/candidate-analysis/{directory}/{BATCH}.json").exists()
            )

    def test_processing_anchor_is_deleted_last_and_resumes_terminal_cleanup(self):
        summary = {"batchId": BATCH, "total": 1, "records": [{
            "recordId": "recA", "status": "skipped",
        }]}
        for directory in ("processing", "prepared", "checkpoints"):
            atomic_write_json(self.root, directory, f"{BATCH}.json", {
                "private": "signed-url-or-transcript",
            })
        real_delete = delete_profile_file
        def fail_prepared(root, parts, filename):
            if parts[-1] == "prepared":
                raise OSError("simulated cleanup crash")
            return real_delete(root, parts, filename)
        with patch(
            "automation.candidate_analysis.dispatch_cleanup.delete_profile_file",
            side_effect=fail_prepared,
        ), self.assertRaisesRegex(OSError, "cleanup crash"):
            archive_batch(self.root, BATCH, "done", summary)
        processing = self.root / f"state/candidate-analysis/processing/{BATCH}.json"
        self.assertTrue(processing.exists())
        self.assertEqual(resume_archived_batch(self.root, BATCH), "done")
        self.assertFalse(processing.exists())
        self.assertFalse(
            (self.root / f"state/candidate-analysis/prepared/{BATCH}.json").exists()
        )

    def test_log_contains_only_safe_aggregate_counts(self):
        summary = {"batchId": BATCH, "total": 1, "records": [{
            "recordId": "recSensitive", "status": "skipped",
            "error_type": "PrivateFailure", "error_code": "MODEL_FAILED",
        }]}
        append_safe_log(summary, self.root)
        line = json.loads(
            (self.root / "logs/candidate-analysis.log").read_text(encoding="utf-8")
        )
        self.assertEqual(set(line), {
            "batchId", "total", "status_counts", "error_codes",
        })
        self.assertNotIn("recSensitive", json.dumps(line))
        self.assertNotIn("PrivateFailure", json.dumps(line))


if __name__ == "__main__":
    unittest.main()
