import contextlib
import io
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from automation.run_candidate_analysis import (
    build_parser, main, run_analysis_status, run_complete, run_prepare,
    run_prepare_record, run_recover_batch, run_set_retry,
)
from tests.candidate_cli_fake import FakeBase
from tests.test_candidate_batch_files import BATCH_ID, job
from automation.candidate_analysis.prepared_files import load_prepared_record
class CandidateCliTests(unittest.TestCase):
    def setUp(self):
        self.temporary_directory = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary_directory.name).resolve()
        self.environment = patch.dict(os.environ, {
            "HERMES_HOME": str(self.root), "CANDIDATE_ANALYSIS_BATCH_ID": BATCH_ID,
            "CANDIDATE_ANALYSIS_SKILL": "tiktok-feishu-monitor",
        })
        self.environment.start()
        self.job_dir = self.root / "state/candidate-analysis/processing"
        self.result_dir = self.root / f"tmp/candidate-analysis-results/{BATCH_ID}"
        self.job_dir.mkdir(parents=True)
        self.job_path = self.job_dir / f"{BATCH_ID}.json"
        self.job_path.write_text(json.dumps(job( records=[{
            "recordId": "recA", "title": "", "coverUrl": "", "mediaUrl": "",
            "nativeCaptionText": "", "rawTags": [], "videoTags": "",
        }]), ensure_ascii=False), encoding="utf-8")
    def tearDown(self):
        self.environment.stop()
        self.temporary_directory.cleanup()
    def test_parser_exposes_only_fixed_prepare_and_complete_arguments(self):
        parser = build_parser()
        prepare = parser.parse_args([
            "prepare", "--profile-root", str(self.root), "--batch-id", BATCH_ID,
        ])
        complete = parser.parse_args([
            "complete", "--profile-root", str(self.root), "--batch-id", BATCH_ID,
            "--record-id", "recA",
        ])
        self.assertEqual(prepare.command, "prepare")
        self.assertEqual(complete.record_id, "recA")
        for forbidden in ("--path", "--job-path", "--base-token", "--model-result"):
            with self.subTest(forbidden=forbidden), contextlib.redirect_stderr(io.StringIO()):
                with self.assertRaises(SystemExit):
                    parser.parse_args([
                        "prepare", "--profile-root", str(self.root),
                        "--batch-id", BATCH_ID, forbidden, "private",
                    ])
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr), self.assertRaises(SystemExit):
            parser.parse_args(["https://private.example/title?token=SECRET"])
        self.assertNotIn("SECRET", stderr.getvalue())
        self.assertNotIn("http", stderr.getvalue())
    def test_prepare_loads_fixed_job_builds_allowlist_and_atomically_writes_safe_output(self):
        factory_calls = []
        def base_factory(base_token, table_id, allowed_record_ids, *, project_root):
            factory_calls.append((base_token, table_id, frozenset(allowed_record_ids), project_root))
            return FakeBase(allowed_record_ids)
        result = run_prepare(
            str(self.root), BATCH_ID, base_factory=base_factory,
            transcribe=lambda _url: self.fail("no real transcription"),
        )
        prepared_path = self.root / f"state/candidate-analysis/prepared/{BATCH_ID}.json"
        self.assertEqual(json.loads(prepared_path.read_text(encoding="utf-8")), result)
        self.assertEqual(factory_calls[0][:3], (
            "privatebasetoken", "tblCandidate", frozenset({"recA"}),
        ))
        serialized = json.dumps(result, ensure_ascii=False)
        self.assertNotIn("privatebasetoken", serialized)
        self.assertNotIn("cdn.example", serialized)
        self.assertTrue(self.result_dir.is_dir())
        prompt_target = self.result_dir / "recA.json"
        prompt_target.write_text("{}", encoding="utf-8")
        self.assertTrue(prompt_target.is_file())

    def test_prepare_record_persists_each_record_without_reprocessing_prior_record(self):
        second = {
            "recordId": "recB", "title": "", "coverUrl": "", "mediaUrl": "",
            "nativeCaptionText": "", "rawTags": [], "videoTags": "",
        }
        value = job(records=[json.loads(self.job_path.read_text())["records"][0], second])
        self.job_path.write_text(json.dumps(value), encoding="utf-8")
        base = FakeBase({"recA", "recB"})
        factory = lambda *_args, **_kwargs: base
        first = run_prepare_record(self.root, BATCH_ID, "recA", base_factory=factory,
                                   transcribe=lambda _url: "")
        self.assertEqual(first["record_id"], "recA")
        saved = run_prepare_record(self.root, BATCH_ID, "recB", base_factory=factory,
                                   transcribe=lambda _url: "")
        self.assertEqual(saved["record_id"], "recB")
        self.assertEqual(
            [load_prepared_record(self.root, BATCH_ID, item)["record_id"]
             for item in ("recA", "recB")],
            ["recA", "recB"],
        )

    def test_many_large_transcripts_are_stored_one_record_per_file(self):
        records = [{
            "recordId": f"rec{letter}", "title": "", "coverUrl": "",
            "mediaUrl": "", "nativeCaptionText": "字" * 50_000,
            "rawTags": [], "videoTags": "",
        } for letter in "ABCDEF"]
        self.job_path.write_text(
            json.dumps(job(records=records), ensure_ascii=False), encoding="utf-8",
        )
        base = FakeBase({item["recordId"] for item in records})

        for item in records:
            run_prepare_record(
                self.root, BATCH_ID, item["recordId"],
                base_factory=lambda *_args, **_kwargs: base,
                transcribe=lambda _url: self.fail("native text must skip transcription"),
            )

        prepared_directory = (
            self.root / "state/candidate-analysis/prepared" / BATCH_ID
        )
        files = sorted(prepared_directory.glob("rec*.json"))
        self.assertEqual(len(files), 6)
        self.assertTrue(all(path.stat().st_size < 1024 * 1024 for path in files))
        self.assertFalse((prepared_directory.parent / f"{BATCH_ID}.json").exists())

    def test_trusted_status_and_retry_only_use_fixed_job_allowlist(self):
        base = FakeBase({"recA"})
        factory = lambda *_args, **_kwargs: base
        self.assertEqual(run_analysis_status(self.root, BATCH_ID, "recA", base_factory=factory),
                         "待分析（已入选未处理）")
        run_set_retry(self.root, BATCH_ID, "recA", "safe reason", base_factory=factory)
        self.assertTrue(base.statuses["recA"].startswith("待重试"))

    def test_batch_recovery_only_changes_records_still_analyzing(self):
        second = {
            "recordId": "recB", "title": "", "coverUrl": "", "mediaUrl": "",
            "nativeCaptionText": "", "rawTags": [], "videoTags": "",
        }
        value = job(records=[json.loads(self.job_path.read_text())["records"][0], second])
        self.job_path.write_text(json.dumps(value), encoding="utf-8")
        base = FakeBase({"recA", "recB"})
        base.statuses.update(recA="分析中（后台处理中）", recB="已完成（全部字段已验证）")
        run_recover_batch(self.root, BATCH_ID, "batch failure",
                          base_factory=lambda *_args, **_kwargs: base)
        self.assertTrue(base.statuses["recA"].startswith("待重试"))
        self.assertTrue(base.statuses["recB"].startswith("已完成"))

    def test_batch_recovery_fails_fast_when_base_is_unavailable(self):
        records = [{
            "recordId": f"rec{letter}", "title": "", "coverUrl": "",
            "mediaUrl": "", "nativeCaptionText": "", "rawTags": [],
            "videoTags": "",
        } for letter in "ABCDE"]
        self.job_path.write_text(
            json.dumps(job(records=records)), encoding="utf-8",
        )

        class UnavailableBase(FakeBase):
            def __init__(self):
                super().__init__({item["recordId"] for item in records})
                self.status_calls = 0

            def analysis_status(self, record_id):
                self.status_calls += 1
                raise RuntimeError("private provider outage")

        base = UnavailableBase()
        with self.assertRaisesRegex(RuntimeError, "batch恢复中断：RuntimeError") as raised:
            run_recover_batch(
                self.root, BATCH_ID, "batch failure",
                base_factory=lambda *_args, **_kwargs: base,
            )
        self.assertEqual(base.status_calls, 1)
        self.assertNotIn("private provider outage", str(raised.exception))
    def test_prepare_write_failure_recovers_only_analyzing_records(self):
        bases = []
        prepared = {"candidates": [{
            "record_id": "recA", "title_translation_source": "", "transcript": "text",
            "video_tags": "", "subtitle_source": "原生字幕（TikHub同次响应）",
            "final_status": "分析中（后台处理中）", "final_reason": "",
        }], "skipped_record_ids": []}
        prepared_output = prepared
        def factory(_token, _table, allowed, *, project_root):
            bases.append(FakeBase(allowed))
            return bases[-1]
        def prepare_operation(_manifest, base, *, transcribe):
            self.assertTrue(self.result_dir.is_dir())
            base.update_fields("recA", {"分析状态": "分析中（后台处理中）"})
            return prepared_output
        with patch("automation.candidate_analysis.batch_files.os.replace", side_effect=OSError("secret URL")):
            with self.assertRaisesRegex(RuntimeError, "prepared落盘失败：OSError"):
                run_prepare(self.root, BATCH_ID, base_factory=factory,
                            transcribe=lambda _url: "", prepare_operation=prepare_operation)
        self.assertEqual(bases[0].updates[-1][1], {
            "分析状态": "待重试（下载/转写/模型/写回失败）",
            "分析说明": "prepared落盘失败：OSError",
        })
        bases.clear()
        prepared_output = {"candidates": prepared["candidates"]}
        with self.assertRaisesRegex(RuntimeError, "prepared落盘失败：ValueError"):
            run_prepare(self.root, BATCH_ID, base_factory=factory,
                        transcribe=lambda _url: "", prepare_operation=prepare_operation)
        self.assertEqual(bases[0].updates[-1][1]["分析状态"], "待重试（下载/转写/模型/写回失败）")
        bases.clear()
        prepared_output = prepared
        def failing_factory(_token, _table, allowed, *, project_root):
            bases.append(FakeBase(allowed, fail_retry=True))
            return bases[-1]
        with patch("automation.candidate_analysis.batch_files.os.replace", side_effect=OSError("secret")):
            with self.assertRaisesRegex(RuntimeError, "recA.*ConnectionError") as raised:
                run_prepare(self.root, BATCH_ID, base_factory=failing_factory,
                            transcribe=lambda _url: "", prepare_operation=prepare_operation)
        self.assertNotIn("SECRET", str(raised.exception))
    def test_complete_reads_fixed_files_deletes_result_only_after_success(self):
        self.result_dir.mkdir(parents=True)
        prepared_path = self.root / f"state/candidate-analysis/prepared/{BATCH_ID}.json"
        prepared_path.parent.mkdir(parents=True)
        prepared_value = {"candidates": [], "skipped_record_ids": ["recA"]}
        prepared_path.write_text(json.dumps(prepared_value), encoding="utf-8")
        result_path = self.result_dir / "recA.json"
        result_path.write_text("{}", encoding="utf-8")
        seen = []
        def base_factory(_token, _table, allowed, *, project_root):
            return FakeBase(allowed)
        def complete_operation(batch, model, _base, record_id):
            seen.append((batch, model, record_id))
            return {"record_id": record_id, "status": "待人工补充（缺封面/媒体/字幕）"}
        result = run_complete(
            self.root, BATCH_ID, "recA", base_factory=base_factory,
            complete_operation=complete_operation,
        )
        self.assertEqual(result["record_id"], "recA")
        self.assertEqual(seen, [(prepared_value, {}, "recA")])
        self.assertFalse(result_path.exists())
        result_path.write_text("{}", encoding="utf-8")
        with self.assertRaises(RuntimeError):
            run_complete(
                self.root, BATCH_ID, "recA", base_factory=base_factory,
                complete_operation=lambda *_args: (_ for _ in ()).throw(RuntimeError("fail")),
            )
        self.assertTrue(result_path.exists())
    def test_main_prints_only_safe_json_and_sanitizes_failures(self):
        safe = {"candidates": [], "skipped_record_ids": ["recA"]}
        stdout, stderr = io.StringIO(), io.StringIO()
        with patch("automation.run_candidate_analysis.run_prepare", return_value=safe):
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                exit_code = main([
                    "prepare", "--profile-root", str(self.root), "--batch-id", BATCH_ID,
                ])
        self.assertEqual(exit_code, 0)
        self.assertEqual(json.loads(stdout.getvalue()), safe)
        self.assertEqual(stderr.getvalue(), "")
        stdout, stderr = io.StringIO(), io.StringIO()
        secret = "privatebasetoken https://cdn.example private title transcript"
        with patch("automation.run_candidate_analysis.run_prepare", side_effect=RuntimeError(secret)):
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                exit_code = main([
                    "prepare", "--profile-root", str(self.root), "--batch-id", BATCH_ID,
                ])
        self.assertEqual(exit_code, 1)
        self.assertEqual(stdout.getvalue(), "")
        self.assertNotIn("privatebasetoken", stderr.getvalue())
        self.assertNotIn("http", stderr.getvalue())
        self.assertNotIn("title", stderr.getvalue())
    def test_invalid_result_recovers_record_and_keeps_file_for_retry(self):
        self.result_dir.mkdir(parents=True)
        prepared_path = self.root / f"state/candidate-analysis/prepared/{BATCH_ID}.json"
        prepared_path.parent.mkdir(parents=True)
        prepared_path.write_text(json.dumps({"candidates": [{
            "record_id": "recA", "title_translation_source": "private title",
            "transcript": "private transcript", "video_tags": "#RealTag",
            "subtitle_source": "原生字幕（TikHub同次响应）",
            "final_status": "分析中（后台处理中）", "final_reason": "",
        }], "skipped_record_ids": []}), encoding="utf-8")
        result_path = self.result_dir / "recA.json"
        result_path.write_text(json.dumps({"unexpected": "https://private.example/SECRET"}), encoding="utf-8")
        bases = []
        def factory(_token, _table, allowed, *, project_root):
            bases.append(FakeBase(allowed))
            return bases[-1]
        with self.assertRaises(ValueError) as raised:
            run_complete(self.root, BATCH_ID, "recA", base_factory=factory)
        self.assertTrue(result_path.exists())
        self.assertEqual(bases[0].updates[-1][1]["分析状态"], "待重试（下载/转写/模型/写回失败）")
        self.assertNotIn("SECRET", str(raised.exception))
if __name__ == "__main__":
    unittest.main()
