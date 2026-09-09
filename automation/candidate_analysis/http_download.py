import os
import subprocess
import sys
import tempfile
import time
import urllib.parse
import urllib.request
from pathlib import Path

from automation.candidate_analysis.safe_attachment import open_verified_source


MAX_MEDIA_BYTES = 256 * 1024 * 1024
SAFE_ENV_NAMES = {
    "PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "APPDATA",
    "LOCALAPPDATA", "PROGRAMDATA", "COMSPEC",
}


def is_http_url(url):
    if not isinstance(url, str):
        return False
    try:
        parts = urllib.parse.urlsplit(url.strip())
    except ValueError:
        return False
    return parts.scheme.lower() in {"http", "https"} and bool(parts.netloc)


def _safe_url_hostname(url):
    return urllib.parse.urlsplit(url).hostname or "remote host"


def _download_http_file_streaming(
    url, destination, *, timeout_seconds=30, max_bytes=MAX_MEDIA_BYTES,
    deadline_seconds=120, clock=time.monotonic,
):
    if not is_http_url(url):
        raise ValueError("Media URL must use http or https")
    if type(max_bytes) is not int or not 0 < max_bytes <= MAX_MEDIA_BYTES:
        raise ValueError("media byte limit 无效")
    if type(deadline_seconds) not in {int, float} or deadline_seconds <= 0:
        raise ValueError("media download deadline 无效")
    output, started = Path(destination), clock()
    try:
        with urllib.request.urlopen(url, timeout=timeout_seconds) as response:
            with output.open("wb") as destination_file:
                remaining = max_bytes
                while True:
                    if clock() - started > deadline_seconds:
                        raise RuntimeError("DOWNLOAD_TIMEOUT")
                    chunk = response.read(min(64 * 1024, remaining + 1))
                    if clock() - started > deadline_seconds:
                        raise RuntimeError("DOWNLOAD_TIMEOUT")
                    if not chunk:
                        break
                    if len(chunk) > remaining:
                        raise RuntimeError("DOWNLOAD_TOO_LARGE")
                    destination_file.write(chunk)
                    remaining -= len(chunk)
    except Exception as error:
        known = {"DOWNLOAD_TIMEOUT", "DOWNLOAD_TOO_LARGE"}
        error_type = str(error) if isinstance(error, RuntimeError) and str(error) in known else type(error).__name__
        cleanup_error_type = None
        try:
            output.unlink(missing_ok=True)
        except OSError as cleanup_error:
            cleanup_error_type = type(cleanup_error).__name__
    else:
        return output
    failure_reason = f"{error_type} while reading remote media"
    if cleanup_error_type:
        failure_reason += f"; partial file cleanup failed with {cleanup_error_type}"
    raise RuntimeError(
        f"Failed to download from {_safe_url_hostname(url)}: {failure_reason}"
    ) from None


def _minimal_environment():
    return {
        name: value for name, value in os.environ.items()
        if name.upper() in SAFE_ENV_NAMES
    }


def _remove_partial(output):
    try:
        output.unlink(missing_ok=True)
    except OSError as error:
        raise RuntimeError(
            f"DOWNLOAD_CLEANUP_FAILED:{type(error).__name__}"
        ) from None


def temporary_destination(value):
    path = Path(value)
    if not path.is_absolute() or path.exists() or path.is_symlink():
        raise ValueError("download destination 必须是不存在的绝对路径")
    try:
        parent = path.parent.resolve(strict=True)
        parent.relative_to(Path(tempfile.gettempdir()).resolve(strict=True))
    except (OSError, ValueError):
        raise ValueError("download destination 必须位于临时目录") from None
    return parent / path.name


def download_http_file(
    url, destination, *, timeout_seconds=30, max_bytes=MAX_MEDIA_BYTES,
    deadline_seconds=120, run=subprocess.run, python_executable=sys.executable,
    project_root=None,
):
    if not is_http_url(url):
        raise ValueError("Media URL must use http or https")
    project = Path(project_root or Path(__file__).resolve().parents[2]).resolve()
    output = temporary_destination(destination)
    helper_relative = Path("automation/download_candidate_media.py")
    command = [
        str(Path(python_executable)), str(project / helper_relative),
        "--destination", str(output), "--socket-timeout", str(timeout_seconds),
        "--max-bytes", str(max_bytes), "--deadline", str(deadline_seconds),
    ]
    try:
        with open_verified_source(project, helper_relative, lock_replacement=True):
            completed = run(
                command, cwd=project, env=_minimal_environment(), input=url,
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, text=True,
                timeout=deadline_seconds, shell=False, check=False,
            )
    except subprocess.TimeoutExpired:
        _remove_partial(output)
        raise RuntimeError("DOWNLOAD_TIMEOUT") from None
    except OSError:
        _remove_partial(output)
        raise RuntimeError("DOWNLOAD_START_FAILED") from None
    if completed.returncode != 0 or not output.is_file():
        _remove_partial(output)
        raise RuntimeError("DOWNLOAD_FAILED")
    return output
