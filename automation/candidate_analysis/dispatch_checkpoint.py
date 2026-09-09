import re

from automation.candidate_analysis.dispatch_state import (
    atomic_write_json, read_state, state_directory,
)
from automation.candidate_analysis.recovery import RETRY_STATUS
from automation.candidate_analysis.validation import COMPLETED_STATUS, MANUAL_STATUS


_RECORD_STATES = {
    "pending", "prepare_started", "prepared", "result_ready",
    "complete_started", "completed",
}
_TERMINAL_STATUSES = {COMPLETED_STATUS, MANUAL_STATUS, RETRY_STATUS, "skipped"}
_MAX_RECORDS = 500


def _validate_record(record_state):
    if not isinstance(record_state, dict):
        raise ValueError("dispatcher checkpoint record 结构无效")
    allowed = {"state", "status", "model_attempts", "error_type", "error_code"}
    if not set(record_state) <= allowed or not {"state", "status"} <= set(record_state):
        raise ValueError("dispatcher checkpoint record 字段无效")
    state, status = record_state["state"], record_state["status"]
    attempts = record_state.get("model_attempts", 0)
    if (state not in _RECORD_STATES or type(status) is not str
            or type(attempts) is not int or not 0 <= attempts <= 2):
        raise ValueError("dispatcher checkpoint record 值无效")
    if state in {"pending", "prepare_started", "prepared"} and status != "":
        raise ValueError("dispatcher checkpoint 非终态状态无效")
    if state not in {"pending", "prepare_started", "prepared"} and status not in _TERMINAL_STATUSES:
        raise ValueError("dispatcher checkpoint terminal 状态无效")
    error_fields = {"error_type", "error_code"} & set(record_state)
    if error_fields not in (set(), {"error_type", "error_code"}):
        raise ValueError("dispatcher checkpoint error 字段不完整")
    if error_fields and any(type(record_state[name]) is not str for name in error_fields):
        raise ValueError("dispatcher checkpoint error 值无效")
    if error_fields and (
        re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{0,127}", record_state["error_type"]) is None
        or re.fullmatch(r"[A-Z][A-Z0-9_]{0,63}", record_state["error_code"]) is None
    ):
        raise ValueError("dispatcher checkpoint error 值无效")


def load_checkpoint(root, batch_id, record_ids):
    if (not isinstance(record_ids, list) or not record_ids
            or len(record_ids) > _MAX_RECORDS
            or any(type(record_id) is not str or len(record_id) > 128 for record_id in record_ids)
            or len(set(record_ids)) != len(record_ids)):
        raise ValueError("dispatcher checkpoint record ID 列表无效")
    path = state_directory(root, "checkpoints") / f"{batch_id}.json"
    if not path.exists():
        return {
            "batchId": batch_id, "prepared": False,
            "records": {
                record_id: {"state": "pending", "status": "", "model_attempts": 0}
                for record_id in record_ids
            },
            "notification": "pending", "notification_attempts": 0,
        }
    value = read_state(root, "checkpoints", path.name)
    legacy = set(value) == {"batchId", "prepared", "records", "notification"}
    valid = (
        (legacy or set(value) == {
            "batchId", "prepared", "records", "notification",
            "notification_attempts",
        })
        and value["batchId"] == batch_id
        and type(value["prepared"]) is bool
        and isinstance(value["records"], dict)
        and set(value["records"]) == set(record_ids)
        and value["notification"] in {"pending", "logged", "sent", "exhausted"}
        and (legacy or type(value.get("notification_attempts")) is int
             and 0 <= value["notification_attempts"] <= 3)
    )
    if not valid:
        raise ValueError("dispatcher checkpoint 结构无效")
    for record_state in value["records"].values():
        _validate_record(record_state)
        record_state.setdefault("model_attempts", 0)
    value.setdefault("notification_attempts", 0)
    return value


def save_checkpoint(root, batch_id, value):
    atomic_write_json(root, "checkpoints", f"{batch_id}.json", value)
