import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from automation.candidate_analysis.batch_files import write_prepared
from automation.candidate_analysis.dispatch_state import atomic_write_profile_json
from automation.dispatch_candidate_analysis import dispatch_profile

BATCH = "22222222-2222-4222-8222-222222222222"


class DispatcherRecoveryTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name).resolve()
        self.processing = self.root / "state" / "candidate-analysis" / "processing"
        self.processing.mkdir(parents=True)
        self.records = [{"recordId": "recA", "rawTags": [], "videoTags": "#x"}]
        (self.processing / f"{BATCH}.json").write_text(json.dumps({
            "batchId": BATCH, "baseToken": "secret", "tableId": "tblA", "records": self.records,
        }), encoding="utf-8")

    def tearDown(self):
        self.temporary.cleanup()

    def test_residual_lease_is_recovered_immediately_after_global_lock_is_acquired(self):
        lease = self.processing / f"{BATCH}.lease"
        lease.write_text(json.dumps({"batchId": BATCH, "updated_at": 100.0}), encoding="utf-8")
        calls = []
        prepared = {"candidates": [], "skipped_record_ids": ["recA"]}
        def prepare(root, batch_id):
            calls.append("prepare")
            write_prepared(root, batch_id, prepared)
            return prepared
        recovered = dispatch_profile(
            self.root, prepare=prepare, complete=lambda *_: None,
            generate=lambda *_: None, notify=lambda *_: True, now=lambda: 105.0,
        )
        self.assertEqual(recovered[0]["status"], "notified")
        self.assertEqual(calls, ["prepare"])
        self.assertFalse(lease.exists())

    def test_checkpoint_resumes_only_unfinished_record(self):
        self.records.append({"recordId": "recB", "rawTags": [], "videoTags": "#x"})
        (self.processing / f"{BATCH}.json").write_text(json.dumps({
            "batchId": BATCH, "baseToken": "secret", "tableId": "tblA", "records": self.records,
        }), encoding="utf-8")
        prepared = {"candidates": [
            {"record_id": rid, "title_translation_source": "x", "transcript": "y", "video_tags": "#x", "subtitle_source": "本机转写（Whisper）", "final_status": "待人工补充（缺封面/媒体/字幕）", "final_reason": "missing"}
            for rid in ("recA", "recB")
        ], "skipped_record_ids": []}
        write_prepared(self.root, BATCH, prepared)
        checkpoints = self.root / "state" / "candidate-analysis" / "checkpoints"
        checkpoints.mkdir(parents=True)
        (checkpoints / f"{BATCH}.json").write_text(json.dumps({
            "batchId": BATCH, "prepared": True, "records": {
                "recA": {"state": "completed", "status": "待人工补充（缺封面/媒体/字幕）"},
                "recB": {"state": "pending", "status": ""},
            }, "notification": "pending",
        }), encoding="utf-8")
        completed = []
        generated = []
        dispatch_profile(
            self.root, prepare=lambda *_: self.fail("prepare repeated"),
            generate=lambda candidate: generated.append(candidate["record_id"]) or {
                "标题翻译": "标题", "口播内容摘要": "摘要",
                "字幕翻译": "字幕", "建议搜索标签": "#one #two #three",
            },
            complete=lambda *_args: completed.append(_args[-1]) or {
                "record_id": "recB", "status": "待人工补充（缺封面/媒体/字幕）",
            }, notify=lambda *_: True,
        )
        self.assertEqual(completed, ["recB"])
        self.assertEqual(generated, ["recB"])

    def test_existing_result_after_crash_skips_second_model_call(self):
        prepared = {"candidates": [{
            "record_id": "recA", "title_translation_source": "x", "transcript": "y",
            "video_tags": "#x", "subtitle_source": "本机转写（Whisper）",
            "final_status": "分析中（后台处理中）", "final_reason": "",
        }], "skipped_record_ids": []}
        write_prepared(self.root, BATCH, prepared)
        fields = {"标题翻译": "标题", "口播内容摘要": "摘要", "字幕翻译": "字幕", "建议搜索标签": "#one #two #three"}
        atomic_write_profile_json(self.root, ("tmp", "candidate-analysis-results", BATCH), "recA.json", fields)
        completed = []
        dispatch_profile(
            self.root, prepare=lambda *_: self.fail("prepare repeated"),
            generate=lambda *_: self.fail("model repeated"),
            complete=lambda *_args: completed.append(_args[-1]) or {"record_id": "recA", "status": "已完成（全部字段已验证）"},
            notify=lambda *_: True,
        )
        self.assertEqual(completed, ["recA"])

    def test_existing_invalid_checkpoint_fails_closed(self):
        checkpoints = self.root / "state" / "candidate-analysis" / "checkpoints"
        checkpoints.mkdir(parents=True)
        (checkpoints / f"{BATCH}.json").write_text("not-json", encoding="utf-8")
        notified = []
        result = dispatch_profile(
            self.root, prepare=lambda *_: self.fail("invalid checkpoint reset"),
            generate=lambda *_: None, complete=lambda *_: None,
            notify=lambda summary: notified.append(summary) or True,
        )
        self.assertEqual(result[0]["status"], "failure_notified")
        self.assertEqual(len(notified), 1)
        self.assertTrue((self.root / "state/candidate-analysis/failed" / f"{BATCH}.json").exists())

    def test_invalid_nested_checkpoint_is_not_used(self):
        checkpoints = self.root / "state" / "candidate-analysis" / "checkpoints"
        checkpoints.mkdir(parents=True)
        (checkpoints / f"{BATCH}.json").write_text(json.dumps({
            "batchId": BATCH, "prepared": "yes",
            "records": {"recA": {"state": "completed", "status": 7}},
            "notification": "sent",
        }), encoding="utf-8")
        result = dispatch_profile(
            self.root, prepare=lambda *_: self.fail("invalid checkpoint used"),
            generate=lambda *_: None, complete=lambda *_: None,
            notify=lambda *_: True,
        )
        self.assertEqual(result[0]["status"], "failure_notified")

    def test_missing_result_after_complete_crash_never_fakes_completion(self):
        prepared = {"candidates": [{
            "record_id": "recA", "title_translation_source": "x", "transcript": "y",
            "video_tags": "#x", "subtitle_source": "本机转写（Whisper）",
            "final_status": "分析中（后台处理中）", "final_reason": "",
        }], "skipped_record_ids": []}
        write_prepared(self.root, BATCH, prepared)
        checkpoints = self.root / "state" / "candidate-analysis" / "checkpoints"
        checkpoints.mkdir(parents=True)
        (checkpoints / f"{BATCH}.json").write_text(json.dumps({
            "batchId": BATCH, "prepared": True,
            "records": {"recA": {"state": "result_ready", "status": "已完成（全部字段已验证）"}},
            "notification": "pending",
        }), encoding="utf-8")
        summaries = []
        dispatch_profile(
            self.root, prepare=lambda *_: self.fail("prepare repeated"),
            generate=lambda *_: self.fail("model repeated"),
            complete=lambda *_: self.fail("complete repeated"),
            notify=lambda summary: summaries.append(summary) or True,
        )
        self.assertEqual(summaries[0]["records"][0]["status"], "待重试（下载/转写/模型/写回失败）")

    def test_failed_job_notification_budget_is_persisted(self):
        prepare_calls = []
        notify_calls = []
        def prepare(*_args):
            prepare_calls.append(True)
            raise RuntimeError("private failure details")
        def unavailable(summary):
            notify_calls.append(summary)
            return False
        first = dispatch_profile(
            self.root, prepare=prepare, generate=lambda *_: None,
            complete=lambda *_: None, notify=unavailable,
        )
        second = dispatch_profile(
            self.root, prepare=prepare, generate=lambda *_: None,
            complete=lambda *_: None,
            notify=lambda summary: notify_calls.append(summary) or True,
        )
        self.assertEqual(first[0]["status"], "failure_notification_exhausted")
        self.assertEqual(second, [])
        self.assertEqual(len(prepare_calls), 1)
        self.assertEqual(len(notify_calls), 3)
        self.assertNotIn("private failure details", json.dumps(notify_calls, ensure_ascii=False))
        self.assertFalse(
            (self.root / f"state/candidate-analysis/failure-notifications/{BATCH}.json").exists()
        )
        third = dispatch_profile(
            self.root, prepare=prepare, generate=lambda *_: None,
            complete=lambda *_: None, notify=lambda *_: True,
        )
        self.assertEqual(third, [])
        self.assertEqual(len(prepare_calls), 1)

    def test_log_failure_never_blocks_batch_recovery_archive_or_notification(self):
        events = []
        with patch(
            "automation.dispatch_candidate_analysis.append_safe_log",
            side_effect=lambda *_args: events.append("log") or (_ for _ in ()).throw(
                OSError("disk full")
            ),
        ):
            result = dispatch_profile(
                self.root,
                prepare=lambda *_: (_ for _ in ()).throw(RuntimeError("batch failed")),
                generate=lambda *_: None, complete=lambda *_: None,
                recover_batch=lambda *_: events.append("recover"),
                notify=lambda *_: events.append("notify") or True,
            )
        self.assertEqual(events, ["recover", "log", "notify"])
        self.assertEqual(result[0]["status"], "failure_notified")
        self.assertEqual(result[0]["log_error_code"], "OSError")
        self.assertTrue(
            (self.root / f"state/candidate-analysis/failed/{BATCH}.json").exists()
        )

    def test_recovery_failure_notifies_but_keeps_processing_for_manual_retry(self):
        notices = []
        result = dispatch_profile(
            self.root,
            prepare=lambda *_: (_ for _ in ()).throw(RuntimeError("batch failed")),
            generate=lambda *_: None, complete=lambda *_: None,
            recover_batch=lambda *_: (_ for _ in ()).throw(
                RuntimeError("base temporarily unavailable")
            ),
            notify=lambda summary: notices.append(summary) or True,
        )
        self.assertEqual(result[0]["status"], "recovery_failure_notified")
        self.assertEqual(notices[0]["records"][0]["error_code"], "RECOVERY_FAILED")
        self.assertTrue(
            (self.root / f"state/candidate-analysis/processing/{BATCH}.json").exists()
        )
        self.assertFalse(
            (self.root / f"state/candidate-analysis/failed/{BATCH}.json").exists()
        )


if __name__ == "__main__":
    unittest.main()
