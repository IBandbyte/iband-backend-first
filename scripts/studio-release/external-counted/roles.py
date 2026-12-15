"""Synthetic-only broker, TLS fixture and witness in distinct Linux namespaces."""
import ctypes
import http.client
from http.server import BaseHTTPRequestHandler
import json
import os
from pathlib import Path
import re
import secrets
import socket
from socketserver import StreamRequestHandler, ThreadingUnixStreamServer
import ssl
import sys
from threading import Lock

from application_counted_ledger import ApplicationCountedLedger
from complete_journey_admission import micros
from complete_journey_fixture_broker import FixtureJourneyBroker
from counted_journey_authority import CountedAnchor, JOURNEY_STAGES, StagePlan
from model_financial_authority import INPUT_RATE, MODEL, OUTPUT_RATE, STANDARD_TIER
from provider_gate import Denied, OutcomeUncertain
from run_application_counted_fixture import COUNT_CHARGE, MAX_FIXTURE_INPUT, SYNTHETIC_COUNT_FEE, digest
from structured_envelope_review import unique_object
from witness_service import SignedWitnessClient, WitnessClient, serve_witness
from witness_signatures import check_keyring

FIXTURE_NAME = "studio-provider.test"
FRAME = 2_000_000  # Full fixture evidence is returned only over local IPC.
ROOT = Path("/runner")


class ExternalLedger(ApplicationCountedLedger):
    @staticmethod
    def _prepare_witness(_path, witness):
        if not isinstance(witness, WitnessClient):
            raise Denied("independent witness service required")
        return witness

    @staticmethod
    def _create_witness(witness, binding, state):
        return witness.create(binding, state)

    @staticmethod
    def _witness_mutation(witness, identity, binding, digest_state):
        return witness.mutation(identity, binding, digest_state)


class FixtureUnixTLS(http.client.HTTPSConnection):
    def __init__(self, path, context):
        super().__init__(FIXTURE_NAME, 443, timeout=3, context=context)
        self.fixture_path = path

    def connect(self):
        raw = socket.socket(socket.AF_UNIX)
        raw.settimeout(self.timeout)
        try:
            raw.connect(self.fixture_path)
            self.sock = self._context.wrap_socket(raw, server_hostname=FIXTURE_NAME)
        except BaseException:
            raw.close()
            raise


class ExternalRoutedBroker(FixtureJourneyBroker):
    def __init__(self, ledger, credential):
        if not re.fullmatch(r"nonpaid-fixture-[0-9a-f]{64}", credential):
            raise Denied("only disposable synthetic credentials are accepted")
        super().__init__(ledger.path, 443, credential)
        self.ledger = ledger
        self.tls = ssl.create_default_context(cafile=ROOT / "trust" / "fixture.pem")
        self.tls.minimum_version = ssl.TLSVersion.TLSv1_2
        self.reply = self.fault = None

    def _connection(self):
        return FixtureUnixTLS(str(ROOT / "provider" / "responses.sock"), self.tls)

    def _headers(self, operation):
        _, stage, kind = operation.split(".")
        evidence = self.ledger.evidence()
        row = next(item for item in evidence["stages"] if item["stage"] == stage)
        if row["phase"] != kind + "_pending":
            raise Denied("durable dispatch missing")
        witness = self.ledger.witness.check(self.ledger._witness_id, self.ledger.anchor.binding)
        proof = {"wire_sha256": digest(row["count_wire"] if kind == "count" else row["generation_wire"]),
                 "generation_sha256": digest(row["generation_wire"]),
                 "witness_sequence": witness["sequence"], "reserved_microdollars": evidence["reserved_microdollars"],
                 "input_tokens": len(row["count_wire"].encode()), "max_input": row["max_input"]}
        if kind == "generation":
            proof["fixture_reply"] = self.reply
        if self.fault == kind:
            proof["fault"] = "drop"
        return {**super()._headers(operation), "X-Studio-Fixture-Proof": json.dumps(proof, ensure_ascii=True)}


# The origin logs what crossed its namespace boundary. It has no ledger or witness mount.
class TLSOrigin(BaseHTTPRequestHandler):
    def address_string(self):
        return "fixture-unix"

    def log_message(self, *_):
        pass

    def do_POST(self):
        try:
            token = self.headers.get("Authorization", "")
            if (not secrets.compare_digest(digest(token), self.server.credential_digest)
                    or self.headers["Host"] != FIXTURE_NAME or self.headers.get("Transfer-Encoding")):
                return self.send_error(403)
            operation = self.headers["Idempotency-Key"]
            binding, stage, kind = operation.split(".")
            size = int(self.headers["Content-Length"])
            path = {"count": "/v1/responses/input_tokens", "generation": "/v1/responses"}.get(kind)
            if (path != self.path or stage not in JOURNEY_STAGES or not re.fullmatch(r"[0-9a-f]{64}", binding)
                    or not 1 <= size <= 256_000):
                return self.send_error(403)
            wire = self.rfile.read(size).decode()
            body = json.loads(wire, object_pairs_hook=unique_object)
            proof = json.loads(self.headers["X-Studio-Fixture-Proof"], object_pairs_hook=unique_object)
            if not (body["model"] == MODEL and digest(wire) == proof["wire_sha256"]
                    and 0 < proof["input_tokens"] <= proof["max_input"] <= MAX_FIXTURE_INPUT
                    and 0 < proof["reserved_microdollars"] <= 1_000_000):
                return self.send_error(409)
            with self.server.mutex:
                if self.server.sequences.get(binding, 0) >= proof["witness_sequence"]:
                    return self.send_error(409)
                self.server.sequences[binding] = proof["witness_sequence"]
                post = {k: proof[k] for k in ("wire_sha256", "witness_sequence", "reserved_microdollars")}
                self.server.emit({**post, "path": path, "stage": stage})
            if self.server.redirect:
                self.send_response(307)
                self.send_header("Location", "https://alternate.studio-provider.invalid/v1/responses")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            if proof.get("fault") == "drop":
                self.close_connection = True
                return
            result = {"operation": operation, "sha256": digest(wire), "model": MODEL}
            if kind == "count":
                if proof["input_tokens"] != len(wire.encode()):
                    return self.send_error(409)
                result.update(response={"object": "response.input_tokens", "input_tokens": proof["input_tokens"]},
                              generation_sha256=proof["generation_sha256"], charge=COUNT_CHARGE)
            else:
                structured = proof["fixture_reply"]
                output = len(json.dumps(structured, ensure_ascii=False, separators=(",", ":")).encode())
                if not 0 < output <= body["max_output_tokens"]:
                    return self.send_error(409)
                usage = proof["input_tokens"]
                result.update(service_tier=STANDARD_TIER, input=usage, output=output, reasoning=0,
                              charge=micros(usage, output, INPUT_RATE, OUTPUT_RATE), result=structured)
            data = json.dumps(result).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
        except (OSError, ValueError, TypeError, KeyError, Denied):
            self.close_connection = True


class RoleServer(ThreadingUnixStreamServer):
    daemon_threads = True


def origin(redirect=False):
    endpoint = ROOT / "provider" / "responses.sock"
    endpoint.unlink(missing_ok=True)
    trace = ROOT / "trace" / "posts.ndjson"
    with RoleServer(str(endpoint), TLSOrigin) as server:
        server.redirect, server.sequences, server.mutex = redirect, {}, Lock()
        server.credential_digest = (ROOT / "trust" / "digest").read_text().strip()
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(ROOT / "origin-identity" / "fixture.pem", ROOT / "origin-identity" / "fixture.key")
        server.socket = tls.wrap_socket(server.socket, server_side=True)
        def emit(post):
            with trace.open("a") as log:
                log.write(json.dumps(post) + "\n")
        server.emit = emit
        print(f"TLS_ORIGIN_READY namespace={os.readlink('/proc/self/ns/net')}", flush=True)
        server.serve_forever()


class BrokerHandler(StreamRequestHandler):
    def handle(self):
        self.request.settimeout(6)
        try:
            frame = self.rfile.readline(FRAME)
            if not frame.endswith(b"\n"):
                return
            command = json.loads(frame, object_pairs_hook=unique_object)
            if not self.server.lock.acquire(blocking=False):
                result = {"denied": "counted broker busy"}
            else:
                try:
                    result = self.server.handle_command(command)
                finally:
                    self.server.lock.release()
            self.wfile.write(json.dumps(result).encode() + b"\n")
        except (OSError, ValueError, TypeError, KeyError, Denied):
            pass


class BrokerRole:
    def __init__(self, directory, authority, witness, trace, plan):
        self.path = directory / "journey.sqlite"
        self.anchor_path = authority / "anchor.json"
        self.witness = witness
        self.trace = trace
        self.trace_offset = 0
        self.credential = "nonpaid-fixture-" + (authority / "fixture-token").read_text().strip()
        if not self.anchor_path.exists():
            templates = json.loads(plan.read_text())
            plans = [StagePlan(stage,json.dumps(template,ensure_ascii=False).encode(),MAX_FIXTURE_INPUT,SYNTHETIC_COUNT_FEE)
                     for stage, template in zip(JOURNEY_STAGES, templates, strict=True)]
            _, anchor = ExternalLedger.create(self.path, witness, plans)
            with self.anchor_path.open("x") as handle:
                json.dump(anchor.__dict__, handle)
        self.anchor = CountedAnchor(**json.loads(self.anchor_path.read_text()))
        self.reload()

    def reload(self):
        self.ledger = ExternalLedger(self.path, self.witness, self.anchor)
        self.ledger.verify_identity()
        self.broker = ExternalRoutedBroker(self.ledger, self.credential)
        self.trace_offset = self.trace.stat().st_size if self.trace.exists() else 0

    def handle(self, command):
        try:
            action = command["command"]
            if action == "ping":
                return {"ready": True, "binding": self.anchor.binding}
            if action == "reopen":
                self.reload()
                return {"ready": True, "binding": self.anchor.binding}
            if action == "inspect":
                posts = []
                if self.trace.exists():
                    with self.trace.open() as file:
                        file.seek(self.trace_offset)
                        posts = [json.loads(line) for line in file]
                return {"ledger": self.ledger.evidence(), "posts": posts}
            if action != "submit" or not isinstance(command.get("reply"), dict):
                raise Denied("unreviewed fixture command")
            operation = command["operation"]
            self.ledger.seal_application(operation, command["execution"], command["wire"].encode())
            self.broker.reply = command["reply"]
            self.broker.fault = command.get("fixture_drop")
            self.broker.submit(self.ledger.next_request())
            self.broker.submit(self.ledger.next_request())
            return self.ledger.fixture_result(operation)
        except Denied as error:
            return {"denied": str(error)}
        except OutcomeUncertain:
            return {"uncertain": True}


def broker():
    if ctypes.CDLL(None, use_errno=True).prctl(4, 0, 0, 0, 0) != 0:
        raise Denied("fixture credential custody requires a private process")
    path = ROOT / "witness" / "witness.sock"
    if os.environ.get("STUDIO_EXTERNAL_WITNESS") == "true":
        approved = check_keyring(ROOT / "witness-trust" / "allowed-signers", os.environ.get("STUDIO_WITNESS_SIGNERS_SHA256"))
        witness = SignedWitnessClient(path, approved)
    else:
        witness = WitnessClient(path)
    role = BrokerRole(ROOT / "ledger", ROOT / "authority", witness,
                      ROOT / "trace" / "posts.ndjson", ROOT / "plan" / "plan.json")
    endpoint = ROOT / "ipc" / "broker.sock"
    endpoint.unlink(missing_ok=True)
    with RoleServer(str(endpoint), BrokerHandler) as server:
        server.lock, server.handle_command = Lock(), role.handle
        print(f"BROKER_READY namespace={os.readlink('/proc/self/ns/net')}", flush=True)
        server.serve_forever()


if __name__ == "__main__":
    os.umask(0o077)
    command = sys.argv[1]
    if command == "witness":
        serve_witness(ROOT / "witness" / "witness.sock", ROOT / "witness-storage" / "witness.sqlite")
    elif command in {"origin", "redirect-origin"}:
        origin(redirect=command == "redirect-origin")
    elif command == "broker":
        broker()
    else:
        raise Denied("unknown runner role")
