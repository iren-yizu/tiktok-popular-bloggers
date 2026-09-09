import json
import os
import tempfile
from collections.abc import Mapping
from contextlib import contextmanager
from pathlib import Path

from automation.candidate_analysis.safe_attachment import open_verified_source


def fdopen_binary_writer(descriptor):
    try:
        return os.fdopen(descriptor, "wb")
    except BaseException as fdopen_error:
        try:
            os.close(descriptor)
        except BaseException:
            fdopen_error.add_note("关闭未转移的文件 descriptor 失败")
        raise


@contextmanager
def locked_json_payload(project_root, payload):
    if not isinstance(payload, Mapping):
        raise ValueError("payload 必须是 mapping")
    root = Path(project_root).resolve(strict=True)
    encoded = json.dumps(
        dict(payload), ensure_ascii=False, separators=(",", ":")
    ).encode("utf-8")
    with tempfile.TemporaryDirectory(dir=root, prefix=".candidate-payload-") as folder:
        path = Path(folder) / "payload.json"
        descriptor = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        try:
            output = fdopen_binary_writer(descriptor)
            with output:
                output.write(encoded)
                output.flush()
                os.fsync(output.fileno())
            relative = path.relative_to(root)
            with open_verified_source(root, relative, lock_replacement=True):
                yield relative
        finally:
            path.unlink(missing_ok=True)
