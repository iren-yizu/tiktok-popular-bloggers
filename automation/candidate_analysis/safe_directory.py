import os
import stat
from contextlib import contextmanager
from pathlib import Path


def _validate_directory(root, requested):
    try:
        metadata = requested.lstat()
        resolved = requested.resolve(strict=True)
    except OSError:
        raise ValueError("可信目录不存在") from None
    attributes = getattr(metadata, "st_file_attributes", 0)
    reparse_flag = getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0)
    if (requested.is_symlink() or attributes & reparse_flag
            or not resolved.is_dir() or not resolved.is_relative_to(root)):
        raise ValueError("可信目录越界或为 reparse point")
    return resolved


@contextmanager
def locked_verified_directory(profile_root, directory):
    root = Path(profile_root).resolve(strict=True)
    requested = Path(directory)
    resolved = _validate_directory(root, requested)
    if os.name == "nt":
        handle = _open_windows_directory(requested)
        body_error = None
        try:
            locked_path = _validate_directory(root, requested)
            if locked_path != resolved or _windows_final_path(handle) != resolved:
                raise ValueError("可信目录最终句柄路径不一致")
            yield resolved
        except BaseException as error:
            body_error = error
            raise
        finally:
            try:
                _close_windows_handle(handle)
            except BaseException:
                if body_error is None:
                    raise
                body_error.add_note("关闭可信目录 CloseHandle 失败")
        return
    flags = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0)
    descriptor = os.open(requested, flags)
    try:
        metadata = os.fstat(descriptor)
        final_path = Path(os.readlink(f"/proc/self/fd/{descriptor}")).resolve()
        if not stat.S_ISDIR(metadata.st_mode) or final_path != resolved:
            raise ValueError("可信目录最终句柄路径不一致")
        yield resolved
    finally:
        os.close(descriptor)


def _open_windows_directory(path):
    import ctypes
    from ctypes import wintypes

    create = ctypes.WinDLL("kernel32", use_last_error=True).CreateFileW
    create.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD,
                       wintypes.LPVOID, wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
    create.restype = wintypes.HANDLE
    handle = create(str(path), 0x80000000, 0x00000003, None, 3,
                    0x02000000 | 0x00200000, None)
    if handle == wintypes.HANDLE(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    return handle


def _windows_final_path(handle):
    import ctypes
    from ctypes import wintypes

    operation = ctypes.WinDLL("kernel32", use_last_error=True).GetFinalPathNameByHandleW
    operation.argtypes = [wintypes.HANDLE, wintypes.LPWSTR, wintypes.DWORD, wintypes.DWORD]
    operation.restype = wintypes.DWORD
    length = operation(handle, None, 0, 0)
    if not length:
        raise ctypes.WinError(ctypes.get_last_error())
    buffer = ctypes.create_unicode_buffer(length + 1)
    if not operation(handle, buffer, len(buffer), 0):
        raise ctypes.WinError(ctypes.get_last_error())
    value = buffer.value
    if value.startswith("\\\\?\\UNC\\"):
        value = "\\\\" + value[8:]
    elif value.startswith("\\\\?\\"):
        value = value[4:]
    return Path(value).resolve()


def _close_windows_handle(handle):
    import ctypes
    from ctypes import wintypes

    operation = ctypes.WinDLL("kernel32", use_last_error=True).CloseHandle
    operation.argtypes = [wintypes.HANDLE]
    operation.restype = wintypes.BOOL
    if not operation(handle):
        raise ctypes.WinError(ctypes.get_last_error())
