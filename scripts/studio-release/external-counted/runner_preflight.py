"""Fail-closed external admission checks for the disposable synthetic runner."""
import errno
from hashlib import sha256
import json
import os
from pathlib import Path
import socket
import stat
import sys
from time import time

from provider_gate import Denied
from structured_envelope_review import unique_object
from witness_service import SignedWitnessClient
from witness_signatures import check_keyring, verify

GIB = 2**30
MIB = 2**20
CGROUP = Path("/sys/fs/cgroup")
POLICY_FIELDS = {
    "version", "runner_machine_sha256", "witness_host_id", "runner_operator", "witness_custodian",
    "backend_tree", "frontend_tree", "scenario", "expires_at", "retention_until",
    "transport", "independent_restore_domain", "runner_witness_admin_denied",
}


def restriction(label, passed, details=""):
    print(f"PREFLIGHT {'PASS' if passed else 'HOLD'} {label} {details}", flush=True)
    return passed


def mount_info():
    mounts = {}
    for line in Path("/proc/self/mountinfo").read_text().splitlines():
        header, fs = line.split(" - ", 1)
        fields = header.split()
        mounts[fields[4]] = (fields[2], fields[5].split(","), fs.split()[0])
    return mounts


def capacity(path):
    fs = os.statvfs(path)
    return (fs.f_blocks * fs.f_frsize, fs.f_bavail * fs.f_frsize)


def check_host(root, expected_disk, max_bytes, result):
    root, disk, evidence = (Path(path).resolve(strict=True) for path in (root, expected_disk, result))
    mounts = mount_info()
    disk_mount, host_root = mounts.get(str(disk)), mounts["/"]
    if (disk_mount is None or disk_mount[0] == host_root[0] or disk_mount[2] not in {"ext4", "xfs"}
            or root == disk or disk not in root.parents or root.stat().st_dev != disk.stat().st_dev):
        raise Denied("Docker data root must be on the approved dedicated ext4 or XFS runner filesystem")
    total, free = capacity(disk)
    evidence_info = evidence.stat()
    if (not stat.S_ISDIR(evidence_info.st_mode) or evidence_info.st_uid != os.geteuid()
            or stat.S_IMODE(evidence_info.st_mode) != 0o700):
        raise Denied("runner requires its own private 0700 evidence directory")
    evidence_free = capacity(evidence)[1]
    maximum = int(max_bytes)
    if not 20 * GIB <= free <= total <= maximum <= 128 * GIB or evidence_free < 100 * MIB:
        raise Denied("runner disk capacity or evidence headroom outside approved limits")
    print(f"PREFLIGHT PASS dedicated-docker-disk capacity_bytes={total} available_bytes={free}"
          f" approved_max_bytes={maximum} evidence_available_bytes={evidence_free}")


def disk_limit_probe():
    file = Path("/disk-probe/admission-write")
    try:
        with file.open("xb", buffering=0) as stream:
            for _ in range(2):
                stream.write(b"Q" * MIB)
    except OSError as error:
        if error.errno != errno.ENOSPC:
            raise
        return file.stat().st_size == MIB
    finally:
        file.unlink(missing_ok=True)
    return False


def rootfs_read_only():
    file = Path("/studio-preflight-readonly-check")
    try:
        file.touch(exist_ok=False)
    except OSError as error:
        return error.errno == errno.EROFS
    else:
        file.unlink()
        return False


def no_worker_network():
    if {name for _, name in socket.if_nameindex()} != {"lo"}:
        return False
    endpoints = ((socket.AF_INET, ("192.0.2.1", 443)), (socket.AF_INET6, ("2001:db8::1", 443)))
    blocked = {errno.ENETUNREACH, errno.EADDRNOTAVAIL, errno.EAFNOSUPPORT, errno.EACCES}
    for family, address in endpoints:
        try:
            with socket.socket(family) as direct:
                direct.settimeout(1)
                direct.connect(address)
        except OSError as error:
            if error.errno not in blocked:
                return False
        else:
            return False
    return True


def check_kernel(role, expected_mem, expected_cpu):
    expected_mem, expected_cpu = int(expected_mem), int(expected_cpu)
    mount = mount_info()
    cgroup = mount.get(str(CGROUP), ("", [], ""))
    quota, period = (CGROUP / "cpu.max").read_text().split()
    memory = (CGROUP / "memory.max").read_text().strip()
    swap = (CGROUP / "memory.swap.max").read_text().strip()
    fields = dict(line.split(":", 1) for line in Path("/proc/self/status").read_text().splitlines() if ":" in line)
    work, scratch = capacity("/work")[0], capacity("/tmp")[0]
    disk = (work, scratch) == (640 * MIB, 768 * MIB) and all(
        mount.get(path, ("", [], ""))[2] == "tmpfs" for path in ("/work", "/tmp", "/disk-probe")
    )
    checks = [
        restriction("cgroup-v2-readonly", cgroup[2] == "cgroup2" and "ro" in cgroup[1], role),
        restriction("effective-cpu", quota != "max" and int(quota) * 1000 == expected_cpu * int(period),
                    f"{role} actual={quota}/{period} expected_millicores={expected_cpu}"),
        restriction("effective-memory", memory == str(expected_mem), f"{role} actual={memory} expected={expected_mem}"),
        restriction("effective-swap", swap == "0", f"{role} actual={swap}"),
        restriction("tmpfs-kernel-limit", disk and disk_limit_probe(), f"{role} work={work} tmp={scratch}"),
        restriction("rootfs-readonly", rootfs_read_only(), role),
        restriction("no-capabilities", int(fields["CapEff"], 16) == 0 and fields["NoNewPrivs"].strip() == "1", role),
        restriction("worker-network-none", no_worker_network(), role),
        restriction("daemon-socket-and-witness-storage-absent",
                    not any(Path(path).exists() for path in ("/var/run/docker.sock", "/runner/witness-storage",
                                                              "/runner/authority")), role),
    ]
    if not all(checks):
        raise Denied("effective kernel or isolation controls differ from the approved profile")


def check_policy(directory, fingerprint, backend, frontend, scenario):
    root = Path(directory).resolve(strict=True)
    keyring = check_keyring(root / "allowed-signers", fingerprint)
    approved_policy = root / "authority.json"
    data = approved_policy.read_bytes()
    if not 0 < len(data) <= 8192:
        raise Denied("external witness authority statement missing or oversized")
    signature = root / "authority.json.sig"
    if not 0 < signature.stat().st_size <= 4096:
        raise Denied("external witness authority signature missing or oversized")
    verify(keyring, data, signature.read_text())
    policy = json.loads(data, object_pairs_hook=unique_object)
    local_runner = sha256(Path("/etc/machine-id").read_bytes().strip()).hexdigest()
    if (type(policy) is not dict or policy.keys() != POLICY_FIELDS or type(policy["version"]) is not int
            or policy["version"] != 1
            or (policy["backend_tree"], policy["frontend_tree"], policy["scenario"]) != (backend, frontend, scenario)
            or policy["runner_machine_sha256"] != local_runner
            or policy["transport"] != "ssh-streamlocal"
            or policy["independent_restore_domain"] is not True
            or policy["runner_witness_admin_denied"] is not True
            or any(type(policy[key]) is not str or not 1 <= len(policy[key].strip()) <= 120
                   for key in ("runner_operator", "witness_custodian", "witness_host_id"))
            or policy["runner_operator"].strip().casefold() == policy["witness_custodian"].strip().casefold()
            or policy["witness_host_id"] == local_runner
            or type(policy["expires_at"]) is not int or type(policy["retention_until"]) is not int
            or not time() < policy["expires_at"] <= policy["retention_until"]):
        raise Denied("signed witness authority conflicts with the reviewed runner, scenario, or independent custody")
    print(f"PREFLIGHT PASS signed-custody-statement sha256={sha256(data).hexdigest()}"
          " kind=operator-attestation")


def probe_witness(fingerprint):
    keyring = check_keyring("/runner/witness-trust/allowed-signers", fingerprint)
    endpoint = Path("/runner/witness/witness.sock")
    if not stat.S_ISSOCK(endpoint.lstat().st_mode):
        raise Denied("approved witness relay must be a Unix socket")
    if SignedWitnessClient(endpoint, keyring).identify() != "fresh":
        raise Denied("already-initialized witness cannot anchor a new qualification")
    print("PREFLIGHT PASS challenge-authenticated-fresh-witness")


if __name__ == "__main__":
    mode, *args = sys.argv[1:]
    try:
        {"host": check_host, "kernel": check_kernel, "policy": check_policy, "witness": probe_witness}[mode](*args)
    except (Denied, OSError, ValueError) as error:
        print(f"PREFLIGHT HOLD {mode}: {error}", file=sys.stderr)
        raise SystemExit(1)
