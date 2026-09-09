import math
import os
from contextlib import contextmanager

from automation.candidate_analysis.batch_files import ensure_result_directory, load_job, load_model_result, load_prepared
from automation.candidate_analysis.dispatch_checkpoint import load_checkpoint, save_checkpoint
from automation.candidate_analysis.dispatch_cleanup import archive_batch
from automation.candidate_analysis.dispatch_record import (
    candidate_for, prepare_record_state, process_record,
)
from automation.candidate_analysis.dispatch_runtime import append_safe_log
from automation.candidate_analysis.dispatch_state import atomic_write_json, atomic_write_profile_json, delete_profile_file, move_processing_job, read_state, state_directory
from automation.candidate_analysis.recovery import RETRY_STATUS, RetryVerificationError
from automation.candidate_analysis.validation import ANALYZING_STATUS, COMPLETED_STATUS, validate_model_fields


@contextmanager
def dispatcher_binding(profile_root, batch_id):
    values = {"CANDIDATE_ANALYSIS_SKILL": "tiktok-feishu-monitor",
              "HERMES_HOME": str(profile_root), "CANDIDATE_ANALYSIS_BATCH_ID": batch_id}
    missing = object()
    saved = {name: os.environ.get(name, missing) for name in values}
    os.environ.update(values)
    try:
        yield
    finally:
        for name, value in saved.items():
            if value is missing:
                os.environ.pop(name, None)
            else:
                os.environ[name] = value


def lease_is_active(root, batch_id, now, lease_seconds):
    path = state_directory(root, "processing") / f"{batch_id}.lease"
    if not path.exists():
        return False
    try:
        lease = read_state(root, "processing", path.name)
        return (set(lease) == {"batchId", "updated_at"}
                and lease.get("batchId") == batch_id
                and type(lease.get("updated_at")) in {int, float}
                and math.isfinite(lease["updated_at"])
                and lease["updated_at"] <= now + 1
                and now - lease["updated_at"] <= lease_seconds)
    except (OSError, ValueError):
        return False


def write_result(root, batch_id, record_id, fields):
    ensure_result_directory(root, batch_id)
    return atomic_write_profile_json(root, ("tmp", "candidate-analysis-results", batch_id),
                                     f"{record_id}.json", fields)


def result_exists(root, batch_id, record_id):
    path = root / "tmp" / "candidate-analysis-results" / batch_id / f"{record_id}.json"
    if not path.exists():
        return False
    load_model_result(root, batch_id, record_id)
    return True


def prepare_once(root, batch_id, state, prepare):
    path = root / "state" / "candidate-analysis" / "prepared" / f"{batch_id}.json"
    if state["prepared"] or path.exists():
        prepared = load_prepared(root, batch_id)
    else:
        with dispatcher_binding(root, batch_id):
            prepared = prepare(root, batch_id)
    state["prepared"] = True
    save_checkpoint(root, batch_id, state)
    return prepared


def safe_summary(batch_id, state):
    records = []
    for record_id, record_state in state["records"].items():
        record = {"recordId": record_id, "status": record_state["status"]}
        if record_state.get("error_code"):
            record.update(error_type=record_state["error_type"], error_code=record_state["error_code"])
        records.append(record)
    return {"batchId": batch_id, "total": len(records), "records": records}


def notify_three_times(notify, summary):
    for _attempt in range(3):
        try:
            if notify(summary):
                return True
        except (OSError, RuntimeError):
            continue
    return False


def notify_with_checkpoint(root, batch_id, state, notify, summary):
    while state["notification_attempts"] < 3:
        state["notification_attempts"] += 1
        save_checkpoint(root, batch_id, state)
        try:
            if notify(summary):
                state["notification"] = "sent"
                save_checkpoint(root, batch_id, state)
                return "sent"
        except (OSError, RuntimeError):
            continue
    state["notification"] = "exhausted"
    save_checkpoint(root, batch_id, state)
    return "exhausted"


def process_job(root, batch_id, *, prepare, generate, complete, notify, now,
                prepare_record=None, analysis_status=None, retry_record=None):
    lease = state_directory(root, "processing") / f"{batch_id}.lease"
    atomic_write_json(root, "processing", lease.name, {"batchId": batch_id, "updated_at": now()})
    operation_error = None
    try:
        job, allowed = load_job(root, batch_id)
        state = load_checkpoint(root, batch_id, [record["recordId"] for record in job["records"]])
        if not all(item["state"] == "completed" for item in state["records"].values()):
            if prepare_record is None:
                prepared = prepare_once(root, batch_id, state, prepare)
            for record_id in [record["recordId"] for record in job["records"]]:
                record_state = state["records"][record_id]
                if record_state["state"] == "completed":
                    continue
                if record_id not in allowed:
                    raise ValueError("prepared record 不在 job allowlist")
                with dispatcher_binding(root, batch_id):
                    if prepare_record is not None and record_state["state"] in {
                        "pending", "prepare_started",
                    }:
                        candidate = prepare_record_state(
                            root, batch_id, record_id, record_state, state,
                            prepare_record, result_exists, retry_record,
                            analysis_status,
                        )
                        if candidate is None:
                            continue
                    else:
                        candidate = candidate_for(root, batch_id, record_id)
                        if candidate is None:
                            record_state.update(state="completed", status="skipped")
                            save_checkpoint(root, batch_id, state)
                            continue
                    process_record(
                        root, batch_id, candidate, record_state, state,
                        generate=generate, complete=complete,
                        analysis_status=analysis_status, retry_record=retry_record,
                        result_exists=result_exists, write_result=write_result,
                    )
                save_checkpoint(root, batch_id, state)
        summary = safe_summary(batch_id, state)
        if state["notification"] == "sent":
            archive_batch(root, batch_id, "done", summary)
            return {"batchId": batch_id, "status": "notified"}
        if state["notification"] == "pending":
            append_safe_log(summary, root)
            state["notification"] = "logged"
            save_checkpoint(root, batch_id, state)
        outcome = notify_with_checkpoint(root, batch_id, state, notify, summary)
        archive_batch(root, batch_id, "done", summary)
        return {"batchId": batch_id, "status": (
            "notified" if outcome == "sent" else "notification_exhausted"
        )}
    except BaseException as error:
        operation_error = error
        raise
    finally:
        if lease.exists():
            try:
                delete_profile_file(
                    root, ("state", "candidate-analysis", "processing"), lease.name,
                )
            except BaseException:
                if operation_error is None:
                    raise
                operation_error.add_note("清理dispatcher lease失败")
