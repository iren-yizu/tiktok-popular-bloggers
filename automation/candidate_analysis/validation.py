import re
from collections.abc import Mapping
from automation.candidate_analysis.recovery import RETRY_STATUS, set_retry_verified
from automation.candidate_analysis.safe_json import ClaimRestoreError


MODEL_FIELD_NAMES = {
    "标题翻译", "口播内容摘要", "字幕翻译", "建议搜索标签",
}
_TAG = re.compile(r"#[a-z0-9_]+")
_ENGLISH_LETTER = re.compile(r"[a-z]")
_RECORD_ID = re.compile(r"rec[A-Za-z0-9]+")
_CANDIDATE_FIELDS = {
    "record_id", "title_translation_source", "transcript", "video_tags",
    "subtitle_source", "final_status", "final_reason",
}
ANALYZING_STATUS = "分析中（后台处理中）"
COMPLETED_STATUS = "已完成（全部字段已验证）"
MANUAL_STATUS = "待人工补充（缺封面/媒体/字幕）"


def validate_model_fields(fields):
    if not isinstance(fields, Mapping):
        raise ValueError("模型字段集合不符合要求")
    try:
        source = dict(fields)
    except Exception:
        raise ValueError("模型字段集合不符合要求") from None
    if set(source) != MODEL_FIELD_NAMES:
        raise ValueError("模型字段集合不符合要求")
    if any(type(source[name]) is not str for name in MODEL_FIELD_NAMES):
        raise ValueError("模型字段值必须全部是字符串")
    if "\n" in source["建议搜索标签"] or "\r" in source["建议搜索标签"]:
        raise ValueError("建议搜索标签必须只有一行")
    validated = {name: source[name].strip() for name in MODEL_FIELD_NAMES}
    if "#" in validated["标题翻译"]:
        raise ValueError("标题翻译不得包含 hashtag")
    if not validated["口播内容摘要"] or not validated["字幕翻译"]:
        raise ValueError("摘要和字幕翻译不得为空")
    tag_line = validated["建议搜索标签"]
    tags = tag_line.split(" ")
    valid_tags = (
        len(tags) == 3
        and len(set(tags)) == 3
        and tag_line == " ".join(tags)
        and all(_TAG.fullmatch(tag) and _ENGLISH_LETTER.search(tag) for tag in tags)
    )
    if not valid_tags:
        raise ValueError("建议搜索标签格式不符合要求")
    return validated


def validate_prepared_batch(prepared_batch):
    if not isinstance(prepared_batch, Mapping) or set(prepared_batch) != {
        "candidates", "skipped_record_ids",
    }:
        raise ValueError("prepared batch 顶层结构不符合要求")
    candidates = prepared_batch["candidates"]
    skipped = prepared_batch["skipped_record_ids"]
    if not isinstance(candidates, list) or not isinstance(skipped, list):
        raise ValueError("prepared batch 列表结构不符合要求")
    copied_candidates = []
    record_ids = []
    for source in candidates:
        if not isinstance(source, Mapping) or set(source) != _CANDIDATE_FIELDS:
            raise ValueError("prepared candidate 字段结构不符合要求")
        if any(not isinstance(source[name], str) for name in _CANDIDATE_FIELDS):
            raise ValueError("prepared candidate 字段值必须是字符串")
        if not _RECORD_ID.fullmatch(source["record_id"]):
            raise ValueError("prepared candidate record ID 格式无效")
        if source["final_status"] not in {ANALYZING_STATUS, MANUAL_STATUS, RETRY_STATUS}:
            raise ValueError("prepared candidate 状态不可完成")
        copied_candidates.append(dict(source))
        record_ids.append(source["record_id"])
    for record_id in skipped:
        if not isinstance(record_id, str) or not _RECORD_ID.fullmatch(record_id):
            raise ValueError("prepared skipped record ID 格式无效")
        record_ids.append(record_id)
    if len(record_ids) != len(set(record_ids)):
        raise ValueError("prepared batch 包含重复 record ID")
    return copied_candidates, list(skipped)


def _selected_candidate(prepared_batch, base, record_id):
    candidates, skipped = validate_prepared_batch(prepared_batch)
    for prepared_record_id in [
        *(item["record_id"] for item in candidates), *skipped,
    ]:
        if prepared_record_id != record_id:
            base.require_allowed(prepared_record_id)
    matches = [item for item in candidates if item["record_id"] == record_id]
    if record_id in skipped or len(matches) != 1:
        raise ValueError("命令 record ID 未唯一对应可处理候选")
    return matches[0]


def raise_complete_failure(base, record_id, error):
    reason = f"complete阶段失败：{type(error).__name__}"
    set_retry_verified(base, record_id, reason)
    if isinstance(error, ClaimRestoreError):
        raise error from None
    safe_type = ValueError if isinstance(error, ValueError) else RuntimeError
    raise safe_type(f"记录 {record_id} complete阶段失败：{type(error).__name__}") from None


def complete_candidate(prepared_batch, model_fields, base, record_id):
    if not isinstance(record_id, str) or not _RECORD_ID.fullmatch(record_id):
        raise ValueError("命令 record ID 格式无效")
    try:
        base.require_allowed(record_id)
        candidate = _selected_candidate(prepared_batch, base, record_id)
        status = candidate["final_status"]
        deterministic = {
            "视频标签": candidate["video_tags"],
            "字幕来源": candidate["subtitle_source"],
            "分析说明": None if status == ANALYZING_STATUS else candidate["final_reason"],
        }
        has_transcript = bool(candidate["transcript"].strip())
        if has_transcript:
            fields = {**validate_model_fields(model_fields), **deterministic}
        else:
            if not isinstance(model_fields, Mapping) or model_fields:
                raise ValueError("无字幕候选的模型字段必须为空 mapping")
            fields = deterministic
        if status == ANALYZING_STATUS:
            base.update_fields(record_id, fields)
            base.verify_fields(record_id, {**fields, "首帧截图": True})
            base.update_fields(record_id, {"分析状态": COMPLETED_STATUS})
            base.verify_fields(record_id, {"分析状态": COMPLETED_STATUS})
            return {"record_id": record_id, "status": COMPLETED_STATUS}
        fields = {**deterministic, "分析状态": status}
        if has_transcript:
            fields = {**validate_model_fields(model_fields), **fields}
        base.update_fields(record_id, fields)
        base.verify_fields(record_id, fields)
        return {"record_id": record_id, "status": status}
    except BaseException as error:
        raise_complete_failure(base, record_id, error)
