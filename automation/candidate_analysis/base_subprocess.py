import os
from pathlib import Path

from automation.candidate_analysis.safe_attachment import open_verified_source


COMMAND_TIMEOUT_SECONDS = 120
PASSTHROUGH_ENVIRONMENT = (
    "PATH",
    "PATHEXT",
    "SYSTEMROOT",
    "WINDIR",
    "COMSPEC",
    "APPDATA",
    "LOCALAPPDATA",
    "USERPROFILE",
    "HOMEDRIVE",
    "HOMEPATH",
    "HOME",
    "TEMP",
    "TMP",
    "TMPDIR",
    "LANG",
    "LC_ALL",
)


def resolve_lark_executable(provided, system_runner, system_name, find_executable):
    executable = provided
    if executable is None:
        executable_name = "lark-cli.cmd" if system_name == "Windows" else "lark-cli"
        executable = find_executable(executable_name)
        if executable is None:
            raise RuntimeError(f"找不到 {executable_name!r} 可执行入口")
    if not system_runner:
        return executable
    executable_path = Path(executable)
    if system_name == "Windows":
        valid = (
            executable_path.is_absolute()
            and executable_path.name.lower() == "lark-cli.cmd"
            and executable_path.is_file()
        )
        if not valid:
            raise ValueError("Windows 系统 runner 必须使用存在的绝对路径 lark-cli.cmd")
    elif not executable_path.is_absolute() or not executable_path.is_file():
        raise ValueError("系统 runner 的 lark_executable 必须是存在的绝对路径")
    return str(executable_path.resolve(strict=True))


def minimal_lark_environment():
    return {
        name: os.environ[name]
        for name in PASSTHROUGH_ENVIRONMENT
        if name in os.environ
    }


def run_system_base_command(run_command, executable, argv, project_root):
    executable_path = Path(executable)
    with open_verified_source(
        executable_path.parent,
        executable_path.name,
        lock_replacement=True,
    ):
        return run_command(
            argv,
            cwd=project_root,
            capture_output=True,
            text=True,
            shell=False,
            check=False,
            timeout=COMMAND_TIMEOUT_SECONDS,
            env=minimal_lark_environment(),
        )
