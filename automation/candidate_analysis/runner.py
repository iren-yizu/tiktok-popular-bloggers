import re
from collections.abc import Mapping
from automation.candidate_analysis.cover import upload_cover_to_base
from automation.candidate_analysis.media import is_http_url
from automation.candidate_analysis.recovery import (
    RETRY_STATUS, safe_recovery_failure, set_retry_verified,
)
from automation.candidate_analysis.validation import complete_candidate
PENDING_STATUS = "待分析（已入选未处理）"
ANALYZING_STATUS = "分析中（后台处理中）"
COMPLETED_STATUS = "已完成（全部字段已验证）"
MANUAL_STATUS = "待人工补充（缺封面/媒体/字幕）"
NATIVE_SUBTITLE_SOURCE = "原生字幕（TikHub同次响应）"
WHISPER_SUBTITLE_SOURCE = "本机转写（Whisper）"
NO_SUBTITLE_SOURCE = "无可用字幕（待人工）"
_RECORD_ID = re.compile(r"^rec[A-Za-z0-9]+$")
_RECORD_FIELDS = {
    "recordId", "title", "coverUrl", "mediaUrl", "nativeCaptionText",
    "rawTags", "videoTags",
}
class ManifestError(ValueError):
    pass
def _validated_records(manifest):
    if not isinstance(manifest, Mapping):
        raise ManifestError("manifest 必须是 mapping")
    if set(manifest) != {"records"}:
        raise ManifestError("manifest 顶层只允许 records 字段")
    records = manifest.get("records")
    if not isinstance(records, list) or not records:
        raise ManifestError("manifest.records 必须是非空列表")
    validated = []
    seen_record_ids = set()
    text_fields = ("title", "coverUrl", "mediaUrl", "nativeCaptionText")
    for index, source in enumerate(records):
        if not isinstance(source, Mapping):
            raise ManifestError(f"records[{index}] 必须是 mapping")
        unknown_fields = set(source) - _RECORD_FIELDS
        if unknown_fields:
            raise ManifestError(f"records[{index}] 包含不允许字段")
        record_id = source.get("recordId")
        if not isinstance(record_id, str) or not _RECORD_ID.fullmatch(record_id):
            raise ManifestError(f"records[{index}].recordId 必须匹配 rec 后跟英文字母或数字")
        if record_id in seen_record_ids:
            raise ManifestError(f"manifest.records 包含重复 recordId：{record_id}")
        seen_record_ids.add(record_id)
        if "videoTags" not in source or not isinstance(source["videoTags"], str):
            raise ManifestError(f"records[{index}].videoTags 必须存在且为字符串")
        raw_tags = source.get("rawTags")
        if not isinstance(raw_tags, list):
            raise ManifestError(f"records[{index}].rawTags 必须存在且为字符串列表")
        invalid_tag_index = next((tag_index for tag_index, tag in enumerate(raw_tags)
                                  if not isinstance(tag, str)), None)
        if invalid_tag_index is not None:
            raise ManifestError(f"records[{index}].rawTags[{invalid_tag_index}] 必须是字符串")
        for field_name in text_fields:
            value = source.get(field_name)
            if value is not None and not isinstance(value, str):
                raise ManifestError(f"records[{index}].{field_name} 必须是字符串或 null")
        validated.append({
            "record_id": record_id,
            "title": source.get("title") or "",
            "cover_url": source.get("coverUrl") or "",
            "media_url": source.get("mediaUrl") or "",
            "native_caption": source.get("nativeCaptionText") or "",
            "video_tags": source["videoTags"],
        })
    return validated
def _safe_failure(stage, error):
    return f"{stage}失败：{type(error).__name__}"
def _retry_twice(operation, stage):
    last_error = None
    for _attempt in range(2):
        try:
            return True, operation(), ""
        except Exception as error:
            last_error = error
    return False, None, f"{_safe_failure(stage, last_error)}；已尝试2次"
def _upload_cover(upload_cover, record_id, cover_url):
    result = upload_cover(record_id, cover_url)
    if result is not True:
        raise TypeError("封面上传必须明确返回 True")
    return result

def _transcribe_text(transcribe, media_url):
    transcript = transcribe(media_url)
    if not isinstance(transcript, str):
        raise TypeError("转写结果必须是字符串")
    return transcript

def _prepare_record(source, transcribe, upload_cover):
    failures = []
    missing = []

    cover_url = source["cover_url"]
    if is_http_url(cover_url):
        cover_ready, _ignored, reason = _retry_twice(
            lambda: _upload_cover(upload_cover, source["record_id"], cover_url),
            "封面上传",
        )
        if not cover_ready:
            failures.append(reason)
    else:
        cover_ready = False
        missing.append("缺少封面")

    native_caption = source["native_caption"].strip()
    media_ready = is_http_url(source["media_url"])
    if not media_ready:
        missing.append("缺少媒体")
    if native_caption:
        transcript = native_caption
        subtitle_source = NATIVE_SUBTITLE_SOURCE
    elif media_ready:
        transcribed, transcript_result, reason = _retry_twice(
            lambda: _transcribe_text(transcribe, source["media_url"]),
            "媒体下载或转写",
        )
        if not transcribed:
            transcript = ""
            subtitle_source = NO_SUBTITLE_SOURCE
            failures.append(reason)
        else:
            transcript = transcript_result.strip()
            subtitle_source = WHISPER_SUBTITLE_SOURCE if transcript else NO_SUBTITLE_SOURCE
            if not transcript:
                missing.append("转写成功但为空或无语音")
    else:
        transcript = ""
        subtitle_source = NO_SUBTITLE_SOURCE
        missing.append("无可用字幕")

    if failures:
        final_status = RETRY_STATUS
        final_reason = "；".join(failures + missing)
    elif missing:
        final_status = MANUAL_STATUS
        final_reason = "；".join(missing)
    else:
        final_status = ANALYZING_STATUS
        final_reason = ""
    return {
        "record_id": source["record_id"],
        "title_translation_source": source["title"],
        "transcript": transcript,
        "video_tags": source["video_tags"],
        "subtitle_source": subtitle_source,
        "final_status": final_status,
        "final_reason": final_reason,
    }

def prepare_batch(manifest, base, *, transcribe, upload_cover=None):
    candidates = []
    skipped_record_ids = []
    pending_record_ids = []
    try:
        failure_stage = "清单校验"
        if upload_cover is None:
            upload_cover = lambda record_id, url: upload_cover_to_base(base, record_id, url)
        records = _validated_records(manifest)
        failure_stage = "Base边界"
        for source in records:
            base.require_allowed(source["record_id"])
        for source in records:
            failure_stage = "Base生命周期"
            record_id = source["record_id"]
            if base.analysis_status(record_id) == COMPLETED_STATUS:
                skipped_record_ids.append(record_id)
                continue
            pending_record_ids.append(record_id)
            base.update_fields(record_id, {
                "分析状态": ANALYZING_STATUS, "分析说明": None,
            })
            failure_stage = "候选素材处理"
            candidate = _prepare_record(source, transcribe, upload_cover)
            if (candidate["final_status"] != ANALYZING_STATUS
                    and not candidate["transcript"]):
                failure_stage = "Base生命周期"
                terminal_fields = {"分析状态": candidate["final_status"],
                                   "分析说明": candidate["final_reason"]}
                base.update_fields(record_id, terminal_fields)
                base.verify_fields(record_id, terminal_fields)
                pending_record_ids.remove(record_id)
            candidates.append(candidate)
    except BaseException as error:
        if isinstance(error, ManifestError):
            raise error from None
        recovery_failures = []
        recovery_reason = _safe_failure(failure_stage, error)
        for record_id in pending_record_ids:
            try:
                set_retry_verified(base, record_id, recovery_reason)
            except BaseException as recovery_error:
                recovery_failures.append(safe_recovery_failure(record_id, recovery_error))
        if recovery_failures:
            failed_records = ", ".join(recovery_failures)
            raise RuntimeError(f"恢复分析状态失败：{failed_records}") from None
        safe_type = type(error) if isinstance(error, (KeyboardInterrupt, SystemExit, ValueError)) else RuntimeError
        raise safe_type(recovery_reason) from None
    return {"candidates": candidates, "skipped_record_ids": skipped_record_ids}
