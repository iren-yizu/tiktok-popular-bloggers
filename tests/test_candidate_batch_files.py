import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from automation.candidate_analysis.batch_files import (
    MAX_JSON_BYTES, delete_model_result, ensure_result_directory, load_job,
    load_model_result, load_prepared,
    validate_batch_id, validate_profile_root, validate_record_id,
    write_prepared,
)


BATCH_ID = "11111111-1111-4111-8111-111111111111"
TOKEN = "privatebasetoken"


def job(**overrides):
    return {
        "batchId": BATCH_ID, "baseToken": TOKEN, "tableId": "tblCandidate",
        "records": [{
            "recordId": "recA", "title": "private title",
            "coverUrl": "https://cdn.example/cover?token=SECRET",
            "mediaUrl": "https://cdn.example/media?token=SECRET",
            "nativeCaptionText": "private transcript", "rawTags": [],
            "videoTags": "#RealTag",
        }],
        **overrides,
    }


class CandidateBatchFileTests(unittest.TestCase):
    def setUp(self):
        self.temporary_directory = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary_directory.name).resolve()
        self.job_dir = self.root / "state/candidate-analysis/processing"
        self.result_dir = self.root / f"tmp/candidate-analysis-results/{BATCH_ID}"
        self.job_dir.mkdir(parents=True)

    def tearDown(self):
        self.temporary_directory.cleanup()

    def write_job(self, value):
        path = self.job_dir / f"{BATCH_ID}.json"
        path.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")
        return path

    def write_result(self, record_id, value):
        self.result_dir.mkdir(parents=True, exist_ok=True)
        path = self.result_dir / f"{record_id}.json"
        path.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")
        return path

    def test_validates_canonical_ids_and_existing_absolute_profile_root(self):
        self.assertEqual(validate_batch_id(BATCH_ID), BATCH_ID)
        self.assertEqual(validate_record_id("recA1"), "recA1")
        self.assertEqual(validate_profile_root(str(self.root)), self.root)
        for value in ("", "11111111-1111-4111-8111-11111111111A", "{11111111-1111-4111-8111-111111111111}"):
            with self.assertRaises(ValueError):
                validate_batch_id(value)
        for value in ("rec", "rec-a", "videoA", "rec A"):
            with self.assertRaises(ValueError):
                validate_record_id(value)
        with self.assertRaises(ValueError):
            validate_profile_root("relative/profile")

    def test_loads_only_fixed_strict_job_and_returns_safe_allowlist(self):
        self.write_job(job())

        loaded, record_ids = load_job(self.root, BATCH_ID)

        self.assertEqual(loaded, job())
        self.assertEqual(record_ids, frozenset({"recA"}))
        for invalid in [
            job(batchId="22222222-2222-4222-8222-222222222222"),
            job(baseToken=""), job(tableId="table"), job(records=[]),
            {**job(), "unexpected": True},
        ]:
            self.write_job(invalid)
            with self.assertRaises(ValueError) as raised:
                load_job(self.root, BATCH_ID)
            self.assertNotIn(TOKEN, str(raised.exception))
            self.assertNotIn("private title", str(raised.exception))

    def test_rejects_invalid_oversized_and_symlink_json_without_leaks(self):
        path = self.write_job("not an object")
        with self.assertRaises(ValueError):
            load_job(self.root, BATCH_ID)
        path.write_bytes(b"{" + b"x" * (1024 * 1024) + b"}")
        with self.assertRaises(ValueError):
            load_job(self.root, BATCH_ID)

        path.unlink()
        outside = self.root / "outside.json"
        outside.write_text(json.dumps(job()), encoding="utf-8")
        try:
            os.symlink(outside, path)
        except OSError:
            with patch("pathlib.Path.is_symlink", return_value=True):
                with self.assertRaises(ValueError):
                    load_job(self.root, BATCH_ID)
        else:
            with self.assertRaises(ValueError):
                load_job(self.root, BATCH_ID)

    def test_prepared_is_atomic_safe_json_and_requires_strict_read_shape(self):
        safe = {"candidates": [], "skipped_record_ids": ["recA"]}

        output_path = write_prepared(self.root, BATCH_ID, safe)

        self.assertEqual(
            output_path,
            self.root / f"state/candidate-analysis/prepared/{BATCH_ID}.json",
        )
        self.assertEqual(load_prepared(self.root, BATCH_ID), safe)
        self.assertNotIn(TOKEN, output_path.read_text(encoding="utf-8"))
        self.assertEqual(list(output_path.parent.glob("*.tmp")), [])
        output_path.write_text(json.dumps({**safe, "extra": 1}), encoding="utf-8")
        with self.assertRaises(ValueError):
            load_prepared(self.root, BATCH_ID)

        unsafe_candidate = {
            "record_id": "recA", "title_translation_source": "title",
            "transcript": "caption", "video_tags": "", "subtitle_source": "source",
            "final_status": "分析中（后台处理中）", "final_reason": "",
            "coverUrl": "https://cdn.example/private?token=SECRET",
        }
        with self.assertRaises(ValueError):
            write_prepared(self.root, BATCH_ID, {
                "candidates": [unsafe_candidate], "skipped_record_ids": [],
            })

    def test_oversized_prepared_never_creates_or_replaces_target(self):
        safe = {"candidates": [], "skipped_record_ids": ["recA"]}
        original = write_prepared(self.root, BATCH_ID, safe).read_bytes()
        oversized = {"candidates": [{
            "record_id": "recA", "title_translation_source": "",
            "transcript": "汉" * MAX_JSON_BYTES, "video_tags": "",
            "subtitle_source": "原生字幕（TikHub同次响应）",
            "final_status": "分析中（后台处理中）", "final_reason": "",
        }], "skipped_record_ids": []}
        fresh_batch = "22222222-2222-4222-8222-222222222222"

        with self.assertRaises(ValueError):
            write_prepared(self.root, fresh_batch, oversized)
        fresh_target = self.root / f"state/candidate-analysis/prepared/{fresh_batch}.json"
        self.assertFalse(fresh_target.exists())
        with self.assertRaises(ValueError):
            write_prepared(self.root, BATCH_ID, oversized)
        self.assertEqual((self.root / f"state/candidate-analysis/prepared/{BATCH_ID}.json").read_bytes(), original)

    def test_result_directory_is_created_and_rejects_a_file(self):
        self.assertEqual(ensure_result_directory(self.root, BATCH_ID), self.result_dir)
        self.assertTrue(self.result_dir.is_dir())
        self.assertEqual(ensure_result_directory(self.root, BATCH_ID), self.result_dir)
        other_batch = "22222222-2222-4222-8222-222222222222"
        blocked = self.result_dir.parent / other_batch
        blocked.write_text("not a directory", encoding="utf-8")
        with self.assertRaises(ValueError):
            ensure_result_directory(self.root, other_batch)
        with patch("pathlib.Path.is_symlink", return_value=True):
            with self.assertRaises(ValueError):
                ensure_result_directory(self.root, other_batch)

    def test_model_result_uses_fixed_record_path_and_can_be_deleted(self):
        expected = {
            "标题翻译": "中文", "口播内容摘要": "摘要",
            "字幕翻译": "翻译", "建议搜索标签": "#one #two #three",
        }
        path = self.write_result("recA", expected)

        self.assertEqual(load_model_result(self.root, BATCH_ID, "recA"), expected)
        delete_model_result(self.root, BATCH_ID, "recA")
        self.assertFalse(path.exists())
        with self.assertRaises(ValueError):
            load_model_result(self.root, BATCH_ID, "recA")

    def test_delete_result_rejects_record_path_injection(self):
        self.result_dir.mkdir(parents=True)
        outside = self.result_dir.parent / "outside.json"
        outside.write_text("{}", encoding="utf-8")

        with self.assertRaises(ValueError):
            delete_model_result(self.root, BATCH_ID, "../outside")

        self.assertTrue(outside.exists())


if __name__ == "__main__":
    unittest.main()
