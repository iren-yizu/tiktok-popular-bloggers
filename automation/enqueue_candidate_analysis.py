import argparse
import json
import os
import subprocess
import sys
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[1]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from automation.candidate_analysis.batch_files import validate_job, validate_profile_root
from automation.candidate_analysis.dispatch_state import create_json
from automation.candidate_analysis.safe_attachment import open_verified_source
from automation.candidate_analysis.safe_json import MAX_JSON_BYTES


SAFE_ENV_NAMES = {
    "PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "APPDATA",
    "LOCALAPPDATA", "PROGRAMDATA", "COMSPEC",
}


def _minimal_environment():
    return {
        name: value for name, value in os.environ.items()
        if name.upper() in SAFE_ENV_NAMES
    }


def enqueue(profile_root, project_root, job, *, spawn=subprocess.Popen):
    root = validate_profile_root(profile_root)
    project = Path(project_root).resolve(strict=True)
    if project != PROJECT_ROOT:
        raise ValueError("project root 不是固定工程目录")
    validated = validate_job(job)
    create_json(root, "queue", f"{validated['batchId']}.json", validated)
    dispatcher = project / "automation/dispatch_candidate_analysis.py"
    flags = 0
    if os.name == "nt":
        flags = subprocess.CREATE_NO_WINDOW | subprocess.DETACHED_PROCESS
    with open_verified_source(
        project, Path("automation/dispatch_candidate_analysis.py"),
        lock_replacement=True,
    ):
        spawn(
            [sys.executable, str(dispatcher), "--profile-root", str(root)],
            cwd=project, env=_minimal_environment(), stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, shell=False,
            creationflags=flags, close_fds=True,
        )
    return root / "state/candidate-analysis/queue" / f"{validated['batchId']}.json"


def main(argv=None):
    parser = argparse.ArgumentParser()
    parser.add_argument("--profile-root", required=True)
    parser.add_argument("--project-root", required=True)
    arguments = parser.parse_args(argv)
    encoded = sys.stdin.buffer.read(MAX_JSON_BYTES + 1)
    if len(encoded) > MAX_JSON_BYTES:
        return 2
    try:
        value = json.loads(encoded.decode("utf-8"))
        enqueue(arguments.profile_root, arguments.project_root, value)
    except Exception:
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
