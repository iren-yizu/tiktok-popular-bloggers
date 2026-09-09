import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from automation.candidate_analysis.batch_files import write_prepared
from automation.candidate_analysis.dispatch_lock import dispatcher_lock
from automation.candidate_analysis.dispatch_notifications import create_failure_notification
from automation.candidate_analysis.dispatch_state import atomic_write_json, list_batch_ids
from automation.candidate_analysis.prepared_files import write_prepared_record
from automation.dispatch_candidate_analysis import dispatch_profile


BATCH_A = "11111111-1111-4111-8111-111111111111"
BATCH_B = "22222222-2222-4222-8222-222222222222"


class DispatcherQueueTests(unittest.TestCase):
    def test_stale_batch_never_downgrades_record_completed_by_newer_batch(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            processing = root / "state/candidate-analysis/processing"
            processing.mkdir(parents=True)
            source_record = {"recordId": "recA", "rawTags": [], "videoTags": "#x"}
            for batch_id in (BATCH_A, BATCH_B):
                (processing / f"{batch_id}.json").write_text(json.dumps({
                    "batchId": batch_id, "baseToken": "secretbase",
                    "tableId": "tblA", "records": [source_record],
                }), encoding="utf-8")
            atomic_write_json(root, "checkpoints", f"{BATCH_B}.json", {
                "batchId": BATCH_B, "prepared": False,
                "records": {"recA": {
                    "state": "prepare_started", "status": "", "model_attempts": 0,
                }}, "notification": "pending", "notification_attempts": 0,
            })
            remote_status = {"recA": "待分析（已入选未处理）"}
            prepared_calls, retry_calls = [], []

            def prepare_record(profile_root, batch_id, record_id):
                prepared_calls.append(batch_id)
                self.assertEqual(batch_id, BATCH_A)
                remote_status[record_id] = "分析中（后台处理中）"
                candidate = {
                    "record_id": record_id, "title_translation_source": "title",
                    "transcript": "speech", "video_tags": "#x",
                    "subtitle_source": "原生字幕（TikHub同次响应）",
                    "final_status": "分析中（后台处理中）", "final_reason": "",
                }
                write_prepared_record(profile_root, batch_id, candidate)
                return candidate

            def complete(_root, batch_id, record_id):
                self.assertEqual(batch_id, BATCH_A)
                remote_status[record_id] = "已完成（全部字段已验证）"
                return {"record_id": record_id, "status": remote_status[record_id]}

            results = dispatch_profile(
                root, prepare_record=prepare_record,
                prepare=lambda *_: self.fail("batch prepare must not run"),
                generate=lambda _candidate: {
                    "标题翻译": "标题", "口播内容摘要": "摘要",
                    "字幕翻译": "字幕", "建议搜索标签": "#one #two #three",
                }, complete=complete,
                analysis_status=lambda _root, _batch, record_id: remote_status[record_id],
                retry_record=lambda *_args: retry_calls.append(_args),
                notify=lambda _summary: True,
            )

            self.assertEqual(prepared_calls, [BATCH_A])
            self.assertEqual(retry_calls, [])
            self.assertEqual(remote_status["recA"], "已完成（全部字段已验证）")
            self.assertEqual([item["status"] for item in results], ["notified", "notified"])

    def test_batch_listing_is_sorted_and_ignores_invalid_files(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            queue = root / "state/candidate-analysis/queue"
            queue.mkdir(parents=True)
            for name in (f"{BATCH_B}.json", "invalid.json", f"{BATCH_A}.json"):
                (queue / name).write_text("{}", encoding="utf-8")
            self.assertEqual(list_batch_ids(root, "queue"), [BATCH_A, BATCH_B])

    def test_pending_failure_notice_does_not_block_a_new_job(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            create_failure_notification(root, BATCH_A, {
                "batchId": BATCH_A, "total": 0, "records": [],
            })
            queue = root / "state/candidate-analysis/queue"
            queue.mkdir(parents=True, exist_ok=True)
            (queue / f"{BATCH_B}.json").write_text(json.dumps({
                "batchId": BATCH_B, "baseToken": "secretbase", "tableId": "tblA",
                "records": [{"recordId": "recA", "rawTags": [], "videoTags": "#x"}],
            }), encoding="utf-8")

            def prepare(profile_root, batch_id):
                prepared = {"candidates": [], "skipped_record_ids": ["recA"]}
                write_prepared(profile_root, batch_id, prepared)
                return prepared

            notices = []
            result = dispatch_profile(
                root, prepare=prepare, generate=lambda *_: None,
                complete=lambda *_: None,
                notify=lambda summary: notices.append(summary["batchId"]) or True,
            )
            self.assertEqual([item["status"] for item in result], [
                "failure_notified", "notified",
            ])
            self.assertEqual(notices, [BATCH_A, BATCH_B])

    def test_lock_is_reusable_after_another_process_releases_it(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            locks = root / "state/candidate-analysis/locks"
            locks.mkdir(parents=True)
            lock_path = locks / "dispatcher.lock"
            code = (
                "import sys; from pathlib import Path; "
                "from automation.candidate_analysis.dispatch_lock import dispatcher_lock; "
                "cm=dispatcher_lock(Path(sys.argv[1]),Path(sys.argv[2])); cm.__enter__(); "
                "print('locked',flush=True); input(); cm.__exit__(None,None,None)"
            )
            child = subprocess.Popen(
                [sys.executable, "-c", code, str(root), str(lock_path)],
                cwd=Path(__file__).resolve().parents[1], stdin=subprocess.PIPE,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
            )
            try:
                self.assertEqual(child.stdout.readline().strip(), "locked")
                _stdout, stderr = child.communicate("\n", timeout=5)
                self.assertEqual(child.returncode, 0, stderr)
                with dispatcher_lock(root, lock_path):
                    self.assertTrue(lock_path.exists())
            finally:
                if child.poll() is None:
                    child.kill()
                    child.wait()

    def test_second_process_waits_for_lock_then_drains_new_job(self):
        if os.name != "nt":
            self.skipTest("Windows LK_LOCK contract")
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            locks = root / "state/candidate-analysis/locks"
            locks.mkdir(parents=True)
            lock_path = locks / "dispatcher.lock"
            code = (
                "import sys\nfrom pathlib import Path\n"
                "from automation.candidate_analysis.dispatch_lock import dispatcher_lock\n"
                "with dispatcher_lock(Path(sys.argv[1]),Path(sys.argv[2])):\n"
                " print('acquired',flush=True)\n"
            )
            with dispatcher_lock(root, lock_path):
                child = subprocess.Popen(
                    [sys.executable, "-c", code, str(root), str(lock_path)],
                    cwd=Path(__file__).resolve().parents[1], stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE, text=True,
                )
                with self.assertRaises(subprocess.TimeoutExpired):
                    child.communicate(timeout=11.25)
                self.assertIsNone(child.poll())
            stdout, stderr = child.communicate(timeout=5)
            self.assertEqual(child.returncode, 0, stderr)
            self.assertIn("acquired", stdout)


if __name__ == "__main__":
    unittest.main()
