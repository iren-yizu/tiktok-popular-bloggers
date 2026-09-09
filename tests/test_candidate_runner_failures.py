import unittest
from unittest.mock import Mock

from automation.candidate_analysis.runner import (
    ANALYZING_STATUS,
    MANUAL_STATUS,
    NO_SUBTITLE_SOURCE,
    RETRY_STATUS,
    prepare_batch,
)
from tests.test_candidate_runner import FakeBase, record


class CandidateRunnerFailureTests(unittest.TestCase):
    def test_cover_failure_retries_then_marks_retry_without_leaking_url(self):
        secret_url = "https://user:password@cdn.example/private.jpg?sig=TOPSECRET"
        upload_cover = Mock(side_effect=RuntimeError(
            f"download failed '{secret_url}' C:\\folder with space\\cover.png"
        ))
        transcribe = Mock(return_value="unused")
        base = FakeBase({"recA"})

        result = prepare_batch(
            {"records": [record(coverUrl=secret_url)]}, base,
            transcribe=transcribe, upload_cover=upload_cover,
        )

        self.assertEqual(upload_cover.call_count, 2)
        transcribe.assert_not_called()
        candidate = result["candidates"][0]
        self.assertEqual(candidate["transcript"], "native speech")
        self.assertEqual(candidate["final_status"], RETRY_STATUS)
        self.assertIn("封面", candidate["final_reason"])
        self.assertIn("RuntimeError", candidate["final_reason"])
        self.assertIn("2", candidate["final_reason"])
        self.assertNotIn("http", candidate["final_reason"])
        self.assertNotIn("TOPSECRET", candidate["final_reason"])
        self.assertNotIn("folder", candidate["final_reason"])
        self.assertEqual(base.updates[-1][1], {
            "分析状态": ANALYZING_STATUS,
            "分析说明": None,
        })

    def test_transcription_failure_retries_and_keeps_uploaded_cover(self):
        leaked = "C:\\folder with space\\audio.wav?token=SECRET \\\\server\\share\\private.wav"
        transcribe = Mock(side_effect=TimeoutError(f"decoder failed at {leaked}"))
        upload_cover = Mock(return_value=True)
        base = FakeBase({"recA"})

        result = prepare_batch(
            {"records": [record(nativeCaptionText="")]}, base,
            transcribe=transcribe, upload_cover=upload_cover,
        )

        upload_cover.assert_called_once()
        self.assertEqual(transcribe.call_count, 2)
        candidate = result["candidates"][0]
        self.assertEqual(candidate["transcript"], "")
        self.assertEqual(candidate["subtitle_source"], NO_SUBTITLE_SOURCE)
        self.assertEqual(candidate["final_status"], RETRY_STATUS)
        self.assertIn("转写", candidate["final_reason"])
        self.assertIn("TimeoutError", candidate["final_reason"])
        self.assertNotIn("SECRET", candidate["final_reason"])
        self.assertNotIn("audio.wav", candidate["final_reason"])
        self.assertNotIn("private.wav", candidate["final_reason"])
        self.assertNotIn("folder", candidate["final_reason"])

    def test_invalid_transcription_result_is_retried_and_marked_retry(self):
        transcribe = Mock(return_value=None)
        result = prepare_batch(
            {"records": [record(nativeCaptionText="")]}, FakeBase({"recA"}),
            transcribe=transcribe, upload_cover=Mock(return_value=True),
        )

        self.assertEqual(transcribe.call_count, 2)
        self.assertEqual(result["candidates"][0]["final_status"], RETRY_STATUS)
        self.assertIn("TypeError", result["candidates"][0]["final_reason"])

    def test_one_failed_record_does_not_stop_later_record(self):
        def upload_cover(record_id, _url):
            if record_id == "recA":
                raise ConnectionError("offline")
            return True

        base = FakeBase({"recA", "recB"})
        result = prepare_batch(
            {"records": [record("recA"), record("recB", title="second")]},
            base, transcribe=Mock(), upload_cover=upload_cover,
        )

        self.assertEqual([item["record_id"] for item in result["candidates"]], [
            "recA", "recB",
        ])
        self.assertEqual(result["candidates"][0]["final_status"], RETRY_STATUS)
        self.assertEqual(result["candidates"][1]["final_status"], ANALYZING_STATUS)
        self.assertEqual(base.statuses["recB"], ANALYZING_STATUS)

    def test_unexpected_exit_recovers_all_started_analyzing_records(self):
        base = FakeBase({"recTerminal", "recA", "recB"})

        def interrupt_second(record_id, _url):
            if record_id == "recB":
                raise KeyboardInterrupt("https://user:pass@host/x?token=SECRET")
            return True

        with self.assertRaises(KeyboardInterrupt) as raised:
            prepare_batch(
                {"records": [record("recTerminal", coverUrl=""), record(), record("recB")]},
                base, transcribe=Mock(), upload_cover=interrupt_second,
            )

        recovered = [record_id for record_id, fields in base.updates
                     if fields.get("分析状态") == RETRY_STATUS]
        self.assertEqual(recovered, ["recTerminal", "recA", "recB"])
        self.assertEqual(base.statuses["recTerminal"], RETRY_STATUS)
        self.assertNotIn("SECRET", str(raised.exception))

    def test_recovery_failure_raises_record_id_and_redacts_details(self):
        def fail_recovery(record_id, fields):
            if fields.get("分析状态") == RETRY_STATUS:
                raise RuntimeError(
                    "write failed https://user:pass@base.example/x?token=SECRET"
                )

        base = FakeBase({"recA", "recB"}, fail_update=fail_recovery)
        with self.assertRaisesRegex(RuntimeError, "recA.*recB") as raised:
            prepare_batch(
                {"records": [record(), record("recB")]}, base, transcribe=Mock(),
                upload_cover=Mock(side_effect=[True, KeyboardInterrupt("stop")]),
            )

        message = str(raised.exception)
        self.assertNotIn("http", message)
        self.assertNotIn("SECRET", message)

    def test_all_base_boundary_failures_are_sanitized(self):
        leaked = "base unavailable 'https://user:pass@base.example/x?token=SECRET' C:\\folder with space\\x"
        for method_name, safe_stage in [
            ("require_allowed", "Base"), ("analysis_status", "Base"),
            ("update_fields", "恢复"),
        ]:
            with self.subTest(method_name=method_name):
                base = FakeBase({"recA"})
                setattr(base, method_name, Mock(side_effect=RuntimeError(leaked)))
                with self.assertRaisesRegex(RuntimeError, "RuntimeError") as raised:
                    prepare_batch(
                        {"records": [record()]}, base,
                        transcribe=Mock(), upload_cover=Mock(),
                    )
                self.assertNotIn("http", str(raised.exception))
                self.assertNotIn("SECRET", str(raised.exception))
                self.assertNotIn("folder", str(raised.exception))
                self.assertIn(safe_stage, str(raised.exception))

    def test_manifest_contract_errors_do_not_echo_values(self):
        secret_field = "https://base.example/x?token=SECRET"
        missing_video_tags = record(); missing_video_tags.pop("videoTags")
        missing_raw_tags = record(); missing_raw_tags.pop("rawTags")
        invalid_sources = [
            {**record(), secret_field: "value"}, missing_video_tags, missing_raw_tags,
            record(rawTags={"url": secret_field}), record(rawTags=[{"url": secret_field}]),
        ]
        manifests = [{"records": [source]} for source in invalid_sources]
        manifests.append({"records": [record()], secret_field: "value"})
        for manifest in manifests:
            with self.assertRaises(ValueError) as raised:
                prepare_batch(
                    manifest, FakeBase({"recA"}),
                    transcribe=Mock(), upload_cover=Mock(),
                )
            self.assertNotIn("SECRET", str(raised.exception))

    def test_remote_analysis_commit_then_error_is_recovered(self):
        base = FakeBase({"recA"})
        def commit_then_raise(record_id, fields):
            if fields.get("分析状态") == ANALYZING_STATUS:
                base.statuses[record_id] = ANALYZING_STATUS
                raise RuntimeError("write response lost")
        base.fail_update = commit_then_raise
        with self.assertRaises(RuntimeError):
            prepare_batch({"records": [record()]}, base, transcribe=Mock(), upload_cover=Mock())
        self.assertEqual(base.statuses["recA"], RETRY_STATUS)

    def test_malformed_cover_url_is_treated_as_missing(self):
        upload_cover = Mock()
        result = prepare_batch(
            {"records": [record(coverUrl="http://[")]}, FakeBase({"recA"}),
            transcribe=Mock(), upload_cover=upload_cover,
        )

        upload_cover.assert_not_called()
        self.assertEqual(result["candidates"][0]["final_status"], MANUAL_STATUS)


if __name__ == "__main__":
    unittest.main()
