from contextlib import closing
from dataclasses import asdict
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
from threading import Thread
from unittest import TestCase, main
from unittest.mock import patch

from isolated_responses_authority import (
    AnchoredModelLedger, AnchoredSyntheticResponsesBroker, PreparedLiveResponsesAuthority,
)
from model_financial_authority import ModelFinancialLedger
from provider_gate import Denied, OutcomeUncertain
from verify_model_financial_authority import Mock, journey


class Redirect(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        self.server.calls += 1
        self.send_response(307)
        self.send_header("Location", self.server.escape)
        self.send_header("Content-Length", "0")
        self.end_headers()


class Sink(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def do_POST(self):
        self.server.calls += 1
        self.send_error(403)


class IsolatedAuthorityTest(TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = Path(directory.name)
        self.path = root / "journey.sqlite"
        self.operations = journey()
        reserve, self.anchor = AnchoredModelLedger.create(self.path, self.operations)
        self.assertEqual(reserve, 1_000_000)
        self.secret = root / "synthetic-credential"
        self.credential = "nonpaid-fixture-" + secrets.token_hex(32)
        self.secret.write_text(self.credential)
        self.secret.chmod(0o400)

    def request(self, i=0):
        op = self.operations[i]
        return {"operation": op.operation, "wire": op.wire.decode()}

    def server(self, handler, tls_name="studio-provider.test"):
        server = ThreadingHTTPServer(("127.0.0.1",0), handler)
        self.addCleanup(server.server_close)
        ca, key = self.path.parent / "tls-ca.pem", self.path.parent / "tls-key.pem"
        if tls_name:
            subprocess.run(["openssl","req","-x509","-newkey","rsa:2048","-noenc","-days","1",
                "-subj",f"/CN={tls_name}","-addext",f"subjectAltName=DNS:{tls_name}",
                "-keyout",key,"-out",ca], check=True, capture_output=True)
            ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
            ctx.load_cert_chain(ca,key)
            server.socket = ctx.wrap_socket(server.socket, server_side=True)
        Thread(target=server.serve_forever,daemon=True).start()
        self.addCleanup(server.shutdown)
        return server, ca

    def broker(self, server, ca, *, secret=None):
        return AnchoredSyntheticResponsesBroker(
            self.path,self.anchor,"127.0.0.1",server.server_port,
            credential_file=secret or self.secret,fixture_ca=ca)

    def test_restart_and_cloned_ledger_denied(self):
        copy = self.path.with_name("outside-copy.sqlite")
        shutil.copy2(self.path,copy)
        op = self.operations[0]
        script = """import json, os, sys
from isolated_responses_authority import AnchoredModelLedger, LedgerAnchor
args = json.load(sys.stdin)
AnchoredModelLedger(args["path"], LedgerAnchor(**args["anchor"])).begin(args["id"], args["wire"].encode())
os._exit(73)
"""
        terminated = subprocess.run([sys.executable,"-B","-c",script], env={}, close_fds=True,
            input=json.dumps({"path":str(self.path),"anchor":asdict(self.anchor),
                              "id":op.operation,"wire":op.wire.decode()}),
            text=True, capture_output=True, timeout=5)
        self.assertEqual(terminated.returncode,73,terminated.stderr)
        with self.assertRaisesRegex(Denied,"prior outcome held"):
            AnchoredModelLedger(self.path,self.anchor).begin(op.operation,op.wire)
        copy.replace(self.path)
        with self.assertRaisesRegex(Denied,"identity changed"):
            AnchoredModelLedger(self.path,self.anchor).begin(op.operation,op.wire)
        with self.assertRaisesRegex(Denied,"different authority"):
            ModelFinancialLedger(self.path).begin(op.operation,op.wire)
        print("GREEN PINNED_LEDGER_CLONE_AND_PENDING_REPLAY_DENIED")

    def test_in_place_plan_mutation_is_denied(self):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("UPDATE attempts SET reserve=reserve-1 WHERE position=0")
        with self.assertRaisesRegex(Denied,"plan or anchor changed"):
            AnchoredModelLedger(self.path,self.anchor).verify_identity()

    def test_prepared_live_destination_never_dispatches(self):
        gate = PreparedLiveResponsesAuthority(self.path,self.anchor)
        self.assertEqual(gate.destination,("https","api.openai.com",443,"POST","/v1/responses"))
        with patch("socket.create_connection", side_effect=AssertionError("network called")), \
             patch("os.open", side_effect=AssertionError("a credential was opened")):
            for extra in ({},{"destination":"alternate.test"},{"service_tier":"flex"}):
                with self.assertRaisesRegex(Denied,"live transport disabled"):
                    gate.submit({**self.request(),**extra})
        with closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM attempts WHERE phase='ready'").fetchone(),(6,))

    def test_private_credential_and_complete_six_post_tls_plan(self):
        server, ca = self.server(Mock)
        server.credential_digest = sha256(("Bearer " + self.credential).encode()).hexdigest()
        server.ledger = self.path
        server.calls = []
        server.pause = server.drop = server.bad_reasoning = False
        server.receipt_model = "gpt-5.4-mini-2026-03-17"
        link = self.secret.with_name("credential-link")
        link.symlink_to(self.secret)
        with self.assertRaises(Denied):
            self.broker(server,ca,secret=link)
        self.secret.chmod(0o644)
        with self.assertRaises(Denied):
            self.broker(server,ca)
        self.secret.chmod(0o400)
        with self.assertRaises(ValueError):
            AnchoredSyntheticResponsesBroker(self.path,self.anchor,"api.openai.com",
                server.server_port,credential_file=self.secret,fixture_ca=ca)
        b = self.broker(server,ca)
        worker = Path(__file__).with_name("fixture_egress_worker.py")
        for i in range(6):
            output = subprocess.run([sys.executable,"-B",worker],env={},close_fds=True,
                 input=json.dumps(self.request(i)), capture_output=True, text=True, check=True, timeout=5)
            self.assertNotIn(self.credential,output.stdout)
            b.submit(json.loads(output.stdout))
        self.assertEqual(server.calls,[a.operation for a in self.operations])
        with self.assertRaises(Denied):
            self.broker(server,ca).submit(self.request())
        print("GREEN ANCHORED_SIX_POST_PRIVATE_TLS_AND_WORKER_CREDENTIAL_DENIAL")

    def test_redirect_never_reaches_separate_sink(self):
        sink,_ = self.server(Sink,tls_name=None)
        mock, ca = self.server(Redirect)
        sink.calls = mock.calls = 0
        mock.escape = f"http://127.0.0.1:{sink.server_port}/should-not-run"
        with self.assertRaises(OutcomeUncertain):
            self.broker(mock,ca).submit(self.request())
        self.assertEqual((mock.calls,sink.calls),(1,0))
        with self.assertRaises(Denied):
            self.broker(mock,ca).submit(self.request(1))
        print("GREEN ANCHORED_TLS_REDIRECT_SINK_UNREACHED_AND_HOLD_PERSISTED")

    def test_wrong_name_denied_with_its_own_trusted_certificate(self):
        mock, ca = self.server(Redirect,tls_name="other.test")
        mock.calls = 0
        with self.assertRaises(OutcomeUncertain):
            self.broker(mock,ca).submit(self.request())
        self.assertEqual(mock.calls,0)
        with self.assertRaises(Denied):
            self.broker(mock,ca).submit(self.request(1))
        print("GREEN ANCHORED_TLS_REJECTED_TRUSTED_CERTIFICATE_FOR_WRONG_NAME")


if __name__ == "__main__":
    main(verbosity=2)
