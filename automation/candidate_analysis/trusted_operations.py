from automation.candidate_analysis.base_client import CandidateBaseClient
from automation.candidate_analysis.batch_files import (
    ensure_result_directory, load_job, validate_batch_id, validate_profile_root,
    validate_record_id,
)
from automation.candidate_analysis.media import transcribe_media_bounded
from automation.candidate_analysis.recovery import (
    RETRY_STATUS, safe_recovery_failure, set_retry_verified,
)
from automation.candidate_analysis.runner import prepare_batch
from automation.candidate_analysis.prepared_files import write_prepared_record
from automation.candidate_analysis.validation import ANALYZING_STATUS


def _build_base(job, allowed, factory, project_root):
    return factory(job["baseToken"], job["tableId"], allowed,
                   project_root=project_root)


def _job_record(job, record_id):
    matches = [record for record in job["records"] if record["recordId"] == record_id]
    if len(matches) != 1:
        raise ValueError("record ID 未唯一对应 job 记录")
    return matches[0]


def _merge_prepared(root, batch_id, prepared_record):
    write_prepared_record(root, batch_id, prepared_record)
    return prepared_record


def run_prepare_record(profile_root, batch_id, record_id, *, project_root,
                       require_binding, base_factory=None, transcribe=None,
                       prepare_operation=None):
    root = validate_profile_root(profile_root)
    validate_batch_id(batch_id)
    validate_record_id(record_id)
    require_binding(root, batch_id)
    job, allowed = load_job(root, batch_id)
    ensure_result_directory(root, batch_id)
    factory = CandidateBaseClient if base_factory is None else base_factory
    base = _build_base(job, allowed, factory, project_root)
    operation = prepare_batch if prepare_operation is None else prepare_operation
    prepared = operation({"records": [_job_record(job, record_id)]}, base,
                         transcribe=transcribe_media_bounded if transcribe is None else transcribe)
    if prepared["skipped_record_ids"] == [record_id] and not prepared["candidates"]:
        result = {"record_id": record_id, "skipped": True}
    elif (not prepared["skipped_record_ids"] and len(prepared["candidates"]) == 1
          and prepared["candidates"][0]["record_id"] == record_id):
        result = prepared["candidates"][0]
    else:
        raise ValueError("prepare record 返回结构无效")
    try:
        return _merge_prepared(root, batch_id, result)
    except BaseException as error:
        reason = f"prepared落盘失败：{type(error).__name__}"
        set_retry_verified(base, record_id, reason)
        raise RuntimeError(reason) from None


def _base_for_record(profile_root, batch_id, record_id, base_factory, project_root):
    root = validate_profile_root(profile_root)
    validate_batch_id(batch_id)
    validate_record_id(record_id)
    job, allowed = load_job(root, batch_id)
    factory = CandidateBaseClient if base_factory is None else base_factory
    return _build_base(job, allowed, factory, project_root)


def run_analysis_status(profile_root, batch_id, record_id, *, project_root,
                        base_factory=None):
    return _base_for_record(profile_root, batch_id, record_id, base_factory,
                            project_root).analysis_status(record_id)


def run_set_retry(profile_root, batch_id, record_id, reason, *, project_root,
                  base_factory=None):
    if type(reason) is not str or not reason or len(reason) > 200:
        raise ValueError("retry reason 无效")
    base = _base_for_record(profile_root, batch_id, record_id, base_factory, project_root)
    set_retry_verified(base, record_id, reason)
    return {"record_id": record_id, "status": RETRY_STATUS}


def run_recover_batch(profile_root, batch_id, reason, *, project_root,
                      base_factory=None):
    root = validate_profile_root(profile_root)
    validate_batch_id(batch_id)
    if type(reason) is not str or not reason or len(reason) > 200:
        raise ValueError("batch recovery reason 无效")
    job, allowed = load_job(root, batch_id)
    factory = CandidateBaseClient if base_factory is None else base_factory
    base = _build_base(job, allowed, factory, project_root)
    failures = []
    for record_id in sorted(allowed):
        try:
            if base.analysis_status(record_id) == ANALYZING_STATUS:
                set_retry_verified(base, record_id, reason)
        except (OSError, RuntimeError) as error:
            raise RuntimeError(
                f"batch恢复中断：{type(error).__name__}"
            ) from None
        except (KeyboardInterrupt, SystemExit):
            raise
        except BaseException as error:
            failures.append(safe_recovery_failure(record_id, error))
    if failures:
        raise RuntimeError(f"batch恢复失败：{', '.join(failures)}") from None
    return {"batchId": batch_id, "status": RETRY_STATUS}
