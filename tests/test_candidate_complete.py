import unittest

from automation.run_candidate_analysis import _raise_prepared_write_failure
from automation.candidate_analysis.runner import (
    ANALYZING_STATUS, COMPLETED_STATUS, MANUAL_STATUS, RETRY_STATUS,
    complete_candidate,
)
from tests.test_candidate_validation import VALID


def candidate(status=ANALYZING_STATUS, **overrides):
    return {
        "record_id": "recA", "title_translation_source": "untrusted title",
        "transcript": "untrusted transcript", "video_tags": "#RealTag",
        "subtitle_source": "原生字幕（TikHub同次响应）",
        "final_status": status, "final_reason": "", **overrides,
    }


def prepared(*candidates, skipped=None):
    return {
        "candidates": list(candidates),
        "skipped_record_ids": list(skipped or []),
    }


class FakeBase:
    def __init__(self, allowed=("recA",), verify_failures=0, update_error=None,
                 statuses=None):
        self.allowed = set(allowed)
        self.statuses = statuses or {record_id: ANALYZING_STATUS for record_id in allowed}
        self.verify_failures = verify_failures
        self.update_error = update_error
        self.calls = []

    def require_allowed(self, record_id):
        self.calls.append(("require", record_id))
        if record_id not in self.allowed:
            raise ValueError("private allowlist detail")

    def update_fields(self, record_id, fields):
        self.calls.append(("update", record_id, dict(fields)))
        if self.update_error and fields.get("分析状态") != RETRY_STATUS:
            raise self.update_error
        if "分析状态" in fields:
            self.statuses[record_id] = fields["分析状态"]

    def analysis_status(self, record_id):
        self.calls.append(("status", record_id))
        return self.statuses[record_id]

    def verify_fields(self, record_id, fields):
        self.calls.append(("verify", record_id, dict(fields)))
        if self.verify_failures:
            self.verify_failures -= 1
            raise RuntimeError("https://cdn.example/private?token=SECRET title transcript")


class CandidateCompleteTests(unittest.TestCase):
    def test_prepared_write_recovery_uses_current_base_status_only(self):
        statuses = {
            "recA": ANALYZING_STATUS, "recB": MANUAL_STATUS,
            "recC": RETRY_STATUS, "recD": COMPLETED_STATUS,
            "recE": "待分析（已入选未处理）",
        }
        base = FakeBase(statuses, statuses=statuses)
        with self.assertRaisesRegex(RuntimeError, "prepared落盘失败：OSError"):
            _raise_prepared_write_failure(base, frozenset(statuses), OSError("private"))
        writes = [call for call in base.calls if call[0] == "update"]
        self.assertEqual([call[1] for call in writes], ["recA"])

    def test_prepared_write_recovery_aggregates_sanitized_failures(self):
        base = FakeBase(("recA", "recB"))
        original_status = base.analysis_status
        def failing_status(record_id):
            if record_id == "recB":
                raise TimeoutError("https://private.example/token=SECRET")
            return original_status(record_id)
        def failing_update(_record_id, _fields):
            raise ConnectionError("private title transcript")
        base.analysis_status = failing_status
        base.update_fields = failing_update
        with self.assertRaisesRegex(
                RuntimeError, "recA.*ConnectionError.*recB.*TimeoutError") as raised:
            _raise_prepared_write_failure(base, {"recA", "recB"}, OSError("private"))
        self.assertNotIn("SECRET", str(raised.exception))
        self.assertNotIn("private title", str(raised.exception))

    def test_analyzing_writes_verifies_then_marks_and_verifies_completed(self):
        base = FakeBase()

        result = complete_candidate(prepared(candidate()), VALID, base, "recA")

        expected_fields = {
            **VALID, "视频标签": "#RealTag", "字幕来源": "原生字幕（TikHub同次响应）",
            "分析说明": None,
        }
        self.assertEqual(result, {"record_id": "recA", "status": COMPLETED_STATUS})
        self.assertEqual(base.calls, [
            ("require", "recA"),
            ("update", "recA", expected_fields),
            ("verify", "recA", {**expected_fields, "首帧截图": True}),
            ("update", "recA", {"分析状态": COMPLETED_STATUS}),
            ("verify", "recA", {"分析状态": COMPLETED_STATUS}),
        ])

    def test_verify_failure_recovers_and_same_prepared_batch_can_succeed(self):
        base = FakeBase(verify_failures=1)
        batch = prepared(candidate())

        with self.assertRaises(RuntimeError) as raised:
            complete_candidate(batch, VALID, base, "recA")
        self.assertNotIn("SECRET", str(raised.exception))
        self.assertNotIn("title", str(raised.exception))
        self.assertFalse(any(
            call[0] == "update" and call[2].get("分析状态") == COMPLETED_STATUS
            for call in base.calls
        ))
        self.assertEqual(base.calls[-1][2], {
            "分析状态": RETRY_STATUS, "分析说明": "complete阶段失败：RuntimeError",
        })

        result = complete_candidate(batch, VALID, base, "recA")
        self.assertEqual(result["status"], COMPLETED_STATUS)

    def test_manual_and_retry_keep_model_fields_when_transcript_exists(self):
        for status in (MANUAL_STATUS, RETRY_STATUS):
            with self.subTest(status=status):
                source = candidate(status, final_reason="代码生成原因")
                base = FakeBase()
                expected = {
                    **VALID, "视频标签": "#RealTag",
                    "字幕来源": "原生字幕（TikHub同次响应）",
                    "分析说明": "代码生成原因", "分析状态": status,
                }

                result = complete_candidate(prepared(source), VALID, base, "recA")

                self.assertEqual(result, {"record_id": "recA", "status": status})
                self.assertEqual(base.calls[-2:], [
                    ("update", "recA", expected), ("verify", "recA", expected),
                ])

    def test_manual_without_transcript_writes_only_deterministic_fields(self):
        source = candidate(
            MANUAL_STATUS, transcript="", final_reason="无可用字幕",
            subtitle_source="无可用字幕（待人工）",
        )
        base = FakeBase()
        expected = {
            "视频标签": "#RealTag", "字幕来源": "无可用字幕（待人工）",
            "分析说明": "无可用字幕", "分析状态": MANUAL_STATUS,
        }

        result = complete_candidate(prepared(source), {}, base, "recA")

        self.assertEqual(result, {"record_id": "recA", "status": MANUAL_STATUS})
        self.assertEqual(base.calls[-2:], [
            ("update", "recA", expected), ("verify", "recA", expected),
        ])
        self.assertTrue(set(expected).isdisjoint(VALID))

    def test_rejects_model_injection_and_model_for_candidate_without_transcript(self):
        cases = [
            (candidate(), {**VALID, "视频标签": "#Injected"}),
            (candidate(MANUAL_STATUS), {**VALID, "视频标签": "#Injected"}),
            (candidate(MANUAL_STATUS, transcript=""), VALID),
        ]
        for source, model_fields in cases:
            with self.subTest(status=source["final_status"]):
                base = FakeBase()
                with self.assertRaises(ValueError):
                    complete_candidate(prepared(source), model_fields, base, "recA")
                writes = [call[2] for call in base.calls if call[0] == "update"]
                self.assertNotIn("#Injected", repr(writes))
                self.assertEqual(writes[-1]["分析状态"], RETRY_STATUS)

    def test_rejects_invalid_prepared_shape_duplicate_missing_and_skipped(self):
        invalid_batches = [
            {"candidates": [candidate()]},
            prepared({**candidate(), "extra": "x"}),
            prepared(candidate(), candidate()),
            prepared(candidate(record_id="recB")),
            prepared(skipped=["recA"]),
        ]
        for batch in invalid_batches:
            with self.subTest(batch_keys=sorted(batch)):
                base = FakeBase(("recA", "recB"))
                with self.assertRaises(ValueError):
                    complete_candidate(batch, {}, base, "recA")

    def test_recovery_failure_reports_only_record_and_exception_type(self):
        secret = "https://base.example/x?token=SECRET private title transcript"
        base = FakeBase(update_error=RuntimeError(secret))
        original_update = base.update_fields

        def always_fail(record_id, fields):
            original_update(record_id, fields)
            if fields.get("分析状态") == RETRY_STATUS:
                raise ConnectionError(secret)

        base.update_fields = always_fail
        with self.assertRaisesRegex(RuntimeError, "recA.*ConnectionError") as raised:
            complete_candidate(prepared(candidate()), VALID, base, "recA")
        self.assertNotIn("SECRET", str(raised.exception))
        self.assertNotIn("http", str(raised.exception))
        self.assertNotIn("title", str(raised.exception))

    def test_invalid_command_record_id_is_rejected_without_echoing_it(self):
        secret_record_id = "https://private.example/recA?token=SECRET"
        with self.assertRaises(ValueError) as raised:
            complete_candidate(prepared(candidate()), {}, FakeBase(), secret_record_id)
        self.assertNotIn("SECRET", str(raised.exception))
        self.assertNotIn("http", str(raised.exception))


if __name__ == "__main__":
    unittest.main()
