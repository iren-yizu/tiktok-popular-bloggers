import argparse
import sys
import time
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from automation.candidate_analysis.batch_files import load_job, validate_profile_root
from automation.candidate_analysis.dispatch_engine import (
    notify_three_times as _notify_three_times, process_job,
)
from automation.candidate_analysis.dispatch_runtime import generate_candidate, send_notification
from automation.candidate_analysis.dispatch_runtime import append_safe_log
from automation.candidate_analysis.dispatch_cleanup import archive_batch, resume_archived_batch
from automation.candidate_analysis.dispatch_notifications import (
    create_failure_notification, load_failure_notification,
    send_failure_notification,
)
from automation.candidate_analysis.dispatch_lock import dispatcher_lock
from automation.candidate_analysis.dispatch_state import (
    atomic_write_json, claim_queued_job, delete_state_json, list_batch_ids,
    move_processing_job, read_state, state_directory,
)
from automation.run_candidate_analysis import (
    run_analysis_status, run_complete, run_prepare, run_prepare_record,
    run_recover_batch, run_set_retry,
)


def _failure_summary(root, batch_id, error, *, error_code="BATCH_FAILED"):
    try:
        job, _allowed = load_job(root, batch_id)
    except (OSError, ValueError):
        job = {"records": []}
    records = [{
        "recordId": record["recordId"],
        "status": "处理失败（等待下次人工恢复）",
        "error_type": type(error).__name__, "error_code": error_code,
    } for record in job["records"]]
    return {"batchId": batch_id, "total": len(records), "records": records}


def _flush_failure_notifications(root, notify):
    results = []
    directory = state_directory(root, "failure-notifications")
    for batch_id in list_batch_ids(root, "failure-notifications"):
        pending = load_failure_notification(root, batch_id)
        if pending["kind"] == "terminal":
            archive_batch(root, batch_id, "failed", pending["summary"])
        outcome = send_failure_notification(root, batch_id, pending, notify)
        results.append({"batchId": batch_id, "status": (
            "failure_notified" if outcome == "sent"
            else "failure_notification_exhausted"
        )})
    return results


def _record_job_failure(root, batch_id, error, notify, recover_batch):
    summary = _failure_summary(root, batch_id, error)
    try:
        recover_batch(root, batch_id, "batch失败：已将仍在分析中的记录转待重试")
    except BaseException as recovery_error:
        if isinstance(recovery_error, (KeyboardInterrupt, SystemExit)):
            raise
        recovery_summary = _failure_summary(
            root, batch_id, recovery_error, error_code="RECOVERY_FAILED",
        )
        log_error_code = None
        try:
            append_safe_log(recovery_summary, root)
        except (OSError, RuntimeError, ValueError) as log_error:
            log_error_code = type(log_error).__name__
        pending = create_failure_notification(
            root, batch_id, recovery_summary, kind="recovery",
        )
        outcome = send_failure_notification(root, batch_id, pending, notify)
        result = {"batchId": batch_id, "status": (
            "recovery_failure_notified" if outcome == "sent"
            else "recovery_failure_notification_exhausted"
        )}
        if log_error_code:
            result["log_error_code"] = log_error_code
        return result
    log_error_code = None
    try:
        append_safe_log(summary, root)
    except (OSError, RuntimeError, ValueError) as log_error:
        log_error_code = type(log_error).__name__
    pending = create_failure_notification(root, batch_id, summary)
    archive_batch(root, batch_id, "failed", summary)
    outcome = send_failure_notification(root, batch_id, pending, notify)
    result = {"batchId": batch_id, "status": (
        "failure_notified" if outcome == "sent"
        else "failure_notification_exhausted"
    )}
    if log_error_code:
        result["log_error_code"] = log_error_code
    return result


def dispatch_profile(profile_root, *, prepare=run_prepare, generate=None,
                     complete=run_complete, notify=None, now=time.time,
                     prepare_record=None, analysis_status=None,
                     retry_record=None, recover_batch=None):
    root = validate_profile_root(profile_root)
    generate = (lambda candidate: generate_candidate(candidate, profile_root=root)) if generate is None else generate
    notify = (lambda summary: send_notification(summary, root)) if notify is None else notify
    if prepare_record is None and prepare is run_prepare:
        prepare_record = run_prepare_record
    if analysis_status is None and complete is run_complete:
        analysis_status = run_analysis_status
    if retry_record is None and complete is run_complete:
        retry_record = run_set_retry
    if recover_batch is None and complete is run_complete:
        recover_batch = run_recover_batch
    if recover_batch is None:
        recover_batch = lambda *_args: None
    lock_path = state_directory(root, "locks") / "dispatcher.lock"
    with dispatcher_lock(root, lock_path):
        results = _flush_failure_notifications(root, notify)
        while True:
            for batch_id in list_batch_ids(root, "queue"):
                claim_queued_job(root, batch_id)
            for batch_id in list_batch_ids(root, "processing"):
                terminal = resume_archived_batch(root, batch_id)
                if terminal:
                    results.append({
                        "batchId": batch_id,
                        "status": f"{terminal}_cleanup_recovered",
                    })
                    continue
                try:
                    results.append(process_job(
                        root, batch_id, prepare=prepare, generate=generate,
                        complete=complete, notify=notify, now=now,
                        prepare_record=prepare_record,
                        analysis_status=analysis_status,
                        retry_record=retry_record,
                    ))
                except BaseException as error:
                    results.append(_record_job_failure(
                        root, batch_id, error, notify, recover_batch,
                    ))
                    if isinstance(error, (KeyboardInterrupt, SystemExit)):
                        raise
            if not list_batch_ids(root, "queue"):
                return results


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--profile-root", required=True)
    arguments = parser.parse_args(argv)
    dispatch_profile(arguments.profile_root)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
