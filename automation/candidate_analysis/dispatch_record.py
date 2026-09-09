from automation.candidate_analysis.batch_files import delete_model_result, load_prepared
from automation.candidate_analysis.dispatch_checkpoint import save_checkpoint
from automation.candidate_analysis.recovery import RETRY_STATUS
from automation.candidate_analysis.prepared_files import (
    load_prepared_record, prepared_record_path,
)
from automation.candidate_analysis.validation import (
    ANALYZING_STATUS, COMPLETED_STATUS, MANUAL_STATUS, validate_model_fields,
)


def candidate_for(root, batch_id, record_id):
    if prepared_record_path(root, batch_id, record_id).exists():
        prepared = load_prepared_record(root, batch_id, record_id)
        return None if prepared.get("skipped") is True else prepared
    prepared = load_prepared(root, batch_id)
    candidates = [item for item in prepared["candidates"] if item["record_id"] == record_id]
    if record_id in prepared["skipped_record_ids"]:
        return None
    if len(candidates) != 1:
        raise ValueError("prepared record 未唯一对应 job allowlist")
    return candidates[0]


def _expected_status(candidate):
    return COMPLETED_STATUS if candidate["final_status"] == ANALYZING_STATUS else candidate["final_status"]


def _save(root, batch_id, state):
    save_checkpoint(root, batch_id, state)


def _finish(record_state, status, *, error=None):
    record_state.update(state="completed", status=status)
    if error is not None:
        record_state.update(error_type=type(error).__name__, error_code="RECORD_FAILED")


def _recover(root, batch_id, record_id, record_state, state, retry_record, reason,
             error, analysis_status=None):
    if analysis_status is not None:
        try:
            remote_status = analysis_status(root, batch_id, record_id)
        except BaseException:
            remote_status = None
        if remote_status in {COMPLETED_STATUS, MANUAL_STATUS, RETRY_STATUS}:
            _finish(record_state, remote_status)
            _save(root, batch_id, state)
            return
    if retry_record is None:
        _finish(record_state, RETRY_STATUS, error=error)
        _save(root, batch_id, state)
        return
    retry_record(root, batch_id, record_id, reason)
    _finish(record_state, RETRY_STATUS, error=error)
    _save(root, batch_id, state)


def _remove_result(root, batch_id, record_id, result_exists):
    if result_exists(root, batch_id, record_id):
        delete_model_result(root, batch_id, record_id)


def prepare_record_state(root, batch_id, record_id, record_state, state,
                         prepare_record, result_exists, retry_record,
                         analysis_status=None):
    if record_state["state"] == "prepare_started":
        try:
            candidate = candidate_for(root, batch_id, record_id)
        except (OSError, ValueError):
            candidate = None
        if candidate is None:
            error = RuntimeError("PREPARE_INTERRUPTED")
            _recover(root, batch_id, record_id, record_state, state, retry_record,
                     "prepare中断：为避免重复下载/上传/转写已转待重试", error,
                     analysis_status)
            return None
        record_state["state"] = "prepared"
        _save(root, batch_id, state)
        return candidate
    record_state["state"] = "prepare_started"
    _save(root, batch_id, state)
    prepared = prepare_record(root, batch_id, record_id)
    if prepared.get("skipped") is True:
        _finish(record_state, "skipped")
        _save(root, batch_id, state)
        return None
    record_state["state"] = "prepared"
    _save(root, batch_id, state)
    return prepared


def process_record(root, batch_id, candidate, record_state, state, *, generate,
                   complete, analysis_status, retry_record, result_exists,
                   write_result):
    record_id = candidate["record_id"]
    expected = _expected_status(candidate)
    if analysis_status is not None and analysis_status(root, batch_id, record_id) == expected:
        _remove_result(root, batch_id, record_id, result_exists)
        _finish(record_state, expected)
        return
    has_result = result_exists(root, batch_id, record_id)
    if record_state["state"] in {"result_ready", "complete_started"} and not has_result:
        error = RuntimeError("COMPLETE_INTERRUPTED")
        _recover(root, batch_id, record_id, record_state, state, retry_record,
                 "complete中断且result缺失", error, analysis_status)
        return
    if not has_result:
        if not candidate["transcript"]:
            write_result(root, batch_id, record_id, {})
        else:
            fields = None
            while record_state["model_attempts"] < 2:
                record_state["model_attempts"] += 1
                _save(root, batch_id, state)
                try:
                    fields = validate_model_fields(generate(candidate))
                    break
                except (RuntimeError, ValueError):
                    continue
            if fields is None:
                error = RuntimeError("MODEL_FAILED")
                _recover(root, batch_id, record_id, record_state, state, retry_record,
                         "模型生成或校验失败；已尝试2次", error, analysis_status)
                return
            try:
                write_result(root, batch_id, record_id, fields)
            except BaseException as error:
                _recover(root, batch_id, record_id, record_state, state, retry_record,
                         "模型结果本地写入失败", error, analysis_status)
                return
    record_state.update(state="result_ready", status=expected)
    _save(root, batch_id, state)
    if analysis_status is not None and analysis_status(root, batch_id, record_id) == expected:
        _remove_result(root, batch_id, record_id, result_exists)
        _finish(record_state, expected)
        return
    record_state["state"] = "complete_started"
    _save(root, batch_id, state)
    try:
        result = complete(root, batch_id, record_id)
    except BaseException as error:
        if analysis_status is not None:
            try:
                remote_status = analysis_status(root, batch_id, record_id)
            except BaseException:
                remote_status = None
            if remote_status == expected:
                _remove_result(root, batch_id, record_id, result_exists)
                _finish(record_state, expected)
                return
        _recover(root, batch_id, record_id, record_state, state, retry_record,
                 "complete阶段失败", error, analysis_status)
        if isinstance(error, (KeyboardInterrupt, SystemExit)):
            raise
        return
    if result.get("status") != expected:
        raise RuntimeError("complete 返回状态与预期不一致")
    _finish(record_state, expected)
