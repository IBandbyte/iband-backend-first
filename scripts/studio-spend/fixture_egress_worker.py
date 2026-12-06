"""Linux fixture worker: stdin/stdout IPC with no socket creation or connection."""
import ctypes
import errno
import json
import os
import socket
import sys


def deny_network_syscalls():
    lib = ctypes.CDLL("libseccomp.so.2", use_errno=True)
    lib.seccomp_init.argtypes = [ctypes.c_uint32]
    lib.seccomp_init.restype = ctypes.c_void_p
    lib.seccomp_syscall_resolve_name.argtypes = [ctypes.c_char_p]
    lib.seccomp_rule_add.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int, ctypes.c_uint]
    lib.seccomp_load.argtypes = [ctypes.c_void_p]
    lib.seccomp_release.argtypes = [ctypes.c_void_p]
    context = lib.seccomp_init(0x7FFF0000)  # Permit ordinary non-network syscalls.
    if not context:
        raise RuntimeError("seccomp initialization failed")
    try:
        for name in (b"socket", b"socketpair", b"connect", b"io_uring_setup", b"pidfd_getfd"):
            syscall = lib.seccomp_syscall_resolve_name(name)
            if syscall < 0 or lib.seccomp_rule_add(context, 0x50000 | errno.EPERM, syscall, 0):
                raise RuntimeError("seccomp rule installation failed")
        if lib.seccomp_load(context):
            raise RuntimeError("seccomp activation failed")
    finally:
        lib.seccomp_release(context)


def main():
    deny_network_syscalls()
    for family in (socket.AF_INET, socket.AF_INET6, socket.AF_UNIX):
        try:
            with socket.socket(family):
                raise AssertionError("direct socket creation unexpectedly allowed")
        except PermissionError as error:
            if error.errno != errno.EPERM:
                raise
    if any(name in os.environ for name in ("OPENAI_API_KEY", "IBAND_AI_API_KEY", "FIXTURE_BEARER")):
        raise RuntimeError("provider credential available to worker")
    request = json.load(sys.stdin)
    print(json.dumps(request, ensure_ascii=True))


if __name__ == "__main__":
    main()
