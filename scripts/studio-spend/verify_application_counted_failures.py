"""Adversarial transport and replay tests using captured application envelopes."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
from unittest import TestCase, main


class Custodian:
    def __init__(self, directory, witness):
        self.child = subprocess.Popen(
            [sys.executable, "-Bu", str(Path(__file__).with_name("run_application_counted_fixture.py")),
             str(directory), str(witness)],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
        )

    def send(self, command):
        self.child.stdin.write(json.dumps(command) + "\n")
        self.child.stdin.flush()
        line = self.child.stdout.readline()
        if not line:
            raise RuntimeError(self.child.stderr.read())
        return json.loads(line)

    def close(self):
        if self.child.poll() is None:
            self.child.stdin.close()
            try:
                self.child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.child.kill()
                self.child.wait()
        for stream in (self.child.stdin,self.child.stdout,self.child.stderr):
            stream.close()


class ActualEnvelopeAdversaries(TestCase):
    def setUp(self):
        ledger_volume = os.environ.get("STUDIO_COUNTED_LEDGER_VOLUME")
        witness_volume = os.environ.get("STUDIO_COUNTED_WITNESS_VOLUME")
        if ledger_volume or witness_volume:
            self.assertTrue(ledger_volume and witness_volume and ledger_volume != witness_volume)
            mounts = {}
            for line in Path("/proc/self/mountinfo").read_text().splitlines():
                mount_id, _, _, filesystem_root, mountpoint, *_ = line.split()
                mounts[mountpoint] = (mount_id, filesystem_root)
            self.assertIn(ledger_volume, mounts)
            self.assertIn(witness_volume, mounts)
            ledger_mount, ledger_root = mounts[ledger_volume]
            witness_mount, witness_root = mounts[witness_volume]
            self.assertNotEqual(ledger_mount, witness_mount)
            self.assertNotEqual(ledger_root, witness_root)
        root = TemporaryDirectory(dir=ledger_volume)
        self.addCleanup(root.cleanup)
        self.root = Path(root.name)
        separate = TemporaryDirectory(dir=witness_volume or self.root)
        self.addCleanup(separate.cleanup)
        self.witness = Path(separate.name) / "marker.sqlite"
        subprocess.run(
            ["openssl", "req", "-x509", "-newkey", "rsa:2048", "-noenc", "-days", "1",
             "-subj", "/CN=studio-provider.test", "-addext", "subjectAltName=DNS:studio-provider.test",
             "-keyout", self.root / "fixture-key.pem", "-out", self.root / "fixture-cert.pem"],
            capture_output=True, check=True,
        )
        self.ledger = self.root / "ledger.sqlite"
        stages = EVIDENCE["ledger"]["stages"]
        self.wire = stages[0]["generation_wire"]
        plan = [json.loads(stage["generation_wire"]) for stage in stages]
        self.primary = self.process()
        self.anchor = self.primary.send({"command": "bootstrap", "plan": plan})["anchor"]

    def process(self):
        broker = Custodian(self.root,self.witness)
        self.addCleanup(broker.close)
        return broker

    def restart(self):
        broker = self.process()
        self.assertEqual(broker.send({"command": "reopen", "anchor": self.anchor})["anchor"], self.anchor)
        return broker

    def submit(self, broker, **changes):
        return broker.send({"command":"submit", "operation":"acceptance-connectivity",
                            "execution":"acceptance-connectivity", "wire":self.wire,
                            "reply":{"fixture":"exact application envelope"}, **changes})

    def test_independent_custodians_and_lost_generation_hold(self):
        peer = self.restart()
        with ThreadPoolExecutor(max_workers=2) as pool:
            outcomes = [pool.submit(self.submit, broker, fixture_drop="generation") for broker in (peer,self.primary)]
            results = [future.result(timeout=10) for future in outcomes]
        self.assertEqual(sum(bool(result.get("uncertain")) for result in results),1)
        self.assertEqual(sum("denied" in result for result in results),1)
        a, b = [broker.send({"command":"inspect"}) for broker in (peer,self.primary)]
        self.assertEqual([post["path"] for post in a["posts"]+b["posts"]],
                         ["/v1/responses/input_tokens","/v1/responses"])
        self.assertEqual(a["ledger"],b["ledger"])
        self.assertEqual(a["ledger"]["stages"][0]["phase"],"uncertain")
        self.assertEqual(a["ledger"]["reserved_microdollars"],EVIDENCE["ledger"]["reserved_microdollars"])
        peer.close()
        self.primary.close()
        recovered=self.restart()
        self.assertIn("denied",self.submit(recovered))
        self.assertEqual(recovered.send({"command":"inspect"})["posts"],[])
        print("GREEN EXACT_APPLICATION_ENVELOPE_CONCURRENT_CUSTODIANS_AND_LOST_GENERATION_HELD_AFTER_RESTART")

    def test_same_inode_restore_and_mutable_replay_deny_exact_envelope(self):
        original = self.ledger.read_bytes()
        inode = self.ledger.stat().st_ino
        self.assertEqual(self.submit(self.primary,fixture_drop="count"),{"uncertain":True})
        correct_held = self.ledger.read_bytes()
        with closing(sqlite3.connect(self.ledger)) as db, db:
            db.execute("UPDATE stages SET phase='sealed' WHERE position=0")
        self.assertRegex(self.submit(self.primary)["denied"],"ledger replay")
        self.ledger.write_bytes(correct_held)
        self.assertEqual(self.primary.send({"command":"inspect"})["ledger"]["stages"][0]["phase"],"uncertain")
        self.ledger.write_bytes(original)
        self.assertEqual(self.ledger.stat().st_ino,inode)
        self.assertRegex(self.submit(self.primary)["denied"],"ledger replay")
        self.primary.close()
        restarted = self.process()
        with self.assertRaisesRegex(RuntimeError,"ledger replay"):
            restarted.send({"command":"reopen","anchor":self.anchor})
        print("GREEN EXACT_APPLICATION_ENVELOPE_IN_PLACE_AND_SINGLE_LEDGER_RESTORE_DENIED")


if __name__ == "__main__":
    EVIDENCE = json.loads(Path(sys.argv.pop(1)).read_text())
    main(verbosity=2)
