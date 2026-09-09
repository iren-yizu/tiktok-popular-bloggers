from collections.abc import Mapping

from automation.candidate_analysis.batch_files import (
    _ensure_fixed_directory, validate_batch_id, validate_profile_root,
    validate_record_id,
)
from automation.candidate_analysis.dispatch_state import (
    create_profile_json, delete_profile_file,
)
from automation.candidate_analysis.safe_json import read_mapping
from automation.candidate_analysis.validation import validate_prepared_batch


def _directory_parts(batch_id):
    validate_batch_id(batch_id)
    return ("state", "candidate-analysis", "prepared", batch_id)


def prepared_record_path(profile_root, batch_id, record_id):
    root = validate_profile_root(profile_root)
    validate_record_id(record_id)
    return root.joinpath(*_directory_parts(batch_id), f"{record_id}.json")


def write_prepared_record(profile_root, batch_id, prepared_record):
    if not isinstance(prepared_record, Mapping):
        raise ValueError("prepared record 结构无效")
    record_id = prepared_record.get("record_id")
    validate_record_id(record_id)
    if prepared_record.get("skipped") is True:
        if set(prepared_record) != {"record_id", "skipped"}:
            raise ValueError("prepared skipped record 结构无效")
        stored = {"skipped_record_id": record_id}
        validate_prepared_batch({
            "candidates": [], "skipped_record_ids": [record_id],
        })
    else:
        candidate = dict(prepared_record)
        validate_prepared_batch({
            "candidates": [candidate], "skipped_record_ids": [],
        })
        stored = {"candidate": candidate}
    return create_profile_json(
        profile_root, _directory_parts(batch_id), f"{record_id}.json", stored,
    )


def load_prepared_record(profile_root, batch_id, record_id):
    root = validate_profile_root(profile_root)
    validate_record_id(record_id)
    value = read_mapping(
        root, *_directory_parts(batch_id), f"{record_id}.json",
    )
    if set(value) == {"skipped_record_id"}:
        if value["skipped_record_id"] != record_id:
            raise ValueError("prepared skipped record ID 无效")
        validate_prepared_batch({
            "candidates": [], "skipped_record_ids": [record_id],
        })
        return {"record_id": record_id, "skipped": True}
    if set(value) != {"candidate"}:
        raise ValueError("prepared record 顶层结构无效")
    candidate = value["candidate"]
    validate_prepared_batch({
        "candidates": [candidate], "skipped_record_ids": [],
    })
    if candidate["record_id"] != record_id:
        raise ValueError("prepared record ID 无效")
    return candidate


def load_prepared_for_record(profile_root, batch_id, record_id):
    prepared = load_prepared_record(profile_root, batch_id, record_id)
    if prepared.get("skipped") is True:
        return {"candidates": [], "skipped_record_ids": [record_id]}
    return {"candidates": [prepared], "skipped_record_ids": []}


def delete_prepared_records(profile_root, batch_id):
    root = validate_profile_root(profile_root)
    parts = _directory_parts(batch_id)
    directory = root.joinpath(*parts)
    if not directory.exists():
        return
    _ensure_fixed_directory(root, parts)
    for entry in list(directory.iterdir()):
        if entry.is_file() and not entry.is_symlink() and entry.suffix == ".json":
            validate_record_id(entry.stem)
            delete_profile_file(root, parts, entry.name)
    directory.rmdir()
