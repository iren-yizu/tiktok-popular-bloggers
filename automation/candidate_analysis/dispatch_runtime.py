import json
import os
import subprocess
from pathlib import Path

from automation.candidate_analysis.batch_files import _ensure_fixed_directory, validate_profile_root
from automation.candidate_analysis.dispatch_cleanup import safe_archive_summary
from automation.candidate_analysis.dispatch_state import atomic_write_profile_bytes
from automation.candidate_analysis.safe_attachment import open_verified_source
from automation.candidate_analysis.safe_directory import locked_verified_directory
from automation.candidate_analysis.safe_json import MAX_JSON_BYTES
from automation.candidate_analysis.validation import validate_model_fields


PYTHON312 = Path("C:/Users/yizu/AppData/Local/Programs/Python/Python312/python.exe")
HERMES = Path("C:/Users/yizu/AppData/Local/Programs/Python/Python312/Scripts/hermes.exe")
PROJECT_ROOT = Path(__file__).resolve().parents[2]
SAFE_ENV_NAMES = {
    "PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "APPDATA",
    "LOCALAPPDATA", "PROGRAMDATA", "COMSPEC",
}
MODEL_FIELDS = {"标题翻译", "口播内容摘要", "字幕翻译", "建议搜索标签"}


def minimal_environment(profile_root):
    environment = {name: value for name, value in os.environ.items() if name.upper() in SAFE_ENV_NAMES}
    environment["HERMES_HOME"] = str(Path(profile_root).resolve())
    return environment


def render_generation_prompt(candidate, *, project_root=PROJECT_ROOT):
    business = {
        "title_translation_source": candidate["title_translation_source"],
        "transcript": candidate["transcript"],
        "video_tags": candidate["video_tags"],
    }
    project = Path(project_root).resolve(strict=True)
    prompt_path = Path("prompts/tiktok-candidate-analysis.md")
    with open_verified_source(project, prompt_path, lock_replacement=True) as source:
        encoded = source.read(MAX_JSON_BYTES + 1)
    if len(encoded) > MAX_JSON_BYTES:
        raise ValueError("候选分析 Prompt 超过安全读取上限")
    try:
        contract = encoded.decode("utf-8")
    except UnicodeDecodeError:
        raise ValueError("候选分析 Prompt 必须是 UTF-8") from None
    return contract.rstrip() + "\n\n" + json.dumps(
        business, ensure_ascii=False, separators=(",", ":"),
    )


def generate_candidate(candidate, *, profile_root, run=subprocess.run,
                       python_executable=PYTHON312, project_root=PROJECT_ROOT,
                       timeout=13_800):
    helper = Path(project_root) / "automation" / "candidate_analysis" / "hermes_generate.py"
    try:
        completed = run(
            [str(Path(python_executable)), str(helper)], cwd=str(Path(project_root)),
            env=minimal_environment(profile_root),
            input=render_generation_prompt(candidate, project_root=project_root),
            capture_output=True, text=True, timeout=timeout, shell=False,
        )
    except subprocess.TimeoutExpired:
        raise RuntimeError("MODEL_TIMEOUT") from None
    except OSError:
        raise RuntimeError("MODEL_START_FAILED") from None
    if completed.returncode != 0:
        raise RuntimeError("MODEL_EXIT_NONZERO")
    try:
        decoded = json.loads(completed.stdout)
    except (TypeError, json.JSONDecodeError):
        raise ValueError("MODEL_JSON_INVALID") from None
    return validate_model_fields(decoded)


def safe_summary_text(summary):
    return json.dumps(
        safe_archive_summary(summary), ensure_ascii=False, separators=(",", ":"),
    )


def send_notification(summary, profile_root, *, run=subprocess.run,
                      hermes_executable=HERMES):
    message = safe_summary_text(summary)
    command = [str(Path(hermes_executable)), "send", "--to", "feishu", message]
    try:
        completed = run(
            command, cwd=str(PROJECT_ROOT), env=minimal_environment(profile_root),
            capture_output=True, text=True, timeout=120, shell=False,
        )
    except (OSError, subprocess.SubprocessError):
        return False
    return completed.returncode == 0


def append_safe_log(summary, profile_root, max_bytes=1024 * 1024):
    root = validate_profile_root(profile_root)
    directory = _ensure_fixed_directory(root, ("logs",))
    log_path = directory / "candidate-analysis.log"
    backup = directory / "candidate-analysis.log.1"
    line = (
        json.dumps(
            safe_archive_summary(summary), ensure_ascii=False, separators=(",", ":"),
        ) + "\n"
    ).encode("utf-8")
    with locked_verified_directory(root, directory):
        existing = b""
        if log_path.exists():
            relative = log_path.relative_to(root)
            with open_verified_source(root, relative, lock_replacement=True) as source:
                existing = source.read(MAX_JSON_BYTES + 1)
            if len(existing) > MAX_JSON_BYTES:
                raise ValueError("candidate analysis 日志超过安全读取上限")
        if len(existing) + len(line) > max_bytes:
            atomic_write_profile_bytes(root, ("logs",), backup.name, existing)
            existing = b""
        atomic_write_profile_bytes(root, ("logs",), log_path.name, existing + line)
