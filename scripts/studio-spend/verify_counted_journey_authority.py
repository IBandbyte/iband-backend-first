from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from dataclasses import asdict, replace
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import secrets
import shutil
import sqlite3
import ssl
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Event, Thread
from unittest import TestCase, main

from complete_journey_admission import micros
from counted_journey_authority import CountedJourneyLedger, CountedSyntheticBroker, StagePlan
from isolated_responses_authority import AnchoredModelLedger
from model_financial_authority import INPUT_RATE, MODEL, OUTPUT_RATE, STANDARD_TIER
from provider_gate import Denied, OutcomeUncertain
from verify_model_financial_authority import journey


CREATIVE_CONTEXT = "Intact film notes • history • treatment"
MESSAGES = [{"role": "user", "content": CREATIVE_CONTEXT},
            {"role": "assistant", "content": "Earlier cut preserved"}]


def _sha(data):
    return sha256(data.encode("ascii")).hexdigest()


class MockCountAndGenerate(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        server = self.server
        operation = self.headers["Idempotency-Key"]
        binding, stage, kind = operation.split(".")
        wire = self.rfile.read(int(self.headers["Content-Length"])).decode("ascii")
        if sha256(self.headers["Authorization"].encode()).hexdigest() != server.credential:
            return self.send_error(403)
        with closing(sqlite3.connect(server.ledger)) as db:
            row = db.execute("""SELECT phase,count_wire,generation_wire FROM stages WHERE stage=?""",
                             (stage,)).fetchone()
            reserve, ceiling = db.execute("SELECT reserve,ceiling FROM journey").fetchone()
            planned = db.execute("SELECT SUM(count_reserve+generation_reserve) FROM stages").fetchone()[0]
        with closing(sqlite3.connect(server.witness)) as db:
            witness_binding, sequence = db.execute("SELECT binding,sequence FROM replay_witness").fetchone()
        is_count = kind == "count"
        target = "/v1/responses/input_tokens" if is_count else "/v1/responses"
        if (self.path != target or (row[0], row[1 if is_count else 2]) != (kind + "_pending", wire)
                or reserve != planned or not 0 < reserve <= ceiling <= 1_000_000
                or witness_binding != binding or sequence <= server.sequences.get(binding, 0)):
            return self.send_error(409)
        server.sequences[binding] = sequence
        server.calls.append((stage, kind, json.loads(wire)))
        if server.pause:
            server.seen.set()
            server.release.wait(3)
        if server.drop:
            self.close_connection = True
            return
        receipt = {"operation": operation, "sha256": _sha(wire), "model": MODEL}
        if is_count:
            receipt.update(response={"object": "response.input_tokens", "input_tokens": 109},
                           generation_sha256=_sha(row[2]), charge=17)
        else:
            receipt.update(service_tier=STANDARD_TIER, input=109, output=129, reasoning=94,
                           charge=micros(109, 129, INPUT_RATE, OUTPUT_RATE),
                           result={"contribution": "Complete " + stage + " output"})
        receipt.update(server.receipt_override)
        payload = json.dumps(receipt).encode()
        try:
            self.send_response(200)
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
        except OSError:
            pass


class CountedJourneyTest(TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.db = self.root / "journey.sqlite"
        journal = self.root / "witness"
        journal.mkdir(mode=0o700)
        self.witness = journal / "witness.sqlite"
        self.plan = [
            StagePlan(
                a.stage,
                json.dumps({**json.loads(a.wire), "input": MESSAGES}).encode(),
                max_input=8000, max_count_fee=29,
            )
            for a in journey()
        ]

    def create(self):
        self.reserve, self.anchor = CountedJourneyLedger.create(self.db, self.witness, self.plan)
        return self.reopen()

    def reopen(self):
        return CountedJourneyLedger(self.db, self.witness, self.anchor)

    def mock(self):
        key, cert = self.root / "fixture-key.pem", self.root / "fixture-ca.pem"
        if not cert.exists():
            name = "studio-provider.test"
            subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-noenc", "-days", "1",
                            "-subj", f"/CN={name}", "-addext", f"subjectAltName=DNS:{name}",
                            "-keyout", key, "-out", cert], capture_output=True, check=True)
        http = ThreadingHTTPServer(("127.0.0.1", 0), MockCountAndGenerate)
        secret = self.root / "secret"
        credential = "nonpaid-fixture-" + secrets.token_hex(32)
        secret.write_text(credential)
        secret.chmod(0o400)
        http.ledger, http.witness = self.db, self.witness
        http.credential = sha256(("Bearer " + credential).encode()).hexdigest()
        http.calls, http.receipt_override, http.sequences = [], {}, {}
        http.pause = http.drop = False
        http.seen, http.release = Event(), Event()
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(cert, key)
        http.socket = tls.wrap_socket(http.socket, server_side=True)
        Thread(target=http.serve_forever, daemon=True).start()
        self.addCleanup(http.server_close)
        self.addCleanup(http.shutdown)
        self.addCleanup(http.release.set)
        self.secret, self.cert = secret, cert
        return http

    def broker(self, server, *, secret=None, address="127.0.0.1", timeout=2):
        return CountedSyntheticBroker(self.reopen(), address, server.server_port, timeout=timeout,
                                     credential_file=secret or self.secret, fixture_ca=self.cert)

    def test_exact_budget_includes_all_six_count_fees(self):
        generation = sum(micros(p.max_input, 1000, INPUT_RATE, OUTPUT_RATE) for p in self.plan)
        last = self.plan[-1]
        remaining = 1_000_000 - generation - sum(p.max_count_fee for p in self.plan[:-1])
        self.plan[-1] = replace(last, max_count_fee=remaining + 1)
        with self.assertRaisesRegex(Denied, "including counting"):
            self.create()
        self.assertFalse(self.db.exists())
        self.plan[-1] = replace(last, max_count_fee=remaining)
        self.create()
        self.assertEqual(self.reserve, 1_000_000)
        print("GREEN COUNTED_JOURNEY_EXACT_BUDGET_INCLUDES_ALL_COUNT_FEES")

    def test_no_unknown_fee_unsupported_turns_or_mutable_envelope_fields(self):
        first = self.plan[0]
        bad_plans = [
            self.plan * 2,
            [replace(first, max_count_fee=None), *self.plan[1:]],
            [replace(first, max_count_fee=0), *self.plan[1:]],
            [replace(first, max_input=400_000), *self.plan[1:]],
        ]
        for changes in ({"model": "gpt-5.4-mini"}, {"service_tier": "flex"}, {"tools": []},
                        {"previous_response_id": "resp-1"}, {"max_output_tokens": 128_001}):
            wire = json.dumps({**json.loads(first.template), **changes}).encode()
            bad_plans.append([replace(first, template=wire), *self.plan[1:]])
        for plans in bad_plans:
            with self.subTest(first=plans[0]), self.assertRaises(Denied):
                CountedJourneyLedger.create(self.db, self.witness, plans)
            self.assertFalse(self.db.exists())

    def test_twelve_physical_posts_with_exact_equivalence_and_dependencies(self):
        source = """
import { MOVIE_JOURNEY_INTELLIGENCE_SCHEMA as semantic } from './ai/MovieMentorSemanticInterpreter.js';
import { createSpecialistContributionSchema } from './ai/MovieMentorSpecialistExecutor.js';
import { createSynthesisSchema } from './ai/MovieMentorSynthesisEngine.js';
const specialists = ['story','character','continuity'];
process.stdout.write(JSON.stringify({
  connectivity: semantic, semantic,
  ...Object.fromEntries(specialists.map(id => [id, createSpecialistContributionSchema(id)])),
  synthesis: createSynthesisSchema(specialists)
}));
"""
        node = shutil.which("node")
        self.assertIsNotNone(node, "Node is required to load the application schemas")
        schemas = json.loads(subprocess.check_output(
            [node, "--input-type=module", "-e", source], cwd=Path(__file__).resolve().parents[2],
            env={}, timeout=5,
        ))
        for i, plan in enumerate(self.plan):
            body = json.loads(plan.template)
            body["text"]["format"]["schema"] = schemas[plan.stage]
            self.plan[i] = replace(plan, template=json.dumps(body).encode())
        self.create()
        server = self.mock()
        link = self.root / "secret-link"
        link.symlink_to(self.secret)
        with self.assertRaises(Denied):
            self.broker(server, secret=link)
        with self.assertRaises(ValueError):
            self.broker(server, address="api.openai.com")
        worker = Path(__file__).with_name("fixture_egress_worker.py")
        for _ in range(12):
            broker = self.broker(server)
            request = broker.next_request()
            result = subprocess.run([sys.executable, "-B", worker], env={}, close_fds=True,
                                    input=json.dumps(request), text=True, capture_output=True,
                                    check=True, timeout=5)
            self.assertNotIn(self.secret.read_text(), result.stdout)
            broker.submit(json.loads(result.stdout))
        self.assertEqual(len(server.calls), 12)
        for i in range(0, 12, 2):
            (stage, count, counting), (other, gen, generation) = server.calls[i:i+2]
            self.assertEqual((stage, count, gen), (other, "count", "generation"))
            self.assertEqual(counting, {key: value for key, value in generation.items()
                                       if key not in ("store", "service_tier", "max_output_tokens")})
            self.assertEqual(generation["input"][:2], MESSAGES)
            template = json.loads(self.plan[i//2].template)
            self.assertEqual(generation["instructions"], template["instructions"])
            self.assertEqual(generation["text"], template["text"])
            if stage in ("story", "character", "continuity", "synthesis"):
                dependencies = ("semantic", "story", "character", "continuity") if stage == "synthesis" else ("semantic",)
                self.assertEqual(json.loads(generation["input"][2]["content"]), {
                    "stage_outputs": {name: {"contribution": "Complete " + name + " output"}
                                      for name in dependencies},
                })
        with closing(sqlite3.connect(self.db)) as db:
            stages = db.execute("""SELECT phase,counted_input,input_seen,output_seen,reasoning_seen,
                                   count_charge,generation_charge FROM stages""").fetchall()
            reserve = db.execute("SELECT reserve FROM journey").fetchone()[0]
        self.assertEqual(stages, [("complete", 109, 109, 129, 94, 17, 663)] * 6)
        self.assertEqual(reserve, self.reserve)
        with self.assertRaises(Denied):
            self.broker(server).next_request()
        print("GREEN EXACT_TWELVE_TLS_POSTS_DEPENDENCIES_AND_COMPLETE_REQUEST_EQUIVALENCE")

    def test_post_count_mutation_and_duplicate_settlement_denied(self):
        self.create()
        server = self.mock()
        gate = self.broker(server)
        count = gate.next_request()
        gate.submit(count)
        generation = gate.next_request()
        body = json.loads(generation["wire"])
        for changes in ({"model": "different"}, {"input": "missing history"}, {"instructions": "different"},
                        {"text": {"format": {"schema": {"type": "string"}}}}, {"max_output_tokens": 1001},
                        {"truncation": "auto"}, {"store": True}, {"service_tier": "flex"}):
            with self.subTest(changes=changes), self.assertRaisesRegex(Denied, "exact wire"):
                gate.submit({**generation, "wire": json.dumps({**body, **changes})})
        with self.assertRaises(Denied):
            gate.submit(count)
        with self.assertRaises(Denied):
            self.reopen().finish_fixture(count["operation"], None)
        self.assertEqual(len(server.calls), 1)
        gate.submit(generation)
        with self.assertRaises(Denied):
            gate.submit(generation)
        print("GREEN COUNT_TO_GENERATION_BYTE_MUTATION_AND_DUPLICATE_SETTLEMENT_DENIED")

    def test_malformed_out_of_range_or_mismatched_count_holds_generation(self):
        server = self.mock()
        invalid_counts = [{"response": {"object": "response.input_tokens", "input_tokens": value}}
                          for value in (True, -1, 8001, "109")]
        invalid_receipts = [{"response": {"object": "other", "input_tokens": 109}},
                            {"response": {"object": "response.input_tokens"}},
                            {"model": "other"}, {"generation_sha256": "mismatched"},
                            {"sha256": "mismatched"}, {"charge": 30}]
        for override in invalid_counts + invalid_receipts:
            with self.subTest(override=override):
                self.create()
                gate = self.broker(server)
                command = gate.next_request()
                server.receipt_override = override
                with self.assertRaises(OutcomeUncertain):
                    gate.submit(command)
                restarted = self.broker(server)
                with self.assertRaisesRegex(Denied, "outcome held"):
                    restarted.next_request()
                with self.assertRaises(Denied):
                    restarted.submit(command)
                self.db.unlink()
                self.witness.unlink()
        self.assertEqual(len(server.calls), len(invalid_counts) + len(invalid_receipts))
        self.assertTrue(all(row[1] == "count" for row in server.calls))
        print("GREEN MALFORMED_MISMATCHED_OR_OVERSIZED_COUNT_CONTAINS_OUTCOME")

    def test_generation_usage_disagreement_or_unaccounted_reasoning_holds(self):
        server = self.mock()
        for override in ({"input": 110}, {"reasoning": 130}, {"output": 1001}):
            self.create()
            gate = self.broker(server)
            server.receipt_override = {}
            gate.submit(gate.next_request())
            server.receipt_override = override
            with self.assertRaises(OutcomeUncertain):
                gate.submit(gate.next_request())
            with self.assertRaisesRegex(Denied, "outcome held"):
                self.broker(server).next_request()
            self.db.unlink()
            self.witness.unlink()
        self.assertEqual([row[1] for row in server.calls], ["count", "generation"] * 3)
        print("GREEN GENERATION_COUNT_RECONCILIATION_AND_REASONING_CAP")

    def test_concurrent_count_and_no_automatic_resubmission_on_timeout(self):
        self.create()
        server = self.mock()
        server.pause = True
        gate = self.broker(server, timeout=0.75)
        command = gate.next_request()
        with ThreadPoolExecutor(max_workers=8) as pool:
            admitted = pool.submit(gate.submit, command)
            self.assertTrue(server.seen.wait(timeout=2))
            losers = [pool.submit(self.broker(server).submit, command) for _ in range(7)]
            for loser in losers:
                with self.assertRaises(Denied):
                    loser.result(timeout=2)
            with self.assertRaises(OutcomeUncertain):
                admitted.result(timeout=3)
            server.release.set()
        with self.assertRaises(Denied):
            self.broker(server).submit(command)
        self.assertEqual(len(server.calls), 1)
        print("GREEN COUNT_CONCURRENT_ADMISSION_TIMEOUT_RESTART_NO_RETRY")

    def test_generation_lost_acknowledgement_keeps_reservation(self):
        self.create()
        server = self.mock()
        gate = self.broker(server)
        gate.submit(gate.next_request())
        server.drop = True
        command = gate.next_request()
        with self.assertRaises(OutcomeUncertain):
            gate.submit(command)
        restarted = self.broker(server)
        with self.assertRaises(Denied):
            restarted.submit(command)
        with closing(sqlite3.connect(self.db)) as db:
            self.assertEqual(db.execute("SELECT reserve FROM journey").fetchone()[0], self.reserve)
        self.assertEqual([row[1] for row in server.calls], ["count", "generation"])
        print("GREEN GENERATION_LOST_ACKNOWLEDGEMENT_HOLDS_FULL_RESERVATION")

    def _terminate_during_admission(self, *, between_commits):
        ledger = self.create()
        command = ledger.next_request()
        script = """
from contextlib import contextmanager
import json, os, sys
import counted_journey_authority as authority
args = json.load(sys.stdin)
ledger = authority.CountedJourneyLedger(args["db"], args["witness"], authority.CountedAnchor(**args["anchor"]))
if args["between"]:
    witness_mutation = authority.witness_mutation
    @contextmanager
    def exit_after_witness(*a):
        with witness_mutation(*a):
            yield
        os._exit(73)
    authority.witness_mutation = exit_after_witness
ledger.begin_dispatch(args["request"]["operation"], args["request"]["wire"].encode("ascii"))
os._exit(74)
"""
        child = subprocess.run([sys.executable, "-B", "-c", script], env={}, close_fds=True,
                               input=json.dumps({"db": str(self.db), "witness": str(self.witness),
                                                 "anchor": asdict(self.anchor), "request": command,
                                                 "between": between_commits}),
                               capture_output=True, text=True, timeout=5)
        self.assertEqual(child.returncode, 73 if between_commits else 74, child.stderr)
        with self.assertRaisesRegex(Denied, "incomplete commit" if between_commits else "outcome held"):
            self.reopen().next_request()

    def test_process_exit_after_both_commits_holds_pending(self):
        self._terminate_during_admission(between_commits=False)
        print("GREEN COUNTED_PENDING_ADMISSION_SURVIVES_PROCESS_EXIT")

    def test_process_exit_between_commits_holds_divergent_witness(self):
        self._terminate_during_admission(between_commits=True)
        print("GREEN COUNTED_WITNESS_COMMIT_GAP_FAILS_CLOSED")

    def test_same_inode_restore_mutation_and_file_replacement(self):
        ledger = self.create()
        cmd = ledger.next_request()
        original = self.db.read_bytes()
        inode = self.db.stat().st_ino
        ledger.begin_dispatch(cmd["operation"], cmd["wire"].encode("ascii"))
        pending = self.db.read_bytes()
        with closing(sqlite3.connect(self.db)) as db, db:
            db.execute("UPDATE stages SET phase='sealed' WHERE stage='connectivity'")
        with self.assertRaisesRegex(Denied, "ledger replay"):
            self.reopen().next_request()
        self.db.write_bytes(pending)
        self.reopen().verify_identity()
        self.db.write_bytes(original)
        self.assertEqual(self.db.stat().st_ino, inode)
        with self.assertRaisesRegex(Denied, "ledger replay"):
            self.reopen().next_request()
        replacement = self.root / "replacement"
        replacement.touch(mode=0o600)
        replacement.write_bytes(pending)
        replacement.replace(self.db)
        with self.assertRaisesRegex(Denied, "identity changed"):
            self.reopen().next_request()
        print("GREEN LEDGER_MUTABLE_STATE_AND_SAME_INODE_REPLAY_DENIED")

    def test_parent_same_inode_rollback_can_no_longer_readmit(self):
        ops = journey()
        _, anchor = AnchoredModelLedger.create(self.db, ops)
        original = self.db.read_bytes()
        inode = self.db.stat().st_ino
        op = ops[0]
        AnchoredModelLedger(self.db, anchor).begin_dispatch(op.operation, op.wire)
        self.db.write_bytes(original)
        self.assertEqual(self.db.stat().st_ino, inode)
        with self.assertRaisesRegex(Denied, "ledger replay"):
            AnchoredModelLedger(self.db, anchor).begin_dispatch(op.operation, op.wire)
        print("GREEN EXISTING_ANCHORED_LEDGER_PARENT_REPLAY_REPAIR")


if __name__ == "__main__":
    main(verbosity=2)
