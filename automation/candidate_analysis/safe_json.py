import json
import os
import stat
import uuid
from collections.abc import Mapping
from contextlib import contextmanager
from pathlib import Path

from automation.candidate_analysis.safe_attachment import open_verified_source
from automation.candidate_analysis.safe_directory import locked_verified_directory
from automation.candidate_analysis.windows_claim import mark_delete as _mark_windows_delete


MAX_JSON_BYTES = 1024 * 1024


class ClaimRestoreError(RuntimeError):
    pass


def _has_reparse(path):
    if path.is_symlink() or (hasattr(path, "is_junction") and path.is_junction()):
        return True
    try:
        attributes = getattr(path.lstat(), "st_file_attributes", 0)
    except OSError:
        return False
    return bool(attributes & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0))


def _checked_relative(root, parts):
    relative = Path(*parts)
    if relative.is_absolute() or ".." in relative.parts:
        raise ValueError("可信 JSON 路径无效")
    current = root
    for part in relative.parts:
        current /= part
        if _has_reparse(current):
            raise ValueError("可信 JSON 路径包含 symlink 或 reparse point")
    return relative


def _parse_open_file(opened_file):
    try:
        metadata = os.fstat(opened_file.fileno())
        encoded = opened_file.read(MAX_JSON_BYTES + 1)
    except OSError:
        raise ValueError("可信 JSON 文件无法安全读取") from None
    if not stat.S_ISREG(metadata.st_mode):
        raise ValueError("可信 JSON 必须是普通文件")
    if metadata.st_size > MAX_JSON_BYTES:
        raise ValueError("可信 JSON 文件过大")
    if len(encoded) > MAX_JSON_BYTES:
        raise ValueError("可信 JSON 文件过大")
    try:
        value = json.loads(encoded.decode("utf-8"))
    except (UnicodeError, json.JSONDecodeError):
        raise ValueError("可信 JSON 内容无效") from None
    if not isinstance(value, Mapping):
        raise ValueError("可信 JSON 顶层必须是对象")
    return dict(value), metadata


@contextmanager
def opened_mapping(profile_root, *parts, delete_access=False):
    root = Path(profile_root).resolve(strict=True)
    relative = _checked_relative(root, parts)
    with open_verified_source(
        root, relative, lock_replacement=True, delete_access=delete_access,
    ) as opened_file:
        value, metadata = _parse_open_file(opened_file)
        yield value, metadata, opened_file


def read_mapping(profile_root, *parts):
    with opened_mapping(profile_root, *parts) as (value, _metadata, _opened_file):
        return value


def _restore_claimed(claimed, fixed):
    try:
        os.link(claimed, fixed, follow_symlinks=False)
    except BaseException as error:
        raise ClaimRestoreError(
            f"model result 恢复冲突，claimed 已保留：{type(error).__name__}"
        ) from None
    claimed.unlink()


def _unlink_same_file(path, metadata):
    try:
        current = path.stat(follow_symlinks=False)
    except OSError as error:
        raise RuntimeError(f"claimed result 删除前验证失败：{type(error).__name__}") from None
    if (current.st_dev, current.st_ino) != (metadata.st_dev, metadata.st_ino):
        raise RuntimeError("claimed result 删除前身份不一致")
    path.unlink()


def _same_file(first, second):
    return (first.st_dev, first.st_ino) == (second.st_dev, second.st_ino)


@contextmanager
def _claimed_mapping_windows(root, relative, fixed):
    with locked_verified_directory(root, fixed.parent):
        with open_verified_source(root, relative, delete_access=True) as opened_file:
            value, _metadata = _parse_open_file(opened_file)
            yield value
            _mark_windows_delete(opened_file)


@contextmanager
def claimed_mapping(profile_root, *parts):
    root = Path(profile_root).resolve(strict=True)
    relative = _checked_relative(root, parts)
    fixed = root / relative
    claimed = fixed.with_name(f".{fixed.stem}.{uuid.uuid4().hex}.claimed.json")
    if os.name == "nt":
        with _claimed_mapping_windows(root, relative, fixed) as value:
            yield value
        return
    with locked_verified_directory(root, fixed.parent):
        with open_verified_source(root, relative) as original_file:
            original_metadata = os.fstat(original_file.fileno())
            try:
                os.rename(fixed, claimed)
            except OSError:
                raise ValueError("model result 无法安全 claim") from None
            metadata = None
            try:
                claimed_relative = claimed.relative_to(root)
                with opened_mapping(
                    root, *claimed_relative.parts, delete_access=os.name == "nt",
                ) as (value, metadata, opened_file):
                    if not _same_file(original_metadata, metadata):
                        raise ValueError("model result claim 文件身份不一致")
                    yield value
                    if os.name == "nt":
                        _mark_windows_delete(opened_file)
            except BaseException:
                _restore_claimed(claimed, fixed)
                raise
            if os.name == "nt":
                return
            if metadata is None:
                raise RuntimeError("claimed result 缺少文件身份")
            _unlink_same_file(claimed, metadata)
