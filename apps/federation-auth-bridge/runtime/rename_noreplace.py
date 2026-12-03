#!/usr/bin/env python3
"""Bounded Linux renameat2(RENAME_NOREPLACE) helper for the auth bridge."""
import ctypes
import errno
import json
import os
import sys

MAX_FRAME_BYTES = 16 * 1024
MAX_PATH_BYTES = 4096
AT_FDCWD = -100
RENAME_NOREPLACE = 1

def emit(status):
    print(json.dumps({"status": status}, separators=(",", ":")))
    return 0

def frame():
    raw = sys.stdin.buffer.read(MAX_FRAME_BYTES + 1)
    if not raw or len(raw) > MAX_FRAME_BYTES:
        return None
    try:
        value = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return None
    if not isinstance(value, dict) or set(value) != {"protocolVersion", "runtimeDirectory", "source", "destination"} or value.get("protocolVersion") != 1:
        return None
    for key in ("runtimeDirectory", "source", "destination"):
        item = value.get(key)
        if not isinstance(item, str) or not item or "\0" in item or not os.path.isabs(item) or len(item.encode("utf-8")) > MAX_PATH_BYTES:
            return None
    runtime = os.path.realpath(value["runtimeDirectory"])
    try:
        if os.path.commonpath([runtime, os.path.realpath(os.path.dirname(value["source"]))]) != runtime or os.path.commonpath([runtime, os.path.realpath(os.path.dirname(value["destination"]))]) != runtime:
            return None
    except ValueError:
        return None
    return value

def main():
    value = frame()
    if value is None:
        return emit("invalid")
    try:
        call = ctypes.CDLL(None, use_errno=True).renameat2
    except AttributeError:
        return emit("unsupported")
    call.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    call.restype = ctypes.c_int
    if call(AT_FDCWD, os.fsencode(value["source"]), AT_FDCWD, os.fsencode(value["destination"]), RENAME_NOREPLACE) == 0:
        return emit("renamed")
    error = ctypes.get_errno()
    if error in {errno.EEXIST, errno.ENOTEMPTY}:
        return emit("destination_exists")
    if error in {errno.ENOSYS, errno.EINVAL, errno.EOPNOTSUPP, errno.EXDEV}:
        return emit("unsupported")
    return emit("failed")

raise SystemExit(main())
