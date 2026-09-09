from collections import Counter

from automation.candidate_analysis.batch_files import delete_model_result, validate_batch_id
from automation.candidate_analysis.dispatch_state import (
    create_json, delete_profile_file, read_state, state_directory,
)
from automation.candidate_analysis.safe_directory import locked_verified_directory
from automation.candidate_analysis.prepared_files import delete_prepared_records


def safe_archive_summary(summary):
    if not isinstance(summary, dict) or set(summary) != {"batchId", "total", "records"}:
        raise ValueError("归档摘要结构无效")
    batch_id = validate_batch_id(summary["batchId"])
    records = summary["records"]
    if (type(summary["total"]) is not int or summary["total"] != len(records)
            or len(records) > 500):
        raise ValueError("归档摘要数量无效")
    statuses, codes = Counter(), Counter()
    for record in records:
        allowed = {"recordId", "status", "error_type", "error_code"}
        if (not isinstance(record, dict)
                or not {"recordId", "status"} <= set(record)
                or not set(record) <= allowed):
            raise ValueError("归档record结构无效")
        if (type(record["recordId"]) is not str or len(record["recordId"]) > 128
                or type(record["status"]) is not str or len(record["status"]) > 100):
            raise ValueError("归档record状态无效")
        if "error_type" in record and (
            type(record["error_type"]) is not str or len(record["error_type"]) > 128
        ):
            raise ValueError("归档error_type无效")
        statuses[record["status"]] += 1
        if "error_code" in record:
            if type(record["error_code"]) is not str or len(record["error_code"]) > 64:
                raise ValueError("归档error_code无效")
            codes[record["error_code"]] += 1
    return {"batchId": batch_id, "total": len(records),
            "status_counts": dict(statuses), "error_codes": dict(codes)}


def _delete_if_present(root, directory, filename):
    path = state_directory(root, directory) / filename
    if path.exists():
        delete_profile_file(root, ("state", "candidate-analysis", directory), filename)


def _delete_results(root, batch_id):
    directory = root / "tmp/candidate-analysis-results" / batch_id
    if not directory.exists():
        return
    for path in list(directory.iterdir()):
        if path.is_file() and path.suffix == ".json":
            delete_model_result(root, batch_id, path.stem)


def _validate_archive_value(value, batch_id):
    if (not isinstance(value, dict)
            or set(value) != {"batchId", "total", "status_counts", "error_codes"}
            or value["batchId"] != batch_id
            or type(value["total"]) is not int
            or not 0 <= value["total"] <= 500):
        raise ValueError("终态归档结构无效")
    for name in ("status_counts", "error_codes"):
        counts = value[name]
        if (not isinstance(counts, dict)
                or any(type(key) is not str or type(count) is not int or count < 0
                       for key, count in counts.items())):
            raise ValueError("终态归档计数无效")
    if sum(value["status_counts"].values()) != value["total"]:
        raise ValueError("终态归档总数无效")
    return value


def _cleanup_batch_state(root, batch_id):
    filename = f"{batch_id}.json"
    _delete_results(root, batch_id)
    delete_prepared_records(root, batch_id)
    _delete_if_present(root, "prepared", filename)
    _delete_if_present(root, "checkpoints", filename)
    _delete_if_present(root, "processing", f"{batch_id}.lease")
    _delete_if_present(root, "processing", filename)


def resume_archived_batch(root, batch_id):
    validate_batch_id(batch_id)
    filename = f"{batch_id}.json"
    destinations = [
        name for name in ("done", "failed")
        if (state_directory(root, name) / filename).exists()
    ]
    if not destinations:
        return None
    if len(destinations) != 1:
        raise ValueError("批次存在冲突终态归档")
    destination = destinations[0]
    _validate_archive_value(read_state(root, destination, filename), batch_id)
    _cleanup_batch_state(root, batch_id)
    return destination


def archive_batch(root, batch_id, destination, summary):
    if destination not in {"done", "failed"}:
        raise ValueError("归档目标无效")
    safe = safe_archive_summary(summary)
    filename = f"{batch_id}.json"
    other = "failed" if destination == "done" else "done"
    if (state_directory(root, other) / filename).exists():
        raise FileExistsError("批次已存在另一终态归档")
    try:
        create_json(root, destination, filename, safe)
    except FileExistsError:
        if read_state(root, destination, filename) != safe:
            raise
    _cleanup_batch_state(root, batch_id)
    return safe
