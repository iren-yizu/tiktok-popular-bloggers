import os
import shutil
import stat
import tempfile
from contextlib import contextmanager
from pathlib import Path

if os.name == "nt":
    import ctypes
    import msvcrt
    from ctypes import wintypes

    GENERIC_READ = 0x80000000
    GENERIC_WRITE = 0x40000000
    DELETE_ACCESS = 0x00010000
    FILE_SHARE_READ = 0x00000001
    FILE_SHARE_DELETE = 0x00000004
    FILE_FLAG_OPEN_REPARSE_POINT = 0x00200000
    OPEN_EXISTING = 3
    CREATE_NEW = 1
    FILE_ATTRIBUTE_NORMAL = 0x00000080
    INVALID_HANDLE_VALUE = wintypes.HANDLE(-1).value
@contextmanager
def open_verified_source(project_root, relative_path, *, lock_replacement=False,
                         delete_access=False):
    root = Path(project_root).resolve(strict=True)
    try:
        requested_path = Path(relative_path)
    except TypeError as error:
        raise ValueError("附件路径必须是项目目录内的相对路径") from error
    if requested_path.is_absolute():
        raise ValueError(f"附件路径必须是相对路径：{relative_path!r}")
    if ".." in requested_path.parts:
        raise ValueError(f"附件路径不得包含 '..'：{relative_path!r}")
    try:
        if delete_access:
            opener = _open_deletable_source_file
        else:
            opener = _open_locked_source_file if lock_replacement else _open_source_file
        source_file = opener(root / requested_path)
    except FileNotFoundError as error:
        raise ValueError(f"附件文件不存在：{relative_path!r}") from error
    except OSError as error:
        raise ValueError(f"附件路径必须是已存在的普通文件：{relative_path!r}") from error
    try:
        if not stat.S_ISREG(os.fstat(source_file.fileno()).st_mode):
            raise ValueError(f"附件路径必须是已存在的普通文件：{relative_path!r}")
        final_path = _final_path(source_file)
        try:
            final_path.relative_to(root)
        except ValueError as error:
            raise ValueError(f"附件路径必须位于项目目录内：{relative_path!r}") from error
        yield source_file
    finally:
        source_file.close()
@contextmanager
def open_verified_jpeg_source(project_root, relative_path):
    try:
        requested_path = Path(relative_path)
    except TypeError as error:
        raise ValueError("附件路径必须是项目目录内的相对路径") from error
    with open_verified_source(project_root, relative_path) as source_file:
        if requested_path.suffix.lower() not in {".jpg", ".jpeg"}:
            raise ValueError(f"附件只允许 JPEG 扩展名：{relative_path!r}")
        if source_file.read(2) != b"\xff\xd8":
            raise ValueError(f"附件 JPEG magic signature 无效：{relative_path!r}")
        source_file.seek(0)
        yield source_file
@contextmanager
def locked_staged_copy(project_root, source_file):
    root = Path(project_root).resolve(strict=True)
    with tempfile.TemporaryDirectory(
        dir=root, prefix=".candidate-attachment-"
    ) as staging_directory:
        staged_path = Path(staging_directory) / "attachment.jpg"
        staged_file = _open_staged_file(staged_path)
        try:
            source_file.seek(0)
            shutil.copyfileobj(source_file, staged_file)
            staged_file.flush()
            os.fsync(staged_file.fileno())
            if os.name != "nt":
                os.chmod(staged_path, 0o400)
            yield staged_path.relative_to(root)
        finally:
            staged_file.close()


def _open_source_file(path):
    if os.name == "nt":
        return _open_windows_file(
            path,
            GENERIC_READ,
            FILE_SHARE_READ | FILE_SHARE_DELETE,
            OPEN_EXISTING,
            "rb",
            os.O_RDONLY | os.O_BINARY,
        )
    if not hasattr(os, "O_NOFOLLOW"):
        raise RuntimeError("当前平台不支持 O_NOFOLLOW，无法安全打开附件")
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    return os.fdopen(descriptor, "rb")


def _open_locked_source_file(path):
    if os.name == "nt":
        return _open_windows_file(
            path, GENERIC_READ, FILE_SHARE_READ, OPEN_EXISTING, "rb",
            os.O_RDONLY | os.O_BINARY,
            FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT,
        )
    return _open_source_file(path)


def _open_deletable_source_file(path):
    if os.name == "nt":
        return _open_windows_file(
            path, GENERIC_READ | DELETE_ACCESS, FILE_SHARE_READ, OPEN_EXISTING,
            "rb", os.O_RDONLY | os.O_BINARY,
            FILE_ATTRIBUTE_NORMAL | FILE_FLAG_OPEN_REPARSE_POINT,
        )
    return _open_source_file(path)


def _open_staged_file(path):
    if os.name == "nt":
        return _open_windows_file(
            path,
            GENERIC_READ | GENERIC_WRITE,
            FILE_SHARE_READ,
            CREATE_NEW,
            "w+b",
            os.O_RDWR | os.O_BINARY,
        )
    descriptor = os.open(path, os.O_CREAT | os.O_EXCL | os.O_RDWR, 0o600)
    return os.fdopen(descriptor, "w+b")


def _open_windows_file(path, access, share_mode, creation, mode, descriptor_flags,
                       file_flags=FILE_ATTRIBUTE_NORMAL):
    create_file = ctypes.WinDLL("kernel32", use_last_error=True).CreateFileW
    create_file.argtypes = [
        wintypes.LPCWSTR,
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.LPVOID,
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.HANDLE,
    ]
    create_file.restype = wintypes.HANDLE
    handle = create_file(
        str(path), access, share_mode, None, creation, file_flags, None
    )
    if handle == INVALID_HANDLE_VALUE:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        descriptor = msvcrt.open_osfhandle(handle, descriptor_flags)
    except BaseException:
        ctypes.WinDLL("kernel32", use_last_error=True).CloseHandle(handle)
        raise
    try:
        return os.fdopen(descriptor, mode)
    except BaseException as fdopen_error:
        try:
            os.close(descriptor)
        except BaseException:
            fdopen_error.add_note("关闭已转移的文件 descriptor 失败")
        raise


def _final_path(opened_file):
    if os.name != "nt":
        descriptor_path = Path("/proc/self/fd") / str(opened_file.fileno())
        if not descriptor_path.exists():
            raise RuntimeError("当前平台无法从已打开句柄确认附件最终路径")
        return Path(os.readlink(descriptor_path)).resolve()
    get_final_path = ctypes.WinDLL(
        "kernel32", use_last_error=True
    ).GetFinalPathNameByHandleW
    get_final_path.argtypes = [
        wintypes.HANDLE, wintypes.LPWSTR, wintypes.DWORD, wintypes.DWORD
    ]
    get_final_path.restype = wintypes.DWORD
    handle = msvcrt.get_osfhandle(opened_file.fileno())
    length = get_final_path(handle, None, 0, 0)
    if not length:
        raise ctypes.WinError(ctypes.get_last_error())
    buffer = ctypes.create_unicode_buffer(length + 1)
    if not get_final_path(handle, buffer, len(buffer), 0):
        raise ctypes.WinError(ctypes.get_last_error())
    path = buffer.value
    if path.startswith("\\\\?\\UNC\\"):
        path = "\\\\" + path[8:]
    elif path.startswith("\\\\?\\"):
        path = path[4:]
    return Path(path).resolve()
