from automation.candidate_analysis.dispatch_state import (
    atomic_write_json, delete_state_json, read_state,
)
from automation.candidate_analysis.dispatch_cleanup import safe_archive_summary


def _validated(value, batch_id):
    if not isinstance(value, dict):
        raise ValueError("失败通知状态无效")
    legacy = set(value) == {"batchId", "summary", "attempts", "status"}
    if legacy:
        value["kind"] = "terminal"
    if (set(value) != {"batchId", "summary", "attempts", "status", "kind"}
            or value["batchId"] != batch_id
            or type(value["attempts"]) is not int
            or not 0 <= value["attempts"] <= 3
            or value["status"] not in {"pending", "exhausted"}
            or value["kind"] not in {"terminal", "recovery"}
            or not isinstance(value["summary"], dict)):
        raise ValueError("失败通知状态无效")
    try:
        safe = safe_archive_summary(value["summary"])
    except ValueError:
        raise ValueError("失败通知状态无效") from None
    if safe["batchId"] != batch_id:
        raise ValueError("失败通知状态无效")
    return value


def create_failure_notification(root, batch_id, summary, *, kind="terminal"):
    value = {"batchId": batch_id, "summary": summary,
             "attempts": 0, "status": "pending", "kind": kind}
    atomic_write_json(root, "failure-notifications", f"{batch_id}.json", value)
    return value


def load_failure_notification(root, batch_id):
    value = read_state(root, "failure-notifications", f"{batch_id}.json")
    return _validated(value, batch_id)


def send_failure_notification(root, batch_id, value, notify):
    value = _validated(value, batch_id)
    if value["status"] == "exhausted":
        delete_state_json(root, "failure-notifications", f"{batch_id}.json")
        return "exhausted"
    while value["attempts"] < 3:
        value["attempts"] += 1
        atomic_write_json(root, "failure-notifications", f"{batch_id}.json", value)
        try:
            if notify(value["summary"]):
                delete_state_json(root, "failure-notifications", f"{batch_id}.json")
                return "sent"
        except (OSError, RuntimeError):
            continue
    delete_state_json(root, "failure-notifications", f"{batch_id}.json")
    return "exhausted"
