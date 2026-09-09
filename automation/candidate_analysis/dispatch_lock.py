import errno
import os
import stat
import time
from contextlib import contextmanager
from pathlib import Path

from automation.candidate_analysis.safe_attachment import _final_path
from automation.candidate_analysis.safe_directory import locked_verified_directory


def _open_lock_file(path):
    if os.name != "nt":
        flags = os.O_CREAT | os.O_RDWR | getattr(os, "O_NOFOLLOW", 0)
        return os.fdopen(os.open(path, flags, 0o600), "r+b")
    import ctypes
    import msvcrt
    from ctypes import wintypes

    operation = ctypes.WinDLL("kernel32", use_last_error=True).CreateFileW
    operation.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD,
                          wintypes.LPVOID, wintypes.DWORD, wintypes.DWORD,
                          wintypes.HANDLE]
    operation.restype = wintypes.HANDLE
    handle = operation(str(path), 0xC0000000, 0x00000003, None, 4,
                       0x00000080 | 0x00200000, None)
    if handle == wintypes.HANDLE(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        descriptor = msvcrt.open_osfhandle(handle, os.O_RDWR | os.O_BINARY)
        return os.fdopen(descriptor, "r+b")
    except BaseException:
        ctypes.WinDLL("kernel32", use_last_error=True).CloseHandle(handle)
        raise


def _verified_lock_file(profile_root, lock_path):
    root = Path(profile_root).resolve(strict=True)
    expected = Path(os.path.abspath(lock_path))
    opened = _open_lock_file(expected)
    metadata = os.fstat(opened.fileno())
    reparse = getattr(metadata, "st_file_attributes", 0) & getattr(
        stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0
    )
    if not stat.S_ISREG(metadata.st_mode) or reparse or _final_path(opened) != expected:
        opened.close()
        raise ValueError("dispatcher lock 必须是 Profile 内普通文件")
    return opened


def _lock_windows(lock_file):
    import msvcrt
    while True:
        try:
            msvcrt.locking(lock_file.fileno(), msvcrt.LK_NBLCK, 1)
            return
        except OSError as error:
            if error.errno not in {errno.EACCES, errno.EAGAIN}:
                raise
            time.sleep(0.1)


@contextmanager
def dispatcher_lock(profile_root, lock_path):
    root = Path(profile_root).resolve(strict=True)
    path = Path(lock_path)
    with locked_verified_directory(root, path.parent):
        lock_file = _verified_lock_file(root, path)
        if os.fstat(lock_file.fileno()).st_size == 0:
            lock_file.write(b"0")
            lock_file.flush()
        lock_file.seek(0)
        try:
            if os.name == "nt":
                _lock_windows(lock_file)
            else:
                import fcntl
                fcntl.flock(lock_file.fileno(), fcntl.LOCK_EX)
        except OSError as error:
            lock_file.close()
            raise RuntimeError("candidate dispatcher 加锁失败") from error
        body_error = None
        try:
            yield
        except BaseException as error:
            body_error = error
            raise
        finally:
            try:
                lock_file.seek(0)
                if os.name == "nt":
                    import msvcrt
                    msvcrt.locking(lock_file.fileno(), msvcrt.LK_UNLCK, 1)
                else:
                    import fcntl
                    fcntl.flock(lock_file.fileno(), fcntl.LOCK_UN)
                lock_file.close()
            except BaseException:
                if body_error is None:
                    raise
                body_error.add_note("dispatcher lock 释放失败")
