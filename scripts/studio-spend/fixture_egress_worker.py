"""Linux fixture worker: stdin/stdout IPC with no socket creation or connection."""
import ctypes
import errno
import json
import os
import socket
import sys


class SocketArgument(ctypes.Structure):
    _fields_ = [("arg", ctypes.c_uint), ("op", ctypes.c_int),
                ("datum_a", ctypes.c_uint64), ("datum_b", ctypes.c_uint64)]


def deny_network_syscalls(*, allow_unix_ipc=False):
    lib = ctypes.CDLL("libseccomp.so.2", use_errno=True)
    lib.seccomp_init.argtypes = [ctypes.c_uint32]
    lib.seccomp_init.restype = ctypes.c_void_p
    lib.seccomp_syscall_resolve_name.argtypes = [ctypes.c_char_p]
    lib.seccomp_rule_add.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int, ctypes.c_uint]
    lib.seccomp_rule_add_array.argtypes = [
        ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int, ctypes.c_uint,
        ctypes.POINTER(SocketArgument),
    ]
    lib.seccomp_load.argtypes = [ctypes.c_void_p]
    lib.seccomp_release.argtypes = [ctypes.c_void_p]
    context = lib.seccomp_init(0x7FFF0000)  # Permit ordinary non-network syscalls.
    if not context:
        raise RuntimeError("seccomp initialization failed")
    try:
        deny = 0x50000 | errno.EPERM
        calls = (b"io_uring_setup", b"pidfd_getfd")
        if not allow_unix_ipc:
            calls += (b"connect",)
        for name in calls:
            syscall = lib.seccomp_syscall_resolve_name(name)
            if syscall < 0 or lib.seccomp_rule_add(context, deny, syscall, 0):
                raise RuntimeError("seccomp rule installation failed")
        # SCMP_CMP_NE: a routed worker may open only AF_UNIX sockets for
        # the broker IPC mount. Its Docker network namespace is separate.
        non_unix = SocketArgument(0, 1, socket.AF_UNIX, 0)
        for name in (b"socket", b"socketpair"):
            syscall = lib.seccomp_syscall_resolve_name(name)
            if syscall < 0:
                raise RuntimeError("seccomp socket syscall resolution failed")
            result = (lib.seccomp_rule_add_array(context, deny, syscall, 1, ctypes.byref(non_unix))
                      if allow_unix_ipc else lib.seccomp_rule_add(context, deny, syscall, 0))
            if result:
                raise RuntimeError("seccomp socket rule installation failed")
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
