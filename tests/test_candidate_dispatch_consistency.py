import json
import tempfile
import unittest
from pathlib import Path

from automation.candidate_analysis.batch_files import write_prepared
from automation.candidate_analysis.dispatch_checkpoint import load_checkpoint
from automation.candidate_analysis.dispatch_engine import process_job


BATCH = "44444444-4444-4444-8444-444444444444"
ANALYZING = "分析中（后台处理中）"
COMPLETED = "已完成（全部字段已验证）"
RETRY = "待重试（下载/转写/模型/写回失败）"
FIELDS = {
    "标题翻译": "标题", "口播内容摘要": "摘要", "字幕翻译": "字幕",
    "建议搜索标签": "#one #two #three",
}


def candidate():
    return {
        "record_id": "recA", "title_translation_source": "x", "transcript": "y",
        "video_tags": "#x", "subtitle_source": "本机转写（Whisper）",
        "final_status": ANALYZING, "final_reason": "",
    }


class DispatcherConsistencyTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name).resolve()
        processing = self.root / "state/candidate-analysis/processing"
        processing.mkdir(parents=True)
        (processing / f"{BATCH}.json").write_text(json.dumps({
            "batchId": BATCH, "baseToken": "baseid", "tableId": "tblA",
            "records": [{"recordId": "recA", "rawTags": [], "videoTags": "#x"}],
        }), encoding="utf-8")
        write_prepared(self.root, BATCH, {"candidates": [candidate()], "skipped_record_ids": []})

    def tearDown(self):
        self.temporary.cleanup()

    def test_model_attempt_is_checkpointed_before_call_and_total_never_exceeds_two(self):
        seen = []
        def generate(_candidate):
            seen.append(load_checkpoint(self.root, BATCH, ["recA"])["records"]["recA"]["model_attempts"])
            raise RuntimeError("provider failed")
        retries = []
        result = process_job(
            self.root, BATCH, prepare=lambda *_: self.fail("batch prepare"),
            prepare_record=None, generate=generate,
            complete=lambda *_: self.fail("complete"), notify=lambda *_: True,
            analysis_status=lambda *_: ANALYZING,
            retry_record=lambda *_args: retries.append(_args[-2:]) or {"status": RETRY},
            now=lambda: 100.0,
        )
        self.assertEqual(seen, [1, 2])
        self.assertEqual(len(retries), 1)
        self.assertEqual(result["status"], "notified")

    def test_complete_crash_after_remote_success_is_reconciled_from_base(self):
        result_path = self.root / f"tmp/candidate-analysis-results/{BATCH}/recA.json"
        result_path.parent.mkdir(parents=True)
        result_path.write_text(json.dumps(FIELDS), encoding="utf-8")
        statuses = iter([ANALYZING, ANALYZING, COMPLETED])
        complete_calls = []
        def complete(*_args):
            complete_calls.append(True)
            result_path.unlink()
            raise RuntimeError("crash after remote success")
        process_job(
            self.root, BATCH, prepare=lambda *_: self.fail("prepare"),
            prepare_record=None, generate=lambda *_: self.fail("generate"),
            complete=complete, notify=lambda *_: True,
            analysis_status=lambda *_: next(statuses),
            retry_record=lambda *_: self.fail("must not retry completed"),
            now=lambda: 100.0,
        )
        self.assertEqual(len(complete_calls), 1)
        self.assertFalse(
            (self.root / f"state/candidate-analysis/checkpoints/{BATCH}.json").exists()
        )
        archived = json.loads(
            (self.root / f"state/candidate-analysis/done/{BATCH}.json").read_text(
                encoding="utf-8"
            )
        )
        self.assertEqual(archived["status_counts"], {COMPLETED: 1})


if __name__ == "__main__":
    unittest.main()
