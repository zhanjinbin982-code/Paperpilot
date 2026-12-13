"""Remember model API keys for the current Windows user with DPAPI."""

import ctypes
import hashlib
import os
from ctypes import wintypes
from pathlib import Path
from tempfile import NamedTemporaryFile


CAN_REMEMBER = os.name == 'nt'


class DataBlob(ctypes.Structure):
    _fields_ = [('size', wintypes.DWORD), ('data', ctypes.POINTER(ctypes.c_ubyte))]


def _dpapi(data, *, protect):
    crypt = ctypes.WinDLL('crypt32', use_last_error=True)
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    operation = crypt.CryptProtectData if protect else crypt.CryptUnprotectData
    blob = ctypes.POINTER(DataBlob)
    description = wintypes.LPCWSTR if protect else ctypes.POINTER(wintypes.LPWSTR)
    operation.argtypes = (blob, description, blob, ctypes.c_void_p, ctypes.c_void_p, wintypes.DWORD, blob)
    operation.restype = wintypes.BOOL
    kernel.LocalFree.argtypes = (ctypes.c_void_p,)
    kernel.LocalFree.restype = ctypes.c_void_p

    buffer = (ctypes.c_ubyte * len(data)).from_buffer_copy(data)
    incoming = DataBlob(len(data), buffer)
    result = DataBlob()
    if not operation(ctypes.byref(incoming), None, None, None, None, 1, ctypes.byref(result)):
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        return ctypes.string_at(result.data, result.size)
    finally:
        kernel.LocalFree(ctypes.cast(result.data, ctypes.c_void_p))


def credential_path(directory, profile):
    identity = f'{profile.provider}\n{profile.endpoint}'.encode('utf-8')
    return directory / (hashlib.sha256(identity).hexdigest() + '.bin')


def read_key(directory, profile):
    if not CAN_REMEMBER or profile.provider == 'ollama':
        return ''
    path = credential_path(directory, profile)
    try:
        encrypted = path.read_bytes()
    except FileNotFoundError:
        return ''
    try:
        return _dpapi(encrypted, protect=False).decode('ascii')
    except (OSError, UnicodeError):
        raise OSError('无法读取这个 Windows 账户保存的密钥，请重新输入 API Key。') from None


def save_key(directory, profile, key):
    encoded = _dpapi(key.encode('ascii'), protect=True)
    directory.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=directory, delete=False) as temp:
        path = Path(temp.name)
        try:
            temp.write(encoded)
            temp.close()
            path.replace(credential_path(directory, profile))
        finally:
            path.unlink(missing_ok=True)


def remove_key(directory, profile):
    path = credential_path(directory, profile)
    try:
        path.unlink()
    except FileNotFoundError:
        return False
    return True
