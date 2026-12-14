from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from dataclasses import replace
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import secrets
import sqlite3
import ssl
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Event, Thread
import unittest

from complete_journey_admission import FixtureAttempt, FixtureJourneyLedger, STAGES, micros
from model_financial_authority import (
    INPUT_RATE, MODEL, OUTPUT_RATE, STANDARD_TIER,
    ModelFinancialLedger, ModelSyntheticBroker, SyntheticBound,
)
from provider_gate import Denied, OutcomeUncertain
from structured_envelope_review import SCHEMAS


def journey(turns=1):
    steps = [("connectivity", "boot")]
    steps.extend((stage, f"turn-{turn}") for turn in range(turns) for stage in STAGES)
    result = []
    for index, (stage, turn) in enumerate(steps):
        name = next(name for name, value in SCHEMAS.items()
                    if value == ("semantic" if stage == "connectivity" else stage))
        wire = json.dumps({
            "model": MODEL, "instructions": "synthetic system", "input": "synthetic context",
            "text": {"format": {"type": "json_schema", "name": name, "strict": True,
                                "schema": {"type": "object", "additionalProperties": False,
                                           "properties": {}, "required": []}}},
            "max_output_tokens": 1000, "truncation": "disabled",
            "store": False, "service_tier": STANDARD_TIER,
        }).encode()
        # With overhead included, five POSTs reserve 166,668 each and
        # the last reserves 166,660. No real input token proof is inferred.
        tokens = (216203 if index == 5 else 216214) if turns == 1 else 40
        result.append(FixtureAttempt(f"fixture-{index}", turn, stage, wire,
                                     SyntheticBound(sha256(wire).hexdigest(), tokens, 10, True, True)))
    return result


def rewrite(attempt, **changes):
    wire = json.dumps({**json.loads(attempt.wire), **changes}).encode()
    return replace(attempt, wire=wire, bound=replace(attempt.bound, wire_sha256=sha256(wire).hexdigest()))


class Mock(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        s = self.server
        auth = self.headers.get("Authorization", "")
        digest = sha256(auth.encode()).hexdigest()
        if self.path != "/v1/responses" or not secrets.compare_digest(digest, s.credential_digest):
            return self.send_error(403)
        operation = self.headers["Idempotency-Key"]
        wire = self.rfile.read(int(self.headers["Content-Length"]))
        digest = sha256(wire).hexdigest()
        with closing(sqlite3.connect(s.ledger)) as db:
            claim = db.execute("SELECT digest,phase FROM attempts WHERE operation=?", (operation,)).fetchone()
            total = db.execute("SELECT SUM(reserve) FROM attempts").fetchone()[0]
        if claim != (digest, "pending") or total != 1_000_000:
            return self.send_error(409)
        s.calls.append(operation)
        if s.pause:
            s.seen.set()
            s.release.wait(3)
        if s.drop:
            self.close_connection = True
            return
        receipt = {"operation": operation, "sha256": digest, "input": 1000, "output": 1000,
                   "reasoning": 1001 if s.bad_reasoning else 999, "charge": micros(1000,1000,INPUT_RATE,OUTPUT_RATE),
                   "model": s.receipt_model, "service_tier": STANDARD_TIER}
        data = json.dumps(receipt).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


class FinancialAuthorityTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.db = self.root / "budget.sqlite"
        self.plan = journey()
        self.ledger = ModelFinancialLedger(self.db)

    def mock(self):
        key, cert = self.root / "fixture-key.pem", self.root / "fixture-ca.pem"
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-noenc", "-days", "1",
                        "-subj", "/CN=studio-provider.test", "-addext", "subjectAltName=DNS:studio-provider.test",
                        "-keyout", key, "-out", cert], capture_output=True, check=True)
        s = ThreadingHTTPServer(("127.0.0.1", 0), Mock)
        credential = "nonpaid-fixture-" + secrets.token_hex(32)
        s.credential_digest = sha256(("Bearer " + credential).encode()).hexdigest()
        s.ledger, s.calls = self.db, []
        s.pause = s.drop = s.bad_reasoning = False
        s.receipt_model = MODEL
        s.seen, s.release = Event(), Event()
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(cert, key)
        s.socket = context.wrap_socket(s.socket, server_side=True)
        Thread(target=s.serve_forever, daemon=True).start()
        self.addCleanup(s.server_close)
        self.addCleanup(s.shutdown)
        self.addCleanup(s.release.set)
        return s, cert, credential

    def request(self, i=0):
        a = self.plan[i]
        return {"operation": a.operation, "wire": a.wire.decode()}

    def test_exact_budget_and_overhead(self):
        last = self.plan[-1]
        self.plan[-1] = replace(last, bound=replace(last.bound, overhead_tokens=11))
        with self.assertRaisesRegex(Denied, "monetary"):
            self.ledger.provision(self.plan)
        self.assertFalse(self.db.exists())
        self.plan[-1] = last
        self.assertEqual(self.ledger.provision(self.plan), 1_000_000)
        self.assertEqual(self.db.stat().st_mode & 0o777, 0o600)
        with self.assertRaisesRegex(Denied, "already provisioned"):
            self.ledger.provision(self.plan)
        print("GREEN PINNED_MODEL_EXACT_BUDGET_AND_BILLABLE_OVERHEAD")

    def test_unreviewed_model_tier_fields_metering_and_live_mode_denied(self):
        for changes in ({"model":"gpt-5.4-mini"}, {"service_tier":"priority"}, {"tools":[]}, {"metadata":{}}):
            with self.assertRaises(Denied):
                self.ledger.provision([rewrite(self.plan[0], **changes), *self.plan[1:]])
        with self.assertRaises(Denied):
            self.ledger.provision([replace(self.plan[0], count_fee=0), *self.plan[1:]])
        with self.assertRaises(Denied):
            self.ledger.provision(self.plan, live=True)
        self.assertFalse(self.db.exists())

    def test_exact_wire_and_cross_authority_denial(self):
        self.ledger.provision(self.plan)
        with self.assertRaises(Denied):
            self.ledger.begin(self.plan[0].operation, self.plan[0].wire + b" ")
        with self.assertRaisesRegex(Denied, "different authority"):
            FixtureJourneyLedger(self.db).begin(self.plan[0].operation, self.plan[0].wire)
        self.assertGreater(self.ledger.begin(self.plan[0].operation,self.plan[0].wire),0)

    def test_turn_and_post_caps_simultaneous(self):
        for turns in (3,4):
            with self.assertRaises(Denied):
                self.ledger.provision(journey(turns))
        self.assertFalse(self.db.exists())
        self.assertLess(self.ledger.provision(journey(2)),1_000_000)

    def test_full_tls_journey_and_broker_only_credentials(self):
        self.ledger.provision(self.plan)
        s, ca, credential = self.mock()
        worker = Path(__file__).with_name("fixture_egress_worker.py")
        with self.assertRaises(ValueError):
            ModelSyntheticBroker(self.db,"127.0.0.1",s.server_port,"not-a-fixture-key",fixture_ca=ca)
        b = ModelSyntheticBroker(self.db,"127.0.0.1",s.server_port,credential,fixture_ca=ca)
        with self.assertRaises(Denied):
            b.submit({**self.request(), "authorization": "caller-supplied"})
        self.assertEqual(s.calls, [])
        for i in range(len(self.plan)):
            result = subprocess.run([sys.executable,"-B",worker], input=json.dumps(self.request(i)),
                                    env={}, close_fds=True, text=True, capture_output=True, check=True, timeout=5)
            self.assertNotIn(credential, result.stdout)
            command = json.loads(result.stdout)
            self.assertEqual(b.submit(command),{"accepted":True,"operation":self.plan[i].operation})
        self.assertEqual(s.calls,[a.operation for a in self.plan])
        with self.assertRaises(Denied):
            b.submit(self.request())
        with closing(sqlite3.connect(self.db)) as db:
            self.assertEqual(db.execute("SELECT SUM(charge), SUM(reserve), MIN(reasoning_seen) FROM attempts").fetchone(),
                             (31_500, 1_000_000, 999))
        print("GREEN PINNED_MODEL_PHYSICAL_TLS_AND_REASONING_WITHIN_OUTPUT")

    def test_concurrent_duplicate_and_uncertain_after_reopen(self):
        self.ledger.provision(self.plan)
        s, ca, credential = self.mock()
        s.pause = s.drop = True
        def broker():
            return ModelSyntheticBroker(self.db,"127.0.0.1",s.server_port,credential,fixture_ca=ca)
        with ThreadPoolExecutor() as pool:
            first = pool.submit(broker().submit,self.request())
            try:
                self.assertTrue(s.seen.wait(2))
                with self.assertRaises(Denied):
                    broker().submit(self.request())
            finally:
                s.release.set()
            with self.assertRaises(OutcomeUncertain):
                first.result(timeout=3)
        with self.assertRaises(Denied):
            broker().submit(self.request(1))
        self.assertEqual(s.calls,[self.plan[0].operation])
        print("GREEN PINNED_MODEL_SINGLE_POST_AND_DURABLE_UNCERTAIN_HOLD")

    def test_process_exit_after_reservation_preserves_pending(self):
        self.ledger.provision(self.plan)
        script = ("import os, sys\nfrom model_financial_authority import ModelFinancialLedger\n"
                  "ModelFinancialLedger(sys.argv[1]).begin(sys.argv[2], sys.stdin.buffer.read())\nos._exit(73)")
        child = subprocess.run([sys.executable,"-B","-c",script,str(self.db),self.plan[0].operation],
                               input=self.plan[0].wire,capture_output=True,timeout=5)
        self.assertEqual(child.returncode,73,child.stderr)
        for attempt in self.plan[:2]:
            with self.assertRaises(Denied):
                ModelFinancialLedger(self.db).begin(attempt.operation,attempt.wire)
        with closing(sqlite3.connect(self.db)) as db:
            self.assertEqual(db.execute("SELECT phase,(SELECT SUM(reserve) FROM attempts) FROM attempts ORDER BY position LIMIT 1").fetchone(),
                             ("pending",1_000_000))
        print("GREEN PINNED_MODEL_HARD_PROCESS_EXIT_PRESERVES_RESERVATION")

    def test_malformed_usage_and_wrong_receipt_model_hold(self):
        for index in range(2):
            self.db = self.root / f"ambiguous-{index}.sqlite"
            ModelFinancialLedger(self.db).provision(self.plan)
            # Separate TLS fixture files are reused only after construction.
            s, ca, credential = self.mock()
            if index == 0:
                s.bad_reasoning = True
            else:
                s.receipt_model = "gpt-5.4-mini"
            b = ModelSyntheticBroker(self.db,"127.0.0.1",s.server_port,credential,fixture_ca=ca)
            with self.assertRaises(OutcomeUncertain):
                b.submit(self.request())
            with self.assertRaises(Denied):
                b.submit(self.request(1))
            self.assertEqual(s.calls,[self.plan[0].operation])


if __name__ == "__main__":
    unittest.main(verbosity=2)
