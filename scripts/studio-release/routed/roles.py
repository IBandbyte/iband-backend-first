"""Container rehearsal harness. No public network destination or real credential."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from dataclasses import replace
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import errno
import json
import os
from pathlib import Path
import secrets
import socket
from socketserver import StreamRequestHandler, ThreadingUnixStreamServer
import sqlite3
import ssl
import sys
import time

from complete_journey_admission import FixtureJourneyLedger
from fixture_egress_worker import deny_network_syscalls
from routed_fixture_journey_broker import RoutedFixtureJourneyBroker, ROUTED_MOCK_IP
from provider_gate import Denied, OutcomeUncertain
from verify_complete_journey_admission import SCHEMA, attempt

PORT = 18089
IPC = Path("/ipc/broker.sock")
SECRET = Path("/fixture-secret/key")
PRIVATE = Path("/ledger")
SERVER_TLS = Path("/tls")
CA = Path("/trust/mock-cert.pem")
EXPECTED = Path("/fixture-digest/key.sha256")
SCENARIOS = ("race", "kill", "unknown", "redirect")


def plan(scenario):
    result = []
    for stage in SCHEMA:
        item = replace(attempt(stage), operation=f"{scenario}-{stage}")
        result.extend((replace(item, operation=f"{scenario}-count-{stage}", stage="count",
                               count_fee=1000), item))
    return result


def initialize():
    credential = "nonpaid-fixture-" + secrets.token_hex(32)
    SECRET.write_text(credential)
    SECRET.chmod(0o400)
    os.chown(SECRET, 10001, 10001)
    EXPECTED.write_text(sha256(credential.encode()).hexdigest())
    EXPECTED.chmod(0o444)
    PRIVATE.chmod(0o700)
    os.chown(PRIVATE, 10001, 10001)
    IPC.parent.chmod(0o755)
    os.chown(IPC.parent, 10001, 10001)


class Fixture(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        print("UNEXPECTED_GET", flush=True)
        self.send_error(405)

    def do_POST(self):
        authorization = self.headers.get("Authorization", "")
        credential = authorization.removeprefix("Bearer ") if authorization.startswith("Bearer ") else ""
        if not secrets.compare_digest(sha256(credential.encode()).hexdigest(), self.server.credential_digest):
            print("UNAUTHORIZED_CLIENT", flush=True)
            self.send_error(403)
            return
        operation = self.headers["Idempotency-Key"]
        if self.path not in ("/v1/responses", "/v1/responses/input_tokens"):
            print("UNEXPECTED_POST", flush=True)
            self.send_error(404)
            return
        wire = self.rfile.read(int(self.headers["Content-Length"]))
        print(f"POST {operation} {self.path}", flush=True)
        if operation == "kill-count-connectivity":
            time.sleep(30)
            return
        if operation == "redirect-count-connectivity":
            self.send_response(307)
            self.send_header("Location", f"https://172.30.249.3:{PORT}/redirect-target")
            self.end_headers()
            return
        if operation == "race-count-connectivity":
            time.sleep(0.25)
        count = self.path.endswith("/input_tokens")
        charge = 1000 if count else 15512
        receipt = {"operation": operation, "sha256": sha256(wire).hexdigest(), "input": 60000,
                   "output": 0 if count else 1024, "reasoning": 0, "charge": charge}
        if operation == "unknown-count-connectivity":
            del receipt["charge"]
        body = json.dumps(receipt).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def provider():
    assert not SECRET.exists() and not PRIVATE.exists()
    service = ThreadingHTTPServer((ROUTED_MOCK_IP, PORT), Fixture)
    service.credential_digest = EXPECTED.read_text()
    tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    tls.load_cert_chain(SERVER_TLS / "mock-cert.pem", SERVER_TLS / "mock-key.pem")
    service.socket = tls.wrap_socket(service.socket, server_side=True)
    print("MOCK_READY netns=" + os.readlink("/proc/self/ns/net"), flush=True)
    service.serve_forever()


class Request(StreamRequestHandler):
    def handle(self):
        try:
            data = json.loads(self.rfile.readline(300_000))
            operation = data.get("operation")
            scenario = operation.partition("-")[0] if isinstance(operation, str) else ""
            if scenario not in self.server.brokers:
                raise Denied("unreviewed scenario")
            self.server.brokers[scenario].submit(data)
            result = "accepted"
        except OutcomeUncertain:
            result = "uncertain"
        except (Denied, ValueError, AttributeError):
            result = "denied"
        self.wfile.write(json.dumps(result).encode() + b"\n")


def broker(mode):
    if mode == "new":
        for scenario in SCENARIOS:
            assert FixtureJourneyLedger(PRIVATE / scenario).provision(plan(scenario)) == 99_072
    IPC.unlink(missing_ok=True)
    assert not (SERVER_TLS / "mock-key.pem").exists() and not EXPECTED.exists()
    service = ThreadingUnixStreamServer(str(IPC), Request)
    service.brokers = {scenario: RoutedFixtureJourneyBroker(
        PRIVATE / scenario, ROUTED_MOCK_IP, PORT, SECRET.read_text(), fixture_ca=CA, timeout=10)
                       for scenario in SCENARIOS}
    IPC.chmod(0o666)
    print("BROKER_READY netns=" + os.readlink("/proc/self/ns/net"), flush=True)
    service.serve_forever()


def submit(item, **fields):
    with closing(socket.socket(socket.AF_UNIX)) as client:
        client.settimeout(15)
        client.connect(str(IPC))
        client.sendall(json.dumps({"operation": item.operation, "wire": item.wire.decode(),
                                   **fields}).encode() + b"\n")
        with client.makefile("rb") as reply:
            row = reply.readline()
        return json.loads(row) if row else "interrupted"


def worker(scenario):
    assert os.getuid() == 10003
    if scenario == "isolation":
        # First witness actual route denial independently of seccomp.
        assert set(os.listdir("/sys/class/net")) <= {"lo"}
        assert not SECRET.exists() and not PRIVATE.exists() and not EXPECTED.exists() and not CA.exists()
        assert not Path("/var/run/docker.sock").exists()
        assert not any(key in os.environ for key in ("OPENAI_API_KEY", "FIXTURE_TOKEN"))
        for family, addr in ((socket.AF_INET, ("127.0.0.1", PORT)),
                             (socket.AF_INET, (ROUTED_MOCK_IP, PORT)),
                             (socket.AF_INET, ("192.0.2.1", PORT)),
                             (socket.AF_INET6, ("::1", PORT)),
                             (socket.AF_INET6, ("2001:db8::1", PORT))):
            try:
                with closing(socket.socket(family)) as sock:
                    sock.settimeout(1)
                    sock.connect(addr)
            except OSError:
                continue
            raise AssertionError("worker obtained prohibited socket connection")
        deny_network_syscalls(allow_unix_ipc=True)
        for family in (socket.AF_INET, socket.AF_INET6):
            try:
                with socket.socket(family):
                    raise AssertionError("worker obtained a prohibited IP socket")
            except PermissionError as error:
                assert error.errno == errno.EPERM
        # A malformed IPC request traverses only the Unix socket. It must
        # not reserve funds or reach the TLS mock.
        assert submit(plan("race")[0], method="GET") == "denied"
        print("WORKER_POLICY_DENIED_IP_SOCKETS_AND_DIRECT_ROUTES_WITH_UNIX_IPC netns="
              + os.readlink("/proc/self/ns/net"), flush=True)
        return
    deny_network_syscalls(allow_unix_ipc=True)
    if scenario == "restart":
        for item in plan("kill")[:2]:
            assert submit(item) == "denied"
        print("DURABLE_RESTART_HOLD")
        return
    all_attempts = plan(scenario)
    first, second = all_attempts[:2]
    if scenario == "race":
        for fields in ({"path": "/v1/responses/unauthorized"}, {"method": "GET"},
                       {"url": "http://192.0.2.1"}):
            assert submit(first, **fields) == "denied"
        with ThreadPoolExecutor(max_workers=2) as pool:
            assert sorted(pool.map(submit, (first, first))) == ["accepted", "denied"]
        for item in all_attempts[1:]:
            assert submit(item) == "accepted"
        assert submit(first) == "denied"
        print("ONE_CONCURRENT_ADMISSION_AND_COMPLETE_TURN")
    elif scenario == "kill":
        assert submit(first) == "interrupted"
        print("BROKER_TERMINATION_INTERRUPTED_WORKER")
    else:
        assert submit(first) == "uncertain"
        assert submit(first) == "denied" and submit(second) == "denied"
        print(f"HELD_{scenario.upper()}")


def verify_ledger():
    for scenario in SCENARIOS:
        with closing(sqlite3.connect(f"file:{PRIVATE / scenario}?mode=ro", uri=True)) as db:
            rows = db.execute("SELECT phase,reserve,charge FROM attempts ORDER BY position").fetchall()
        assert len(rows) == 12 and sum(row[1] for row in rows) == 99_072
        if scenario == "race":
            assert all(phase == "complete" and charge == reserved for phase, reserved, charge in rows)
        else:
            assert rows[0][0] == ("pending" if scenario == "kill" else "uncertain")
            assert all(phase == "ready" and charge is None for phase, _, charge in rows[1:])
        print(f"LEDGER {scenario} {rows[0][0]} reserved_micro_usd=99072 attempts=12")


if __name__ == "__main__":
    role, *args = sys.argv[1:]
    {"initialize": initialize, "provider": provider, "broker": broker,
     "worker": worker, "verify-ledger": verify_ledger}[role](*args)
