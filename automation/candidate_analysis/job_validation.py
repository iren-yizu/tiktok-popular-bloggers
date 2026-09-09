import json
import re
import uuid
from collections.abc import Mapping
from pathlib import Path

from automation.candidate_analysis.base_arguments import validate_base_token
from automation.candidate_analysis.safe_json import MAX_JSON_BYTES


RECORD_ID = re.compile(r"rec[A-Za-z0-9]+")
TABLE_ID = re.compile(r"tbl[A-Za-z0-9]+")
JOB_FIELDS = {"batchId", "baseToken", "tableId", "records"}
RECORD_FIELDS = {
    "recordId", "title", "coverUrl", "mediaUrl", "nativeCaptionText",
    "rawTags", "videoTags",
}
MAX_RECORDS = 500
MAX_TEXT = 200_000


def validate_batch_id(batch_id):
    if not isinstance(batch_id, str):
        raise ValueError("batch ID 必须是规范 UUID")
    try:
        parsed = uuid.UUID(batch_id)
    except (ValueError, AttributeError):
        raise ValueError("batch ID 必须是规范 UUID") from None
    if str(parsed) != batch_id:
        raise ValueError("batch ID 必须是规范 UUID")
    return batch_id


def validate_record_id(record_id):
    if not isinstance(record_id, str) or not RECORD_ID.fullmatch(record_id):
        raise ValueError("record ID 格式无效")
    return record_id


def validate_profile_root(profile_root):
    try:
        path = Path(profile_root)
    except TypeError:
        raise ValueError("profile root 必须是绝对存在目录") from None
    if not path.is_absolute() or not path.exists() or not path.is_dir():
        raise ValueError("profile root 必须是绝对存在目录")
    return path.resolve()


def job_record_ids(records):
    if not isinstance(records, list) or not records or len(records) > MAX_RECORDS:
        raise ValueError("job records 必须是非空列表")
    record_ids = []
    for source in records:
        if not isinstance(source, Mapping) or not set(source) <= RECORD_FIELDS:
            raise ValueError("job record 结构无效")
        if not {"recordId", "rawTags", "videoTags"} <= set(source):
            raise ValueError("job record 缺少必需字段")
        record_id, raw_tags = source["recordId"], source["rawTags"]
        validate_record_id(record_id)
        if not isinstance(raw_tags, list) or any(not isinstance(tag, str) for tag in raw_tags):
            raise ValueError("job rawTags 必须是字符串列表")
        if len(raw_tags) > 500 or any(len(tag) > 1_000 for tag in raw_tags):
            raise ValueError("job rawTags 超过限制")
        if not isinstance(source["videoTags"], str):
            raise ValueError("job videoTags 必须是字符串")
        if any(name in source and source[name] is not None and not isinstance(source[name], str)
               for name in ("title", "coverUrl", "mediaUrl", "nativeCaptionText")):
            raise ValueError("job 文本素材字段类型无效")
        if any(len(source.get(name) or "") > MAX_TEXT for name in (
            "title", "coverUrl", "mediaUrl", "nativeCaptionText", "videoTags",
        )):
            raise ValueError("job 文本素材超过限制")
        record_ids.append(record_id)
    if len(record_ids) != len(set(record_ids)):
        raise ValueError("job 包含重复 record ID")
    return frozenset(record_ids)


def validate_job(value):
    if not isinstance(value, Mapping) or set(value) != JOB_FIELDS:
        raise ValueError("job 顶层结构无效")
    validate_batch_id(value.get("batchId"))
    validate_base_token(value.get("baseToken"))
    if not isinstance(value.get("tableId"), str) or not TABLE_ID.fullmatch(value["tableId"]):
        raise ValueError("job table ID 格式无效")
    job_record_ids(value.get("records"))
    encoded = json.dumps(dict(value), ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if len(encoded) > MAX_JSON_BYTES:
        raise ValueError("job JSON 超过大小限制")
    return dict(value)
