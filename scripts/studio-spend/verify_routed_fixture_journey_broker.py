from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from dataclasses import replace
from http.server import ThreadingHTTPServer
from pathlib import Path
import secrets
import socket
import sqlite3
import ssl
import subprocess
from tempfile import TemporaryDirectory
from threading import Event, Thread
import unittest

from complete_journey_admission import FixtureJourneyLedger
from provider_gate import Denied, OutcomeUncertain
from routed_fixture_journey_broker import RoutedFixtureJourneyBroker
from verify_complete_journey_admission import SCHEMA, attempt
from verify_complete_journey_fixture_broker import Provider


class MockProvider(Provider):
    def do_POST(self):
        if self.server.wait:
            self.server.seen.set()
            self.server.release.wait(4)
            self.close_connection = True
            return
        if self.server.redirect:
            self.server.redirects += 1
            self.send_response(307)
            self.send_header("Location", f"https://127.0.0.1:{self.server_port_for_redirect()}/unexpected")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        super().do_POST()

    def server_port_for_redirect(self):
        return self.server.server_port


class RoutedFixtureTest(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.key, self.ca, self.wrong = (root / name for name in ("key.pem", "ca.pem", "wrong.pem"))
        self.wrong_key = root / "other-key.pem"
        for cert, key, name in ((self.ca, self.key, "studio-provider.test"),
                                (self.wrong, self.wrong_key, "other.test")):
            subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-noenc",
                            "-subj", f"/CN={name}", "-addext", f"subjectAltName=DNS:{name}",
                            "-days", "1", "-keyout", key, "-out", cert],
                           check=True, capture_output=True)
        self.ledger = root / "private.sqlite"
        self.credential = "nonpaid-fixture-" + secrets.token_hex(32)
        self.plan = []
        for stage in SCHEMA:
            item = attempt(stage)
            self.plan.extend([replace(item, operation="count-" + stage, stage="count", count_fee=1000), item])
        self.reserve = FixtureJourneyLedger(self.ledger).provision(self.plan)
        self.mock = ThreadingHTTPServer(("127.0.0.1", 0), MockProvider)
        self.addCleanup(self.mock.server_close)
        tls = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        tls.load_cert_chain(self.ca, self.key)
        self.mock.socket = tls.wrap_socket(self.mock.socket, server_side=True)
        self.mock.credential = self.credential
        self.mock.ledger = self.ledger
        self.mock.calls = []
        self.mock.redirects = 0
        self.mock.redirect = self.mock.drop = self.mock.wait = False
        self.mock.seen, self.mock.release = Event(), Event()
        Thread(target=self.mock.serve_forever, daemon=True).start()
        self.addCleanup(self.mock.shutdown)
        self.addCleanup(self.mock.release.set)

    def broker(self, *, ca=None, address="127.0.0.1", credential=None, timeout=2):
        return RoutedFixtureJourneyBroker(self.ledger, address, self.mock.server_port,
                                          credential or self.credential, fixture_ca=ca or self.ca,
                                          timeout=timeout)

    def request(self, index):
        item = self.plan[index]
        return {"operation": item.operation, "wire": item.wire.decode()}

    def assert_held(self):
        for index in (0, 1):
            with self.assertRaises(Denied):
                self.broker().submit(self.request(index))
        with closing(sqlite3.connect(self.ledger)) as db:
            self.assertEqual(db.execute("SELECT phase FROM attempts ORDER BY position").fetchone(), ("uncertain",))
            self.assertEqual(db.execute("SELECT sum(reserve) FROM attempts").fetchone(), (self.reserve,))

    def test_complete_journey_only_through_fixed_tls_routes(self):
        for index in range(len(self.plan)):
            self.assertTrue(self.broker().submit(self.request(index))["accepted"])
        self.assertEqual(len(self.mock.calls), 12)
        self.assertEqual(sum(path.endswith("/input_tokens") for _, path in self.mock.calls), 6)
        with self.assertRaises(Denied):
            self.broker().submit(self.request(0))
        with closing(sqlite3.connect(self.ledger)) as db:
            self.assertEqual(db.execute("SELECT count(*),sum(charge) FROM attempts WHERE phase='complete'").fetchone(),
                             (12, self.reserve))
        print("GREEN STUDIO_SYNTHETIC_TLS_WHOLE_JOURNEY_RECONCILED")

    def test_wrong_trust_or_destination_is_denied_and_hold_survives(self):
        for value in ("192.0.2.1", "api.openai.com"):
            with self.assertRaises(ValueError):
                self.broker(address=value)
        with self.assertRaises(ValueError):
            self.broker(credential="not-a-fixture-key")
        with self.assertRaises(OutcomeUncertain):
            self.broker(ca=self.wrong).submit(self.request(0))
        self.assertEqual(self.mock.calls, [])
        self.assert_held()
        print("GREEN STUDIO_SYNTHETIC_TLS_DESTINATION_AND_CA_FAIL_CLOSED")

    def test_trusted_ca_does_not_authorize_different_tls_name(self):
        self.mock.socket.context.load_cert_chain(self.wrong, self.wrong_key)
        context = ssl.create_default_context(cafile=self.wrong)
        # The certificate is trusted when used with its own name. The
        # broker must still reject it at the same pinned IP and port.
        with socket.create_connection(("127.0.0.1", self.mock.server_port)) as raw:
            with context.wrap_socket(raw, server_hostname="other.test"):
                pass
        with self.assertRaises(OutcomeUncertain):
            self.broker(ca=self.wrong).submit(self.request(0))
        self.assertEqual(self.mock.calls, [])
        self.assert_held()
        print("GREEN STUDIO_SYNTHETIC_TLS_HOSTNAME_MISMATCH_DENIED")

    def test_redirect_is_never_followed(self):
        self.mock.redirect = True
        with self.assertRaises(OutcomeUncertain):
            self.broker().submit(self.request(0))
        self.assertEqual(self.mock.redirects, 1)
        self.assert_held()
        print("GREEN STUDIO_SYNTHETIC_TLS_REDIRECT_NOT_FOLLOWED")

    def test_timeout_race_holds_reservation_across_restart(self):
        self.mock.wait = True
        with ThreadPoolExecutor() as pool:
            pending = pool.submit(self.broker(timeout=2).submit, self.request(0))
            self.assertTrue(self.mock.seen.wait(1.5))
            with self.assertRaises(Denied):
                self.broker().submit(self.request(0))
            with self.assertRaises(OutcomeUncertain):
                pending.result(timeout=3)
            self.mock.release.set()
        self.assert_held()
        print("GREEN STUDIO_SYNTHETIC_TLS_TIMEOUT_AND_CONCURRENT_RESERVATION_HELD")


if __name__ == "__main__":
    unittest.main(verbosity=2)
