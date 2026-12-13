"""Create desktop shortcuts using the Windows Shell COM interfaces."""

import ctypes
import subprocess
from pathlib import Path
from uuid import UUID


def _guid(value):
    return (ctypes.c_ubyte * 16).from_buffer_copy(UUID(value).bytes_le)


def desktop_directory():
    desktop_id = _guid('B4BFCC3A-DB2C-424C-B029-7FE99A87C641')
    path = ctypes.c_wchar_p()
    ole = ctypes.OleDLL('ole32')
    ctypes.OleDLL('shell32').SHGetKnownFolderPath(ctypes.byref(desktop_id), 0, None, ctypes.byref(path))
    try:
        return Path(path.value)
    finally:
        ole.CoTaskMemFree.restype = None
        ole.CoTaskMemFree(path)


def _method(interface, index, result, *arguments):
    vtable = ctypes.cast(interface, ctypes.POINTER(ctypes.POINTER(ctypes.c_void_p))).contents
    return ctypes.WINFUNCTYPE(result, ctypes.c_void_p, *arguments)(vtable[index])


def save_shortcut(destination, target, arguments, working_dir, icon):
    ole = ctypes.OleDLL('ole32')
    initialize = ctypes.WinDLL('ole32').CoInitialize
    initialize.restype = ctypes.c_long
    result = initialize(None)
    # The caller may already be in a multithreaded COM apartment.
    if result < 0 and (result & 0xFFFFFFFF) != 0x80010106:
        raise OSError(f'Could not initialize Windows COM (0x{result & 0xFFFFFFFF:08X}).')

    link = ctypes.c_void_p()
    persist = ctypes.c_void_p()
    try:
        shell_link = _guid('00021401-0000-0000-C000-000000000046')
        link_interface = _guid('000214F9-0000-0000-C000-000000000046')
        file_interface = _guid('0000010B-0000-0000-C000-000000000046')
        ole.CoCreateInstance(ctypes.byref(shell_link), None, 1, ctypes.byref(link_interface), ctypes.byref(link))

        # IShellLinkW methods in Windows SDK order.
        settings = (
            (20, str(target)),                 # SetPath
            (9, str(working_dir)),             # SetWorkingDirectory
            (11, subprocess.list2cmdline([str(arg) for arg in arguments])),  # SetArguments
            (7, 'Paperpilot PDF translation and paper reading workspace'),   # SetDescription
        )
        for index, value in settings:
            _method(link, index, ctypes.HRESULT, ctypes.c_wchar_p)(link, value)
        _method(link, 17, ctypes.HRESULT, ctypes.c_wchar_p, ctypes.c_int)(link, str(icon), 0)

        # IUnknown::QueryInterface followed by IPersistFile::Save.
        _method(link, 0, ctypes.HRESULT, ctypes.c_void_p, ctypes.POINTER(ctypes.c_void_p))(
            link, ctypes.byref(file_interface), ctypes.byref(persist))
        _method(persist, 6, ctypes.HRESULT, ctypes.c_wchar_p, ctypes.c_int)(persist, str(destination), 1)
    finally:
        for interface in (persist, link):
            if interface:
                _method(interface, 2, ctypes.c_ulong)(interface)
        if result >= 0:
            ole.CoUninitialize.restype = None
            ole.CoUninitialize()
