"""Run the isolated count/generation broker and its metered TLS fixture."""
from contextlib import closing
import ctypes
from dataclasses import asdict
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import secrets
import sqlite3
import ssl
import sys
from threading import Thread

from application_counted_ledger import ApplicationCountedLedger
from complete_journey_admission import micros
from counted_journey_authority import CountedAnchor, JOURNEY_STAGES, StagePlan
from model_financial_authority import INPUT_RATE, MODEL, OUTPUT_RATE, STANDARD_TIER
from provider_gate import Denied, OutcomeUncertain
from routed_fixture_journey_broker import RoutedFixtureJourneyBroker

MAX_FIXTURE_INPUT = 96_000
SYNTHETIC_COUNT_FEE = 29
COUNT_CHARGE = 17


def digest(value):
    return sha256(value.encode("utf-8")).hexdigest()


class MeteredTLSOrigin(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def do_POST(self):
        server = self.server
        if not secrets.compare_digest(digest(self.headers.get("Authorization", "")), server.credential_digest):
            return self.send_error(403)
        operation = self.headers.get("Idempotency-Key", "")
        parts = operation.split(".")
        if len(parts) != 3:
            return self.send_error(403)
        binding, stage, kind = parts
        count = kind == "count"
        expected_path = "/v1/responses/input_tokens" if count else "/v1/responses"
        if self.path != expected_path or kind not in {"count", "generation"}:
            return self.send_error(403)
        size = int(self.headers["Content-Length"])
        if not 1 <= size <= 256_000:
            return self.send_error(413)
        wire = self.rfile.read(size).decode("utf-8")
        with closing(sqlite3.connect(server.ledger.path)) as db:
            plan = db.execute("SELECT * FROM journey").fetchone()
            row = db.execute("""SELECT phase,count_wire,generation_wire,max_input,max_output FROM stages
                               WHERE stage=?""", (stage,)).fetchone()
            reserved = db.execute("SELECT SUM(count_reserve+generation_reserve) FROM stages").fetchone()[0]
        with closing(sqlite3.connect(server.ledger.witness)) as db:
            witness = db.execute("SELECT binding,sequence FROM replay_witness").fetchone()
        previous = server.last_sequence
        if (row is None or plan[:6] != (binding, reserved, 1_000_000, 12, 1, 1)
                or witness[0] != binding or witness[1] <= previous
                or row[0] != kind + "_pending" or wire != row[1 if count else 2]):
            return self.send_error(409)
        if self.headers.get("Transfer-Encoding"):
            return self.send_error(400)
        server.last_sequence = witness[1]
        input_tokens = len(row[1].encode("utf-8"))
        if input_tokens > row[3]:
            return self.send_error(413)
        server.calls.append({"path": expected_path, "stage": stage, "wire_sha256": digest(wire),
                             "witness_sequence": witness[1], "reserved_microdollars": reserved})
        if server.drop == kind:
            self.close_connection = True
            return
        result = {"operation": operation, "sha256": digest(wire), "model": MODEL}
        if count:
            result.update(response={"object": "response.input_tokens", "input_tokens": input_tokens},
                          generation_sha256=digest(row[2]), charge=COUNT_CHARGE)
        else:
            reply = server.reply
            output_tokens = len(json.dumps(reply, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
            if output_tokens > row[4]:
                return self.send_error(413)
            result.update(service_tier=STANDARD_TIER, input=input_tokens, output=output_tokens, reasoning=0,
                          charge=micros(input_tokens, output_tokens, INPUT_RATE, OUTPUT_RATE), result=reply)
        data = json.dumps(result).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def launch(config, directory, witness):
    path = directory / "ledger.sqlite"
    if config["command"] == "bootstrap":
        plans = [StagePlan(stage, json.dumps(template, ensure_ascii=False).encode("utf-8"),
                           MAX_FIXTURE_INPUT, SYNTHETIC_COUNT_FEE)
                 for stage, template in zip(JOURNEY_STAGES, config["plan"], strict=True)]
        _, anchor = ApplicationCountedLedger.create(path, witness, plans)
    elif config["command"] == "reopen":
        anchor = CountedAnchor(**config["anchor"])
    else:
        raise Denied("fixture bootstrap unavailable")
    ledger = ApplicationCountedLedger(path, witness, anchor)
    with ThreadingHTTPServer(("127.0.0.1", 0), MeteredTLSOrigin) as server:
        server.ledger, server.calls, server.last_sequence = ledger, [], 0
        server.reply, server.drop = None, None
        pem = directory / "fixture-cert.pem"
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(pem, directory / "fixture-key.pem")
        server.socket = tls.wrap_socket(server.socket, server_side=True)
        # The temporary fixture bearer only ever enters these two local roles.
        credential = "nonpaid-fixture-" + secrets.token_hex(32)
        ledger.verify_identity()
        broker = RoutedFixtureJourneyBroker(ledger.path, "127.0.0.1", server.server_port, credential,
                                            fixture_ca=pem)
        broker.ledger = ledger
        server.credential_digest = digest("Bearer " + credential)
        del credential
        Thread(target=server.serve_forever, daemon=True).start()
        try:
            print(json.dumps({"anchor": asdict(anchor)}), flush=True)
            for line in sys.stdin:
                reply = handle_request(json.loads(line), ledger, server, broker)
                print(json.dumps(reply, ensure_ascii=True), flush=True)
        finally:
            server.shutdown()


def handle_request(command, ledger, server, broker):
    try:
        action = command["command"]
        if action == "inspect":
            return {"ledger": ledger.evidence(), "posts": server.calls}
        if action != "submit" or not isinstance(command.get("reply"), dict):
            raise Denied("unreviewed fixture command")
        operation = command["operation"]
        ledger.seal_application(operation, command["execution"], command["wire"].encode("utf-8"))
        server.reply = command["reply"]
        server.drop = command.get("fixture_drop")
        broker.submit(ledger.next_request())
        broker.submit(ledger.next_request())
        return ledger.fixture_result(operation)
    except Denied as error:
        return {"denied": str(error)}
    except OutcomeUncertain:
        return {"uncertain": True}


if __name__ == "__main__":
    # Keep the synthetic bearer in an undumpable custodian process.
    if ctypes.CDLL(None, use_errno=True).prctl(4, 0, 0, 0, 0) != 0:  # PR_SET_DUMPABLE
        raise Denied("fixture credential custody requires a private process")
    directory = Path(sys.argv[1])
    witness = Path(sys.argv[2])
    launch(json.loads(sys.stdin.readline()), directory, witness)
