import json
import os
import tempfile
from collections.abc import Mapping
from contextlib import contextmanager
from pathlib import Path

from automation.candidate_analysis.safe_directory import locked_verified_directory
from automation.candidate_analysis.safe_json import (
    MAX_JSON_BYTES, claimed_mapping, read_mapping,
)
from automation.candidate_analysis.safe_payload import fdopen_binary_writer
from automation.candidate_analysis.validation import validate_prepared_batch
from automation.candidate_analysis.job_validation import (
    job_record_ids as _job_record_ids, validate_batch_id, validate_job,
    validate_profile_root, validate_record_id,
)

_MODEL_FIELDS = {"标题翻译", "口播内容摘要", "字幕翻译", "建议搜索标签"}

def _read_json(profile_root, *parts):
    return read_mapping(validate_profile_root(profile_root), *parts)

def _ensure_fixed_directory(root, parts):
    current = root
    for part in parts:
        current = current / part
        if current.is_symlink():
            raise ValueError("prepared batch 目录不能是 symlink")
        if current.exists():
            if not current.is_dir() or not current.resolve().is_relative_to(root):
                raise ValueError("prepared batch 目录越界")
        else:
            current.mkdir()
    return current

def ensure_result_directory(profile_root, batch_id):
    root = validate_profile_root(profile_root)
    validate_batch_id(batch_id)
    return _ensure_fixed_directory(
        root, ("tmp", "candidate-analysis-results", batch_id)
    )

def load_job(profile_root, batch_id):
    validate_batch_id(batch_id)
    value = _read_json(
        profile_root, "state", "candidate-analysis", "processing", f"{batch_id}.json"
    )
    validated = validate_job(value)
    if validated["batchId"] != batch_id:
        raise ValueError("job batch ID 无效")
    return validated, _job_record_ids(validated["records"])


def load_prepared(profile_root, batch_id):
    validate_batch_id(batch_id)
    value = _read_json(
        profile_root, "state", "candidate-analysis", "prepared", f"{batch_id}.json"
    )
    if set(value) != {"candidates", "skipped_record_ids"}:
        raise ValueError("prepared batch 顶层结构无效")
    if not isinstance(value["candidates"], list) or not isinstance(value["skipped_record_ids"], list):
        raise ValueError("prepared batch 列表结构无效")
    validate_prepared_batch(value)
    return value


def write_prepared(profile_root, batch_id, prepared_batch):
    root = validate_profile_root(profile_root)
    validate_batch_id(batch_id)
    if not isinstance(prepared_batch, Mapping) or set(prepared_batch) != {
        "candidates", "skipped_record_ids",
    }:
        raise ValueError("prepared batch 顶层结构无效")
    validate_prepared_batch(prepared_batch)
    encoded = json.dumps(
        dict(prepared_batch), ensure_ascii=False, separators=(",", ":")
    ).encode("utf-8")
    if len(encoded) > MAX_JSON_BYTES:
        raise ValueError("prepared batch JSON 超过大小限制")
    parent = _ensure_fixed_directory(root, ("state", "candidate-analysis", "prepared"))
    target = parent / f"{batch_id}.json"
    if target.is_symlink():
        raise ValueError("prepared batch 目标不能是 symlink")
    with locked_verified_directory(root, parent):
        descriptor, temporary_name = tempfile.mkstemp(
            prefix=f".{batch_id}.", suffix=".tmp", dir=parent,
        )
        temporary_path = Path(temporary_name)
        operation_error = None
        try:
            output = fdopen_binary_writer(descriptor)
            with output:
                output.write(encoded)
                output.flush()
                os.fsync(output.fileno())
            os.replace(temporary_path, target)
        except BaseException as error:
            operation_error = error
            raise
        finally:
            try:
                temporary_path.unlink(missing_ok=True)
            except BaseException:
                if operation_error is None:
                    raise
                operation_error.add_note("清理 prepared 临时文件失败")
    return target


def load_model_result(profile_root, batch_id, record_id):
    validate_batch_id(batch_id)
    validate_record_id(record_id)
    value = _read_json(
        profile_root, "tmp", "candidate-analysis-results", batch_id, f"{record_id}.json"
    )
    if set(value) not in (set(), _MODEL_FIELDS):
        raise ValueError("model result 字段集合无效")
    if any(not isinstance(field_value, str) for field_value in value.values()):
        raise ValueError("model result 字段值必须是字符串")
    return value


@contextmanager
def claim_model_result(profile_root, batch_id, record_id):
    validate_batch_id(batch_id)
    validate_record_id(record_id)
    root = validate_profile_root(profile_root)
    with claimed_mapping(
        root, "tmp", "candidate-analysis-results", batch_id, f"{record_id}.json"
    ) as value:
        if set(value) not in (set(), _MODEL_FIELDS):
            raise ValueError("model result 字段集合无效")
        if any(type(field_value) is not str for field_value in value.values()):
            raise ValueError("model result 字段值必须是字符串")
        yield value


def delete_model_result(profile_root, batch_id, record_id):
    with claim_model_result(profile_root, batch_id, record_id):
        pass
