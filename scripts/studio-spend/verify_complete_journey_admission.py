from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from hashlib import sha256
import json
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from complete_journey_admission import FixtureAttempt, FixtureBound, FixtureJourneyLedger, quote
from provider_gate import Denied

SCHEMA = {
    "connectivity": "movie_journey_intelligence", "semantic": "movie_journey_intelligence",
    "story": "movie_mentor_story_contribution", "character": "movie_mentor_character_contribution",
    "continuity": "movie_mentor_continuity_contribution", "synthesis": "movie_mentor_synthesis",
}


def attempt(stage, model="gpt-6-luna", count=60_000):
    wire = json.dumps({
        "model": model, "instructions": "Fixture prompt", "input": "Full serialized fixture film " + stage,
        "max_output_tokens": 1024, "service_tier": "default", "truncation": "disabled", "store": False,
        "text": {"format": {"type": "json_schema", "strict": True, "name": SCHEMA[stage], "schema": {"type": "object"}}},
    }).encode()
    return FixtureAttempt(stage, "probe" if stage == "connectivity" else "creator-1", stage, wire,
                          FixtureBound(sha256(wire).hexdigest(), model, count))


class CompleteJourneyAdmission(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "journey.sqlite"
        self.plan = [attempt(stage) for stage in SCHEMA]

    def test_counts_and_generation_share_pre_dispatch_budget(self):
        plan = []
        for inference in self.plan:
            plan.extend([replace(inference, operation="count-" + inference.operation, stage="count",
                                 count_fee=1000), inference])
        total = FixtureJourneyLedger(self.path).provision(plan)
        self.assertEqual(total, 99072)
        for item in plan:
            ledger = FixtureJourneyLedger(self.path)
            reserve = ledger.begin(item.operation, item.wire)
            self.assertEqual(reserve, quote(item))
            ledger.finish_fixture(item.operation, {"operation": item.operation, "sha256": item.bound.wire_sha256,
                "input": 60_000, "output": 0 if item.stage == "count" else 1024, "reasoning": 0, "charge": reserve})
        with self.assertRaises(Denied):
            FixtureJourneyLedger(self.path).begin(plan[-1].operation, plan[-1].wire)
        print("GREEN STUDIO_WHOLE_JOURNEY_RESERVES_COUNTING_CONNECTIVITY_AND_GENERATION")

    def test_refuses_overbudget_or_unreviewed_envelopes_before_provision(self):
        for planned in (
            [attempt(stage, count=1_000_000) for stage in SCHEMA],
            self.plan[:-1],
            [replace(self.plan[0], operation="count", stage="count"), *self.plan],
            [replace(self.plan[0], wire=self.plan[0].wire + b" "), *self.plan[1:]],
        ):
            with self.assertRaises(Denied):
                FixtureJourneyLedger(self.path).provision(planned)
            self.assertFalse(self.path.exists())
        self.assertEqual(quote(attempt("story", model="gpt-6.1-terra", count=300_000)), 1510240)
        print("GREEN STUDIO_WHOLE_JOURNEY_DENIES_UNKNOWN_OR_EXCESS_COST_BEFORE_DISPATCH")

    def test_tariffs_cover_long_context_and_hybrid_reservations(self):
        self.assertEqual(quote(attempt("story", count=300_000)), 151024)
        self.assertEqual(quote(attempt("story", count=271_000)), 136524)
        self.assertEqual(FixtureJourneyLedger(self.path).provision([
            attempt(stage, model="gpt-6.1-terra") if stage == "synthesis" else attempt(stage)
            for stage in SCHEMA
        ]), 232680)
        print("GREEN STUDIO_WHOLE_JOURNEY_CONSERVATIVE_LONG_CONTEXT_AND_HYBRID_TARIFFS")

    def test_racing_and_interrupted_attempts_are_held(self):
        ledger = FixtureJourneyLedger(self.path)
        ledger.provision(self.plan)
        first, second = self.plan[:2]
        def begin():
            try:
                FixtureJourneyLedger(self.path).begin(first.operation, first.wire)
                return True
            except Denied:
                return False
        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertEqual(list(pool.map(lambda _: begin(), range(2))).count(True), 1)
        with self.assertRaises(Denied):
            FixtureJourneyLedger(self.path).begin(second.operation, second.wire)
        with self.assertRaisesRegex(Denied, "billing outcome held"):
            FixtureJourneyLedger(self.path).finish_fixture(first.operation, None)
        with self.assertRaises(Denied):
            FixtureJourneyLedger(self.path).begin(first.operation, first.wire)
        with self.assertRaises(Denied):
            FixtureJourneyLedger(self.path).begin(second.operation, second.wire)
        print("GREEN STUDIO_WHOLE_JOURNEY_CONCURRENT_ADMISSION_AND_UNKNOWN_BILLING_FAIL_CLOSED")


    def test_process_interruption_after_reservation(self):
        FixtureJourneyLedger(self.path).provision(self.plan)
        first, next_attempt = self.plan[:2]
        command = """import os, sys
from complete_journey_admission import FixtureJourneyLedger
FixtureJourneyLedger(sys.argv[1]).begin(sys.argv[2], sys.stdin.buffer.read())
os._exit(79)
"""
        crash = subprocess.run([sys.executable, "-B", "-c", command, str(self.path), first.operation],
                               input=first.wire, capture_output=True, timeout=5)
        self.assertEqual(crash.returncode, 79, crash.stderr)
        for item in (first, next_attempt):
            with self.assertRaises(Denied):
                FixtureJourneyLedger(self.path).begin(item.operation, item.wire)
        print("GREEN STUDIO_WHOLE_JOURNEY_PROCESS_EXIT_PRESERVES_PENDING_RESERVATION")


if __name__ == "__main__":
    unittest.main(verbosity=2)
