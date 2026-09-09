import json
import os
import tempfile
from pathlib import Path

from automation.candidate_analysis.batch_files import (
    _ensure_fixed_directory, validate_batch_id, validate_profile_root,
)
from automation.candidate_analysis.safe_directory import locked_verified_directory
from automation.candidate_analysis.safe_json import MAX_JSON_BYTES, claimed_mapping, read_mapping
from automation.candidate_analysis.safe_attachment import open_verified_source
from automation.candidate_analysis.windows_claim import mark_delete
from automation.candidate_analysis.safe_payload import fdopen_binary_writer


STATE_PARTS = ("state", "candidate-analysis")


def state_directory(profile_root, name):
    root = validate_profile_root(profile_root)
    return _ensure_fixed_directory(root, (*STATE_PARTS, name))


def atomic_write_profile_bytes(profile_root, directory_parts, filename, encoded):
    root = validate_profile_root(profile_root)
    if Path(filename).name != filename:
        raise ValueError("state 文件名无效")
    if type(encoded) is not bytes:
        raise ValueError("state 内容必须是 bytes")
    if len(encoded) > MAX_JSON_BYTES:
        raise ValueError("state 文件超过大小限制")
    parent = _ensure_fixed_directory(root, tuple(directory_parts))
    target = parent / filename
    if target.is_symlink():
        raise ValueError("state 目标不能是 symlink")
    with locked_verified_directory(root, parent):
        descriptor, temporary_name = tempfile.mkstemp(prefix=f".{filename}.", suffix=".tmp", dir=parent)
        temporary = Path(temporary_name)
        try:
            with fdopen_binary_writer(descriptor) as output:
                output.write(encoded)
                output.flush()
                os.fsync(output.fileno())
            os.replace(temporary, target)
        finally:
            temporary.unlink(missing_ok=True)
    return target


def atomic_write_profile_json(profile_root, directory_parts, filename, value):
    encoded = json.dumps(
        value, ensure_ascii=False, separators=(",", ":")
    ).encode("utf-8")
    return atomic_write_profile_bytes(profile_root, directory_parts, filename, encoded)


def atomic_write_json(profile_root, directory_name, filename, value):
    return atomic_write_profile_json(
        profile_root, (*STATE_PARTS, directory_name), filename, value,
    )


def create_profile_json(profile_root, directory_parts, filename, value):
    root = validate_profile_root(profile_root)
    if Path(filename).name != filename:
        raise ValueError("state 文件名无效")
    encoded = json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if len(encoded) > MAX_JSON_BYTES:
        raise ValueError("state 文件超过大小限制")
    parent = _ensure_fixed_directory(root, tuple(directory_parts))
    target = parent / filename
    with locked_verified_directory(root, parent):
        descriptor, temporary_name = tempfile.mkstemp(prefix=f".{filename}.", dir=parent)
        temporary = Path(temporary_name)
        body_error = None
        try:
            with fdopen_binary_writer(descriptor) as output:
                output.write(encoded)
                output.flush()
                os.fsync(output.fileno())
            os.link(temporary, target, follow_symlinks=False)
        except BaseException as error:
            body_error = error
            raise
        finally:
            try:
                temporary.unlink(missing_ok=True)
            except BaseException:
                if body_error is None:
                    raise
                body_error.add_note("清理create_json临时文件失败")
    return target


def create_json(profile_root, directory_name, filename, value):
    return create_profile_json(
        profile_root, (*STATE_PARTS, directory_name), filename, value,
    )


def read_state(profile_root, directory_name, filename):
    return read_mapping(
        validate_profile_root(profile_root), *STATE_PARTS, directory_name, filename,
    )


def delete_state_json(profile_root, directory_name, filename):
    root = validate_profile_root(profile_root)
    with claimed_mapping(root, *STATE_PARTS, directory_name, filename):
        pass


def delete_profile_file(profile_root, directory_parts, filename):
    root = validate_profile_root(profile_root)
    parent = _ensure_fixed_directory(root, tuple(directory_parts))
    relative = (*directory_parts, filename)
    with locked_verified_directory(root, parent):
        if os.name == "nt":
            with open_verified_source(root, Path(*relative), delete_access=True) as opened:
                mark_delete(opened)
        else:
            with open_verified_source(root, Path(*relative), lock_replacement=True):
                (parent / filename).unlink()


def list_batch_ids(profile_root, directory_name):
    directory = state_directory(profile_root, directory_name)
    batch_ids = []
    for entry in directory.iterdir():
        if entry.is_symlink() or not entry.is_file() or entry.suffix != ".json":
            continue
        batch_id = entry.stem
        try:
            validate_batch_id(batch_id)
        except ValueError:
            continue
        batch_ids.append(batch_id)
    return sorted(batch_ids)


def claim_queued_job(profile_root, batch_id):
    validate_batch_id(batch_id)
    root = validate_profile_root(profile_root)
    queue = state_directory(root, "queue")
    processing = state_directory(root, "processing")
    source = queue / f"{batch_id}.json"
    target = processing / source.name
    with locked_verified_directory(root, queue), locked_verified_directory(root, processing):
        if source.is_symlink() or target.exists():
            raise ValueError("queue job 无法安全 claim")
        os.replace(source, target)
    return target


def move_processing_job(profile_root, batch_id, destination_name):
    validate_batch_id(batch_id)
    if destination_name not in {"done", "failed"}:
        raise ValueError("processing job 目标无效")
    root = validate_profile_root(profile_root)
    processing = state_directory(root, "processing")
    destination = state_directory(root, destination_name)
    source = processing / f"{batch_id}.json"
    target = destination / source.name
    with locked_verified_directory(root, processing), locked_verified_directory(root, destination):
        if source.is_symlink() or target.exists():
            raise ValueError("processing job 无法安全归档")
        os.replace(source, target)
    return target
