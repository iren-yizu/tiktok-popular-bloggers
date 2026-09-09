import copy
import json
import unittest
from unittest.mock import Mock

from automation.candidate_analysis.runner import (
    ANALYZING_STATUS,
    COMPLETED_STATUS,
    MANUAL_STATUS,
    NATIVE_SUBTITLE_SOURCE,
    NO_SUBTITLE_SOURCE,
    WHISPER_SUBTITLE_SOURCE,
    prepare_batch,
)


class FakeBase:
    def __init__(self, record_ids, statuses=None, fail_update=None):
        self.allowed = set(record_ids)
        self.statuses = dict(statuses or {})
        self.fail_update = fail_update
        self.calls = []
        self.updates = []
        self.fields = {}

    def require_allowed(self, record_id):
        self.calls.append(("require_allowed", record_id))
        if record_id not in self.allowed:
            raise ValueError(f"记录 {record_id!r} 不在本批 allowlist")

    def analysis_status(self, record_id):
        self.calls.append(("analysis_status", record_id))
        return self.statuses.get(record_id, "待分析（已入选未处理）")

    def update_fields(self, record_id, fields):
        copied_fields = dict(fields)
        self.calls.append(("update_fields", record_id, copied_fields))
        if self.fail_update:
            self.fail_update(record_id, copied_fields)
        self.updates.append((record_id, copied_fields))
        self.fields.update(copied_fields)
        if "分析状态" in copied_fields:
            self.statuses[record_id] = copied_fields["分析状态"]

    def verify_fields(self, record_id, expected):
        self.calls.append(("verify_fields", record_id, dict(expected)))
        if any(self.fields.get(name) != value for name, value in expected.items()):
            raise ValueError("readback mismatch")


def record(record_id="recA", **overrides):
    source = {
        "recordId": record_id,
        "title": "News #real",
        "coverUrl": "https://user:pass@cdn.example/private.jpg?sig=cover-secret",
        "mediaUrl": "https://cdn.example/private.mp4?sig=media-secret",
        "nativeCaptionText": " native speech ",
        "rawTags": ["raw"],
        "videoTags": "#real",
    }
    source.update(overrides)
    return source


class CandidateRunnerTests(unittest.TestCase):
    def test_native_caption_skips_whisper_and_returns_safe_exact_shape(self):
        manifest = {"records": [record()]}
        before = copy.deepcopy(manifest)
        base = FakeBase({"recA"})
        transcribe = Mock(side_effect=AssertionError("Whisper must not run"))
        upload_cover = Mock(return_value=True)

        result = prepare_batch(
            manifest, base, transcribe=transcribe, upload_cover=upload_cover
        )

        self.assertEqual(manifest, before)
        transcribe.assert_not_called()
        upload_cover.assert_called_once_with("recA", manifest["records"][0]["coverUrl"])
        self.assertEqual(result["skipped_record_ids"], [])
        candidate = result["candidates"][0]
        self.assertEqual(set(candidate), {
            "record_id", "title_translation_source", "transcript", "video_tags",
            "subtitle_source", "final_status", "final_reason",
        })
        self.assertEqual(candidate, {
            "record_id": "recA",
            "title_translation_source": "News #real",
            "transcript": "native speech",
            "video_tags": "#real",
            "subtitle_source": NATIVE_SUBTITLE_SOURCE,
            "final_status": ANALYZING_STATUS,
            "final_reason": "",
        })
        serialized = json.dumps(result, ensure_ascii=False)
        self.assertNotIn("http", serialized)
        self.assertNotIn("cover-secret", serialized)
        self.assertEqual(base.updates, [("recA", {
            "分析状态": ANALYZING_STATUS, "分析说明": None,
        })])

    def test_whisper_path_and_both_operations_retry_once(self):
        manifest = {"records": [record(nativeCaptionText=" ")]}
        base = FakeBase({"recA"})
        upload_cover = Mock(side_effect=[OSError("temporary"), True])
        transcribe = Mock(side_effect=[TimeoutError("temporary"), " spoken text "])

        result = prepare_batch(
            manifest, base, transcribe=transcribe, upload_cover=upload_cover
        )

        self.assertEqual(upload_cover.call_count, 2)
        self.assertEqual(transcribe.call_count, 2)
        self.assertEqual(result["candidates"][0]["transcript"], "spoken text")
        self.assertEqual(
            result["candidates"][0]["subtitle_source"], WHISPER_SUBTITLE_SOURCE
        )
        self.assertEqual(result["candidates"][0]["final_status"], ANALYZING_STATUS)

    def test_missing_cover_is_manual_but_keeps_transcript(self):
        base = FakeBase({"recA"})
        upload_cover = Mock(return_value=True)

        result = prepare_batch(
            {"records": [record(coverUrl="")]}, base,
            transcribe=Mock(), upload_cover=upload_cover,
        )

        upload_cover.assert_not_called()
        candidate = result["candidates"][0]
        self.assertEqual(candidate["transcript"], "native speech")
        self.assertEqual(candidate["final_status"], MANUAL_STATUS)
        self.assertIn("封面", candidate["final_reason"])
        self.assertEqual(base.updates[-1][1]["分析状态"], ANALYZING_STATUS)

    def test_missing_media_and_no_voice_are_manual_and_keep_cover(self):
        cases = [
            (record(nativeCaptionText="", mediaUrl=""), Mock(), "媒体", "", NO_SUBTITLE_SOURCE),
            (record(nativeCaptionText=""), Mock(return_value="  "), "无语音", "", NO_SUBTITLE_SOURCE),
            (record(mediaUrl=""), Mock(), "媒体", "native speech", NATIVE_SUBTITLE_SOURCE),
        ]
        for source, transcribe, expected_reason, expected_text, expected_source in cases:
            with self.subTest(expected_reason=expected_reason):
                base = FakeBase({"recA"})
                upload_cover = Mock(return_value=True)
                result = prepare_batch(
                    {"records": [source]}, base,
                    transcribe=transcribe, upload_cover=upload_cover,
                )
                upload_cover.assert_called_once()
                candidate = result["candidates"][0]
                self.assertEqual(candidate["transcript"], expected_text)
                self.assertEqual(candidate["subtitle_source"], expected_source)
                self.assertEqual(candidate["final_status"], MANUAL_STATUS)
                self.assertIn(expected_reason, candidate["final_reason"])
                expected_base_status = ANALYZING_STATUS if expected_text else MANUAL_STATUS
                self.assertEqual(base.updates[-1][1]["分析状态"], expected_base_status)
        cases[0][1].assert_not_called()
        cases[2][1].assert_not_called()

    def test_completed_record_is_fully_skipped(self):
        base = FakeBase({"recA"}, {"recA": COMPLETED_STATUS})
        upload_cover = Mock()
        transcribe = Mock()

        result = prepare_batch(
            {"records": [record()]}, base,
            transcribe=transcribe, upload_cover=upload_cover,
        )

        self.assertEqual(result, {"candidates": [], "skipped_record_ids": ["recA"]})
        self.assertEqual(base.updates, [])
        upload_cover.assert_not_called()
        transcribe.assert_not_called()

    def test_manifest_validation_and_allowlist_fail_before_processing(self):
        invalid_manifests = [
            {}, {"records": []}, {"records": "recA"},
            {"records": [record("bad-id")]},
            {"records": [record(), record()]},
            {"records": [{**record(), "record_id": "recA"}]},
        ]
        for manifest in invalid_manifests:
            with self.subTest(manifest_type=type(manifest.get("records"))):
                base = FakeBase({"recA"})
                with self.assertRaises(ValueError):
                    prepare_batch(
                        manifest, base, transcribe=Mock(), upload_cover=Mock()
                    )
                self.assertEqual(base.calls, [])

        base = FakeBase({"recB"})
        with self.assertRaisesRegex(ValueError, "ValueError"):
            prepare_batch(
                {"records": [record()]}, base,
                transcribe=Mock(), upload_cover=Mock(),
            )
        self.assertEqual(base.calls, [("require_allowed", "recA")])


if __name__ == "__main__":
    unittest.main()
