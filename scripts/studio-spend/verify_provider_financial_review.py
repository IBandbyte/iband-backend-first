"""Offline tests. There is no credential, HTTP call, or provider adapter."""
import sqlite3
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from provider_gate import Denied, FixtureGate, OutcomeUncertain, initialize
from provider_financial_review import REVIEW_MODEL, review_journey, worst_case_microdollars


class FinancialReview(unittest.TestCase):
    body = dict(model=REVIEW_MODEL, input="text only", instructions="fixture",
                max_output_tokens=1024, service_tier="default", store=False, truncation="disabled")

    def test_cost_fails_closed_for_complete_acceptance(self):
        self.assertEqual(worst_case_microdollars("synthesis", self.body), 304608)
        self.assertEqual(review_journey(["connectivity", "semantic", "story"], self.body), 913824)
        full_turn = ["connectivity", "semantic", "story", "character", "continuity", "synthesis"]
        with self.assertRaisesRegex(Denied, "cost exceeds"):
            review_journey(full_turn, self.body)
        with self.assertRaisesRegex(Denied, "attempt count"):
            review_journey(full_turn + ["semantic"] * 10, self.body)
        with self.assertRaisesRegex(Denied, "cost exceeds"):
            review_journey(["connectivity"], self.body, ceiling=300000)
        print("GREEN STUDIO_PROVIDER_REVIEW_DENIES_UNPROVEN_FULL_JOURNEY_COST")

    def test_disallow_unpriced_classes_and_request_options(self):
        for body in ({**self.body, "model": "gpt-5.4-mini"},
                     {**self.body, "max_output_tokens": True},
                     {**self.body, "max_output_tokens": 1025},
                     {**self.body, "max_output_tokens": None},
                     {**self.body, "tools": []}, {**self.body, "store": True},
                     {**self.body, "service_tier": "priority"},
                     {**self.body, "input": [{"type": "input_image"}]}):
            with self.assertRaises(Denied):
                worst_case_microdollars("semantic", body)
        with self.assertRaises(Denied):
            worst_case_microdollars("count-input-tokens", self.body)
        print("GREEN STUDIO_PROVIDER_REVIEW_SNAPSHOT_TEXT_ONLY_OUTPUT_BOUND")

    def test_integer_quote_through_durable_ledger_without_dispatch(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "review.sqlite"
            initialize(path)
            quote = worst_case_microdollars("connectivity", self.body)
            with self.assertRaises(sqlite3.OperationalError):
                FixtureGate(path.with_suffix(".missing"), 1).admit("probe", "absent", quote)
            for index in range(3):
                operation = str(index)
                FixtureGate(path, 1).admit("turn", operation, quote)
                with self.assertRaises(Denied):
                    FixtureGate(path, 1).admit("turn", "pending", quote)
                FixtureGate(path, 1)._finish(operation, "complete")
                with self.assertRaises(OutcomeUncertain):
                    FixtureGate(path, 1)._finish(operation, "complete")
                with self.assertRaises(Denied):
                    FixtureGate(path, 1).admit("turn", operation, quote)
            with self.assertRaisesRegex(Denied, "monetary ceiling"):
                FixtureGate(path, 1).admit("turn", "fourth", quote)
        print("GREEN STUDIO_PROVIDER_REVIEW_DURABLE_RESERVATION_AND_SETTLEMENT_ONCE")


if __name__ == "__main__":
    unittest.main(verbosity=2)
