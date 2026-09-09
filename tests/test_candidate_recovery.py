import unittest

from automation.candidate_analysis.validation import (
    ANALYZING_STATUS, COMPLETED_STATUS, RETRY_STATUS, complete_candidate,
)
from tests.test_candidate_complete import candidate, prepared
from tests.test_candidate_validation import VALID


class RetryBase:
    def __init__(self, apply_retry_on_attempt=None):
        self.apply_retry_on_attempt = apply_retry_on_attempt
        self.retry_writes = 0
        self.remote = {"分析状态": ANALYZING_STATUS, "分析说明": None}

    def require_allowed(self, record_id):
        if record_id != "recA":
            raise ValueError("not allowed")

    def update_fields(self, _record_id, fields):
        if fields.get("分析状态") == RETRY_STATUS:
            self.retry_writes += 1
            if self.retry_writes == self.apply_retry_on_attempt:
                self.remote.update(fields)
        else:
            self.remote.update(fields)

    def verify_fields(self, _record_id, expected):
        if any(self.remote.get(name) != value for name, value in expected.items()):
            raise ValueError("private remote mismatch SECRET")


class CandidateRecoveryTests(unittest.TestCase):
    def test_retry_recovery_requires_verified_readback_and_retries_once(self):
        from automation.candidate_analysis.recovery import set_retry_verified

        base = RetryBase(apply_retry_on_attempt=2)
        set_retry_verified(base, "recA", "safe reason")
        self.assertEqual(base.retry_writes, 2)
        self.assertEqual(base.remote, {
            "分析状态": RETRY_STATUS, "分析说明": "safe reason",
        })

        no_op = RetryBase()
        with self.assertRaisesRegex(RuntimeError, "recA.*ValueError") as raised:
            set_retry_verified(no_op, "recA", "safe reason")
        self.assertEqual(no_op.retry_writes, 2)
        self.assertNotIn("SECRET", str(raised.exception))

    def test_completed_readback_failure_cannot_hide_noop_retry_recovery(self):
        base = RetryBase()
        original_verify = base.verify_fields

        def fail_completed(record_id, expected):
            if expected.get("分析状态") == COMPLETED_STATUS:
                raise ValueError("completed readback secret")
            original_verify(record_id, expected)

        base.verify_fields = fail_completed
        with self.assertRaisesRegex(RuntimeError, "恢复记录 recA.*ValueError"):
            complete_candidate(prepared(candidate()), VALID, base, "recA")
        self.assertEqual(base.retry_writes, 2)


if __name__ == "__main__":
    unittest.main()
