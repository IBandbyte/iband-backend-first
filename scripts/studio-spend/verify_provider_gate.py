from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
from threading import Event, Thread
import unittest

from provider_gate import Denied, FixtureGate, MODEL, OutcomeUncertain, initialize


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        raw = self.rfile.read(int(self.headers["Content-Length"]))
        body = json.loads(raw)
        self.server.posts += 1
        self.server.entered.set()
        if self.server.behavior == "lost":
            self.close_connection = True
            return
        if self.server.behavior in {"slow", "held"}:
            self.server.release.wait(3)
        response = json.dumps({"model": body["model"], "input_tokens": len(raw),
                               "output_tokens": body["max_output_tokens"]}).encode()
        try:
            self.send_response(200)
            self.send_header("Content-Length", str(len(response)))
            self.end_headers()
            self.wfile.write(response)
        except OSError:
            pass

    def log_message(self, *_):
        pass


class AcceptanceGateTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "ledger.sqlite"
        initialize(self.path)
        fixture = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.fixture = fixture
        fixture.posts = 0
        fixture.entered = Event()
        fixture.release = Event()
        fixture.behavior = "ok"
        thread = Thread(target=fixture.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(fixture.server_close)
        self.addCleanup(fixture.shutdown)
        self.addCleanup(fixture.release.set)

    def gate(self, **kwargs):
        return FixtureGate(self.path, self.fixture.server_port, **kwargs)

    def test_limits_survive_reopen_and_retries(self):
        for i in range(15):
            self.gate().dispatch(f"turn-{i % 3}", str(i), MODEL, "test", 64)
            if i == 2:
                with self.assertRaisesRegex(Denied, "creator turn ceiling"):
                    self.gate().dispatch("fourth", "fourth", MODEL, "test", 64)
                with self.assertRaisesRegex(Denied, "already dispatched"):
                    self.gate().dispatch("turn-0", "0", MODEL, "test", 64)
        child = subprocess.run([sys.executable, "-c", """
from provider_gate import Denied, FixtureGate, MODEL
from sys import argv
try:
    FixtureGate(argv[1], int(argv[2])).dispatch("turn-0", "new", MODEL, "test", 64)
except Denied as error:
    assert str(error) == "request ceiling", error
else:
    raise AssertionError("post admitted after process restart")
""", str(self.path), str(self.fixture.server_port)],
            cwd=Path(__file__).resolve().parent, capture_output=True, text=True)
        self.assertEqual(child.returncode, 0, child.stderr)
        self.assertEqual(self.fixture.posts, 15)

    def test_concurrent_dispatch_denied(self):
        self.fixture.behavior = "held"
        with ThreadPoolExecutor() as executor:
            pending = executor.submit(self.gate().dispatch, "turn", "1", MODEL, "test", 64)
            try:
                self.assertTrue(self.fixture.entered.wait(1))
                with self.assertRaisesRegex(Denied, "dispatch pending"):
                    self.gate().dispatch("turn", "2", MODEL, "test", 64)
            finally:
                self.fixture.release.set()
            pending.result()
        self.assertEqual(self.fixture.posts, 1)

    def test_bounds_and_money(self):
        for model, prompt, output, message in [
            ("other", "test", 64, "model"),
            (MODEL, "🙂" * 1024, 64, "input token"),
            (MODEL, "test", 257, "output token"),
        ]:
            with self.assertRaisesRegex(Denied, message):
                self.gate().dispatch("turn", "1", model, prompt, output)
        prompt = "x" * 4026
        result = self.gate().dispatch("turn", "maximum", MODEL, prompt, 256)
        self.assertEqual(result["input_tokens"], 4096)
        with closing(sqlite3.connect(self.path)) as db:
            self.assertEqual(db.execute("SELECT reserved FROM dispatch").fetchone()[0], 66560)
        lower_ledger = self.path.with_name("lower.sqlite")
        initialize(lower_ledger, ceiling=66559)
        with self.assertRaisesRegex(Denied, "monetary ceiling"):
            FixtureGate(lower_ledger, self.fixture.server_port).dispatch(
                "turn", "next", MODEL, prompt, 256)
        with self.assertRaises(FileExistsError):
            initialize(lower_ledger)
        self.assertEqual(self.fixture.posts, 1)

    def assert_uncertain_hold(self, behavior):
        self.fixture.behavior = behavior
        with self.assertRaises(OutcomeUncertain):
            self.gate(timeout=0.3).dispatch("turn", "1", MODEL, "test", 64)
        with self.assertRaisesRegex(Denied, "outcome uncertain"):
            self.gate().dispatch("turn", "1", MODEL, "test", 64)
        with self.assertRaisesRegex(Denied, "outcome uncertain"):
            self.gate().dispatch("turn", "2", MODEL, "test", 64)
        self.assertEqual(self.fixture.posts, 1)

    def test_timeout(self):
        self.assert_uncertain_hold("slow")

    def test_lost_response(self):
        self.assert_uncertain_hold("lost")

    def test_durable_pending_and_missing_ledger_fail_closed(self):
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute("INSERT INTO dispatch VALUES ('abandoned', 'turn', 100, 'pending')")
        with self.assertRaisesRegex(Denied, "dispatch pending"):
            self.gate().dispatch("turn", "new", MODEL, "test", 64)
        self.path.unlink()
        with self.assertRaises(sqlite3.OperationalError):
            self.gate().dispatch("turn", "new", MODEL, "test", 64)
        self.assertEqual(self.fixture.posts, 0)


if __name__ == "__main__":
    unittest.main(verbosity=2)
