from contextlib import closing
from dataclasses import replace
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import secrets
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Thread
import unittest

from complete_journey_admission import FixtureJourneyLedger
from complete_journey_fixture_broker import FixtureJourneyBroker
from provider_gate import Denied, OutcomeUncertain
from verify_complete_journey_admission import SCHEMA, attempt


class Provider(BaseHTTPRequestHandler):
    def do_POST(self):
        if self.headers.get("Authorization") != "Bearer " + self.server.credential:
            self.send_error(403)
            return
        body = self.rfile.read(int(self.headers["Content-Length"]))
        operation = self.headers["Idempotency-Key"]
        with closing(sqlite3.connect(self.server.ledger)) as db:
            proof = db.execute("SELECT digest,reserve,stage,phase FROM attempts WHERE operation=?",
                               (operation,)).fetchone()
        path = "/v1/responses/input_tokens" if proof and proof[2] == "count" else "/v1/responses"
        digest = sha256(body).hexdigest()
        if not proof or proof[0] != digest or proof[3] != "pending" or self.path != path:
            self.send_error(403)
            return
        self.server.calls.append((operation, path))
        if self.server.drop:
            self.close_connection = True
            return
        receipt = {"operation": operation, "sha256": digest, "input": 60_000,
                   "output": 0 if proof[2] == "count" else 1024, "reasoning": 0, "charge": proof[1]}
        wire = json.dumps(receipt).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(wire)))
        self.end_headers()
        self.wfile.write(wire)

    def log_message(self, *args):
        pass


class BrokerJourney(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "journey.sqlite"
        fixture = ThreadingHTTPServer(("127.0.0.1", 0), Provider)
        self.fixture = fixture
        fixture.credential = "nonpaid-fixture-" + secrets.token_hex(32)
        fixture.ledger = self.path
        fixture.drop = False
        fixture.calls = []
        thread = Thread(target=fixture.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(fixture.server_close)
        self.addCleanup(fixture.shutdown)
        self.plan = []
        for stage in SCHEMA:
            item = attempt(stage)
            self.plan.extend([replace(item, operation="count-" + stage, stage="count", count_fee=1000), item])
        self.assertEqual(FixtureJourneyLedger(self.path).provision(self.plan), 99072)

    def broker(self):
        return FixtureJourneyBroker(self.path, self.fixture.server_port, self.fixture.credential)

    def test_networkless_worker_complete_journey_through_one_broker(self):
        worker = Path(__file__).with_name("fixture_egress_worker.py")
        for item in self.plan:
            result = subprocess.run([sys.executable, "-B", worker],
                input=json.dumps({"operation": item.operation, "wire": item.wire.decode()}),
                capture_output=True, text=True, env={}, close_fds=True, check=True, timeout=5)
            self.assertEqual(self.broker().submit(json.loads(result.stdout))["operation"], item.operation)
        self.assertEqual(len(self.fixture.calls), 12)
        self.assertEqual(sum(path.endswith("/input_tokens") for _,path in self.fixture.calls), 6)
        with closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(db.execute("SELECT count(*),sum(charge) FROM attempts WHERE phase='complete'").fetchone(),
                             (12, 99072))
        print("GREEN STUDIO_WHOLE_JOURNEY_ISOLATED_BROKER_COUNT_AND_GENERATION_RECONCILED")

    def test_staged_envelopes_bind_late_content_without_releasing_budget(self):
        # A separate fixture plan reserves all slots before seeing any upstream output.
        self.path = self.path.with_name("adaptive.sqlite")
        self.fixture.ledger = self.path
        self.assertEqual(FixtureJourneyLedger(self.path).provision(self.plan, deferred=True), 99072)
        previous_result = None
        for counter, template in zip(self.plan[::2], self.plan[1::2]):
            ledger = FixtureJourneyLedger(self.path)
            body = json.loads(template.wire)
            body["input"] += " with saved context and receipt " + str(previous_result)
            wire = json.dumps(body).encode()
            actual = replace(template, wire=wire, bound=replace(template.bound, wire_sha256=sha256(wire).hexdigest()))
            with self.assertRaises(Denied):
                self.broker().submit({"operation": counter.operation, "wire": template.wire.decode()})
            with self.assertRaises(Denied):
                ledger.seal_fixture(replace(actual, bound=replace(actual.bound, max_input=60_001)))
            ledger.seal_fixture(actual)
            with self.assertRaises(Denied):
                ledger.seal_fixture(template)
            self.broker().submit({"operation": counter.operation, "wire": wire.decode()})
            with self.assertRaises(Denied):
                self.broker().submit({"operation": actual.operation, "wire": template.wire.decode()})
            previous_result = self.broker().submit({"operation": actual.operation, "wire": wire.decode()})["operation"]
        self.assertEqual(len(self.fixture.calls), 12)
        with closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(db.execute("SELECT count(*),sum(reserve),sum(charge) FROM attempts WHERE phase='complete'").fetchone(),
                             (12, 99072, 99072))
        print("GREEN STUDIO_WHOLE_JOURNEY_STAGED_ENVELOPES_BIND_LATE_CONTENT_WITHIN_RESERVED_BUDGET")

    def test_lost_count_response_holds_entire_reserved_journey(self):
        first, later = self.plan[:2]
        self.fixture.drop = True
        with self.assertRaises(OutcomeUncertain):
            self.broker().submit({"operation": first.operation, "wire": first.wire.decode()})
        for item in (first, later):
            with self.assertRaises(Denied):
                self.broker().submit({"operation": item.operation, "wire": item.wire.decode()})
        self.assertEqual(self.fixture.calls, [(first.operation, "/v1/responses/input_tokens")])
        print("GREEN STUDIO_WHOLE_JOURNEY_BROKER_LOST_COUNT_ACK_HOLDS_GENERATION")


if __name__ == "__main__":
    unittest.main(verbosity=2)
