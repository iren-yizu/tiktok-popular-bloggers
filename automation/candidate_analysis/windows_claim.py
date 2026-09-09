import ctypes
import msvcrt

from ctypes import wintypes


def mark_delete(opened_file):
    class FileDispositionInfo(ctypes.Structure):
        _fields_ = [("DeleteFile", ctypes.c_ubyte)]

    operation = ctypes.WinDLL("kernel32", use_last_error=True).SetFileInformationByHandle
    operation.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
    operation.restype = wintypes.BOOL
    information = FileDispositionInfo(1)
    handle = msvcrt.get_osfhandle(opened_file.fileno())
    if not operation(handle, 4, ctypes.byref(information), ctypes.sizeof(information)):
        raise ctypes.WinError(ctypes.get_last_error())
