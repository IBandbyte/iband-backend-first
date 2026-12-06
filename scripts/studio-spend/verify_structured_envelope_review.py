"""Exercise the exact-byte quote without provider or credential access."""
import hashlib
import json
import sqlite3
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from provider_gate import Denied, FixtureGate, initialize
from structured_envelope_review import parse_envelope, RESERVE_MICRODOLLARS, SNAPSHOT


class StructuredEnvelopeReview(unittest.TestCase):
    def setUp(self):
        self.payload = {"model": "gpt-isolated", "instructions": "Keep all instructions.",
                        "input": '{"history":["Épisode I","Next scene"],"film":{"title":"Bioluminescence"}}',
                        "max_output_tokens": 1024,
                        "text": {"format": {"type": "json_schema", "name": "movie_journey_intelligence",
                                            "strict": True, "schema": {"type": "object", "properties": {}}}}}

    def test_binds_all_billable_content(self):
        wire = json.dumps(self.payload, ensure_ascii=False)
        kind, context, output, source, priced = parse_envelope(wire, "turn", "op")
        self.assertEqual((kind, context, output), ("semantic", 400000, 1024))
        self.assertEqual(hashlib.sha256(wire.encode("utf8")).hexdigest(), source)
        exact_proposal = dict(self.payload, model=SNAPSHOT, service_tier="default",
                              store=False, truncation="disabled")
        expected = json.dumps(exact_proposal, ensure_ascii=True, separators=(",", ":")).encode("ascii")
        self.assertEqual(hashlib.sha256(expected).hexdigest(), priced)
        for field in ("instructions", "input", "text"):
            modified = json.loads(wire)
            if field == "text":
                modified["text"]["format"]["schema"]["description"] = "Different schema"
            else:
                modified[field] += " "
            self.assertNotEqual(priced, parse_envelope(json.dumps(modified), "turn", "op")[-1])
        print("GREEN STUDIO_STRUCTURED_QUOTE_BINDS_FULL_INSTRUCTIONS_CONTEXT_AND_SCHEMA")

    def test_deny_ambiguous_or_unpriced_transport(self):
        wire = json.dumps(self.payload)
        for trial in [wire.replace('"model":', '"model":"gpt-isolated","model":', 1),
                      json.dumps(dict(self.payload, tools=[])),
                      json.dumps(dict(self.payload, max_output_tokens=1025)),
                      json.dumps(dict(self.payload, truncation="auto")),
                      json.dumps(dict(self.payload, model=SNAPSHOT))]:
            with self.assertRaises(Denied):
                parse_envelope(trial, "turn", "op")
        with self.assertRaises(Denied):
            parse_envelope(wire, "acceptance-connectivity", "op")
        print("GREEN STUDIO_STRUCTURED_QUOTE_DENIES_UNREVIEWED_WIRE_FIELDS")

    def test_preserves_budget_and_stage_identity_after_restart(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "review.sqlite"
            initialize(path)
            probe = "acceptance-connectivity"
            review = parse_envelope(json.dumps(self.payload), probe, probe)
            FixtureGate(path, 1).admit(probe, probe, RESERVE_MICRODOLLARS, envelope=review)
            FixtureGate(path, 1)._finish(probe, "complete")
            for index, schema in enumerate(["movie_journey_intelligence", "movie_mentor_story_contribution",
                                           "movie_mentor_character_contribution", "movie_mentor_continuity_contribution",
                                           "movie_mentor_synthesis"]):
                self.payload["text"]["format"]["name"] = schema
                op = str(index)
                review = parse_envelope(json.dumps(self.payload), "turn", op)
                FixtureGate(path, 1).admit("turn", op, RESERVE_MICRODOLLARS, envelope=review)
                FixtureGate(path, 1)._finish(op, "complete")
                with self.assertRaisesRegex(Denied, "request class already dispatched"):
                    FixtureGate(path, 1).admit("turn", "different-operation", RESERVE_MICRODOLLARS, envelope=review)
            with sqlite3.connect(path) as db:
                self.assertEqual(db.execute("SELECT sum(reserved) FROM dispatch").fetchone()[0], 487680)
                self.assertEqual(db.execute("SELECT count(*) FROM envelope_review").fetchone()[0], 6)
        print("GREEN STUDIO_STRUCTURED_RESERVATION_DENIES_RETRY_UNDER_NEW_OPERATION_ID")


if __name__ == "__main__":
    unittest.main(verbosity=2)
