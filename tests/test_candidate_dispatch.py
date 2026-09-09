import json
import os
import tempfile
import unittest
from pathlib import Path

from automation.candidate_analysis.batch_files import load_model_result, write_prepared
from automation.dispatch_candidate_analysis import dispatch_profile


BATCH = "11111111-1111-4111-8111-111111111111"
MODEL_FIELDS = {
    "标题翻译": "中文标题", "口播内容摘要": "中文摘要",
    "字幕翻译": "中文字幕", "建议搜索标签": "#news #court #update",
}


def job(records):
    return {"batchId": BATCH, "baseToken": "secretbase", "tableId": "tblA1", "records": records}


def candidate(record_id, status="分析中（后台处理中）"):
    return {
        "record_id": record_id, "title_translation_source": "untrusted title",
        "transcript": "untrusted transcript", "video_tags": "#video",
        "subtitle_source": "本机转写（Whisper）", "final_status": status,
        "final_reason": "",
    }


class DispatcherTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name).resolve()
        self.queue = self.root / "state" / "candidate-analysis" / "queue"
        self.queue.mkdir(parents=True)

    def tearDown(self):
        self.temporary.cleanup()

    def write_job(self, records):
        (self.queue / f"{BATCH}.json").write_text(json.dumps(job(records)), encoding="utf-8")

    def operations(self, prepared, generated=None, notifications=None):
        calls = {"prepare": 0, "complete": [], "generate": 0, "notify": 0}

        def prepare(root, batch_id):
            calls["prepare"] += 1
            self.assertEqual(os.environ["HERMES_HOME"], str(self.root))
            self.assertEqual(os.environ["CANDIDATE_ANALYSIS_BATCH_ID"], BATCH)
            write_prepared(root, batch_id, prepared)
            return prepared

        def generate(item):
            calls["generate"] += 1
            value = MODEL_FIELDS if generated is None else generated(calls["generate"], item)
            return value

        def complete(root, batch_id, record_id):
            calls["complete"].append(record_id)
            fields = load_model_result(root, batch_id, record_id)
            status = next(item["final_status"] for item in prepared["candidates"] if item["record_id"] == record_id)
            item = next(item for item in prepared["candidates"] if item["record_id"] == record_id)
            if item["transcript"]:
                self.assertEqual(fields, MODEL_FIELDS)
            else:
                self.assertEqual(fields, {})
            if status == "分析中（后台处理中）":
                status = "已完成（全部字段已验证）"
            return {"record_id": record_id, "status": status}

        def notify(summary):
            calls["notify"] += 1
            if notifications is not None:
                return notifications(calls["notify"], summary)
            return True

        return calls, prepare, generate, complete, notify

    def test_dispatches_serial_records_and_retries_invalid_model_once(self):
        records = [
            {"recordId": "recA", "rawTags": [], "videoTags": "#video"},
            {"recordId": "recB", "rawTags": [], "videoTags": "#video"},
        ]
        self.write_job(records)
        prepared = {"candidates": [candidate("recA"), candidate("recB", "待人工补充（缺封面/媒体/字幕）")], "skipped_record_ids": []}

        def generated(attempt, _item):
            return {**MODEL_FIELDS, "建议搜索标签": "bad"} if attempt == 1 else MODEL_FIELDS

        calls, prepare, generate, complete, notify = self.operations(prepared, generated)
        result = dispatch_profile(self.root, prepare=prepare, generate=generate, complete=complete, notify=notify)
        self.assertEqual(result[0]["status"], "notified")
        self.assertEqual(calls, {"prepare": 1, "complete": ["recA", "recB"], "generate": 3, "notify": 1})

    def test_notification_budget_is_persisted_and_never_exceeds_three(self):
        self.write_job([{"recordId": "recA", "rawTags": [], "videoTags": "#video"}])
        prepared = {"candidates": [candidate("recA")], "skipped_record_ids": []}

        def notification(attempt, _summary):
            if attempt <= 3:
                raise RuntimeError("network secret details")
            return True

        calls, prepare, generate, complete, notify = self.operations(prepared, notifications=notification)
        first = dispatch_profile(self.root, prepare=prepare, generate=generate, complete=complete, notify=notify)
        second = dispatch_profile(self.root, prepare=prepare, generate=generate, complete=complete, notify=notify)
        self.assertEqual(first[0]["status"], "notification_exhausted")
        self.assertEqual(second, [])
        self.assertEqual(calls, {"prepare": 1, "complete": ["recA"], "generate": 1, "notify": 3})

    def test_model_failure_does_not_fake_a_model_result(self):
        self.write_job([{"recordId": "recA", "rawTags": [], "videoTags": "#video"}])
        prepared = {"candidates": [candidate("recA")], "skipped_record_ids": []}
        complete_calls = []
        summaries = []
        def prepare(root, batch_id):
            write_prepared(root, batch_id, prepared)
            return prepared
        def complete(root, batch_id, record_id):
            complete_calls.append((record_id, load_model_result(root, batch_id, record_id)))
            raise ValueError("verified retry was written")
        result = dispatch_profile(
            self.root, prepare=prepare,
            generate=lambda _item: (_ for _ in ()).throw(RuntimeError("provider secret")),
            complete=complete, notify=lambda summary: summaries.append(summary) or True,
        )
        self.assertEqual(result[0]["status"], "notified")
        self.assertEqual(complete_calls, [])
        self.assertEqual(summaries[0]["records"][0]["status"], "待重试（下载/转写/模型/写回失败）")
        self.assertNotIn("provider secret", json.dumps(summaries, ensure_ascii=False))


if __name__ == "__main__":
    unittest.main()
