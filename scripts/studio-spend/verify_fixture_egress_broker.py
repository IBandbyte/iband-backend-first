"""Non-paid socket, credential, reservation, and unknown-outcome witnesses."""
from contextlib import closing
import hashlib
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import secrets
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Thread
import time
import unittest

from fixture_egress_broker import FixtureEgressBroker, ReviewedFixtureRequest
from provider_gate import Denied, OutcomeUncertain, initialize
from structured_envelope_review import RESERVE_MICRODOLLARS


class Provider(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_error(405)

    def do_POST(self):
        if self.headers.get("Authorization") != "Bearer " + self.server.credential:
            self.send_error(403)
            return
        if self.path != "/v1/responses":
            self.send_error(404)
            return
        raw = self.rfile.read(int(self.headers["Content-Length"]))
        operation = self.headers["Idempotency-Key"]
        with closing(sqlite3.connect(self.server.ledger)) as db:
            proof = db.execute("""SELECT state, fixture_sha256, reserved FROM dispatch
                JOIN envelope_review USING(operation) WHERE operation = ?""", (operation,)).fetchone()
        digest = hashlib.sha256(raw).hexdigest()
        if proof != ("pending", digest, RESERVE_MICRODOLLARS):
            self.send_error(403)
            return
        self.server.accepted.append(operation)
        if self.server.behavior == "redirect":
            self.send_response(307)
            self.send_header("Location", "/different")
            self.end_headers()
            return
        if self.server.behavior == "lost":
            self.close_connection = True
            return
        if self.server.behavior == "timeout":
            time.sleep(.3)
            return
        receipt = dict(operation=operation, sha256=digest, input_tokens=10,
                       output_tokens=8, reasoning_tokens=3, charge_microdollars=12)
        if self.server.behavior == "unknown":
            receipt.pop("charge_microdollars")
        wire = json.dumps(receipt).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(wire)))
        self.end_headers()
        self.wfile.write(wire)

    def log_message(self, *args):
        pass


class BrokerVerification(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "gate.sqlite"
        initialize(self.path, ceiling=RESERVE_MICRODOLLARS)
        fixture = ThreadingHTTPServer(("127.0.0.1", 0), Provider)
        self.fixture = fixture
        fixture.credential = "nonpaid-fixture-" + secrets.token_hex(32)
        fixture.ledger = self.path
        fixture.behavior = "ok"
        fixture.accepted = []
        thread = Thread(target=fixture.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(fixture.server_close)
        self.addCleanup(fixture.shutdown)
        fmt = dict(type="json_schema", strict=True, name="movie_mentor_synthesis", schema={"type": "object"})
        self.wire = json.dumps(dict(model="gpt-isolated", instructions="fixture",
                                    input="fixture", text={"format": fmt}, max_output_tokens=1024))
        digest = hashlib.sha256(self.wire.encode()).hexdigest()
        self.grants = {key: ReviewedFixtureRequest(turn, digest) for key, turn in
                       (("first", "turn-1"), ("rename", "turn-1"), ("second", "turn-2"))}

    def broker(self):
        return FixtureEgressBroker(self.path, self.fixture.server_port, self.fixture.credential,
                                   self.grants, timeout=.15)

    def request(self, operation="first"):
        return {"operation": operation, "wire": self.wire}

    def test_worker_cannot_connect_and_only_broker_holds_credential(self):
        worker = Path(__file__).with_name("fixture_egress_worker.py")
        result = subprocess.run([sys.executable, "-B", worker],
                                input=json.dumps(self.request()), capture_output=True,
                                encoding="utf8", env={}, close_fds=True, timeout=5, check=True)
        self.assertNotIn(self.fixture.credential, result.stdout)
        with closing(http.client.HTTPConnection("127.0.0.1", self.fixture.server_port)) as raw:
            raw.request("POST", "/v1/responses", self.wire)
            self.assertEqual(raw.getresponse().status, 403)
        with closing(http.client.HTTPConnection("127.0.0.1", self.fixture.server_port)) as raw:
            raw.request("GET", "/v1/responses/fixture", headers={
                "Authorization": "Bearer " + self.fixture.credential,
            })
            self.assertEqual(raw.getresponse().status, 405)
        self.assertEqual(self.fixture.accepted, [])
        self.assertEqual(self.broker().submit(json.loads(result.stdout)), {"accepted": True, "operation": "first"})
        print("GREEN STUDIO_FIXTURE_EGRESS_SOCKET_DENIAL_AND_BROKER_ONLY_CREDENTIAL")

    def test_sealed_bytes_route_and_persistent_budget(self):
        for changed in (dict(self.request(), url="http://127.0.0.1/elsewhere"),
                        dict(self.request(), method="GET"),
                        dict(self.request(), wire=self.wire + " "), self.request("unreviewed")):
            with self.assertRaises(Denied):
                self.broker().submit(changed)
        self.assertEqual(self.fixture.accepted, [])
        self.broker().submit(self.request())
        for key, reason in (("first", "already dispatched"), ("rename", "class already dispatched"),
                            ("second", "monetary ceiling")):
            with self.assertRaisesRegex(Denied, reason):
                self.broker().submit(self.request(key))
        self.assertEqual(self.fixture.accepted, ["first"])
        print("GREEN STUDIO_FIXTURE_EGRESS_EXACT_HASH_RESERVES_BEFORE_ONE_POST")

    def test_unknown_billing_survives_reopen(self):
        self.fixture.behavior = "unknown"
        self.assert_holds_after_one_dispatch()
        print("GREEN STUDIO_FIXTURE_EGRESS_UNKNOWN_BILLING_PERSISTS_AFTER_REOPEN")

    def test_redirect_cannot_create_second_dispatch(self):
        self.fixture.behavior = "redirect"
        self.assert_holds_after_one_dispatch()

    def test_lost_response_cannot_create_second_dispatch(self):
        self.fixture.behavior = "lost"
        self.assert_holds_after_one_dispatch()

    def test_timeout_cannot_create_second_dispatch(self):
        self.fixture.behavior = "timeout"
        self.assert_holds_after_one_dispatch()

    def assert_holds_after_one_dispatch(self):
        with self.assertRaises(OutcomeUncertain):
            self.broker().submit(self.request())
        for key in ("first", "second"):
            with self.assertRaisesRegex(Denied, "outcome uncertain"):
                self.broker().submit(self.request(key))
        self.assertEqual(self.fixture.accepted, ["first"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
