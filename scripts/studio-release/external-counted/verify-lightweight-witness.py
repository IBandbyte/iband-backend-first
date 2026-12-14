#!/usr/bin/env python3
"""Measure the existing independent witness under tight local process limits."""
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import os
from pathlib import Path
import subprocess
import socket
import sys
from tempfile import TemporaryDirectory
from time import monotonic, sleep

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "studio-spend"))
from provider_gate import Denied
from witness_service import WitnessClient, _send

MAX_VIRTUAL_BYTES = 64 * 1024 * 1024
TRANSITIONS = 120


def digest(index):
    return sha256(str(index).encode()).hexdigest()


class LimitedWitness:
    def __init__(self, directory):
        self.directory = directory
        self.process = None
        self.max_rss_kib = 0

    def start(self):
        child = (
            "import os, resource, sys;"
            "c=min(os.sched_getaffinity(0)); os.sched_setaffinity(0,{c});"
            f"resource.setrlimit(resource.RLIMIT_AS,({MAX_VIRTUAL_BYTES},{MAX_VIRTUAL_BYTES}));"
            "os.execv(sys.executable,[sys.executable,'-Bu',*sys.argv[1:]])"
        )
        self.process = subprocess.Popen(
            [sys.executable, "-Bc", child, str(Path(__file__).with_name("witness_service.py")),
             str(self.directory / "witness.sock"), str(self.directory / "state.sqlite")],
            env={"PYTHONPATH": sys.path[0]}, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
        )
        self.client = WitnessClient(self.directory / "witness.sock")
        deadline = monotonic() + 5
        while monotonic() < deadline:
            if self.process.poll() is not None:
                raise RuntimeError(self.process.stderr.read().decode())
            try:
                with socket.socket(socket.AF_UNIX) as connection:
                    connection.connect(str(self.client.path))
                break
            except (FileNotFoundError, ConnectionRefusedError):
                sleep(0.025)
        else:
            raise RuntimeError("limited witness did not start")

    def stop(self):
        if self.process is None:
            return
        if self.process.poll() is None:
            status = Path(f"/proc/{self.process.pid}/status").read_text()
            peak = next(line for line in status.splitlines() if line.startswith("VmHWM:"))
            self.max_rss_kib = max(self.max_rss_kib, int(peak.split()[1]))
            self.process.kill()
        self.process.wait(timeout=5)
        self.process.stderr.close()
        self.process = None


def denied(action):
    try:
        action()
    except Denied:
        return
    raise AssertionError("witness accepted a reset, outage, or replay")


def main():
    with TemporaryDirectory() as temp:
        directory = Path(temp).resolve()
        witness = LimitedWitness(directory)
        try:
            witness.start()
            binding = digest(-1)
            current = [digest(0)]
            identity = witness.client.create(binding, current[0])
            for index in range(1, TRANSITIONS + 1):
                with witness.client.mutation(identity, binding, lambda: current[0]):
                    current[0] = digest(index)
            observed = witness.client.check(identity, binding)
            assert observed["sequence"] == TRANSITIONS

            def contender(index):
                try:
                    return _send(witness.client.path, action="advance", binding=binding,
                                 identity=list(identity), before=observed["digest"],
                                 sequence=observed["sequence"], digest=digest(TRANSITIONS + 1 + index))
                except Denied:
                    return None

            with ThreadPoolExecutor(max_workers=8) as pool:
                results = [result for result in pool.map(contender, range(8)) if result]
            assert len(results) == 1 and results[0]["sequence"] == TRANSITIONS + 1
            winner = results[0]
            witness.stop()
            denied(lambda: witness.client.check(identity, binding))
            witness.start()
            assert witness.client.check(identity, binding) == winner
            denied(lambda: witness.client.create(binding, digest(0)))
            denied(lambda: contender_or_raise(witness.client, binding, identity, observed))
            witness.stop()
            size = (directory / "state.sqlite").stat().st_size
            print(f"WITNESS_CAP cpu_cores=1 address_space_bytes={MAX_VIRTUAL_BYTES} "
                  f"peak_rss_kib={witness.max_rss_kib} state_bytes={size} sequence={winner['sequence']}")
            print("GREEN LIGHTWEIGHT_WITNESS_CAS_OUTAGE_RESTART_AND_RESET_DENIAL")
        finally:
            witness.stop()


def contender_or_raise(client, binding, identity, stale):
    _send(client.path, action="advance", binding=binding, identity=list(identity),
          before=stale["digest"], sequence=stale["sequence"], digest=digest(0))


if __name__ == "__main__":
    main()
