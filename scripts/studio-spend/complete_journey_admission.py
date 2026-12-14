"""Whole-journey budget ledger. Fixture proofs only. No provider transport."""
from contextlib import closing, contextmanager
from dataclasses import dataclass
from hashlib import sha256
import json
import os
from pathlib import Path
import sqlite3

from provider_gate import Denied, MAX_COST, MAX_POSTS, MAX_TURNS
from structured_envelope_review import SCHEMAS, unique_object

STAGES = ("semantic", "story", "character", "continuity", "synthesis")
# Times 1000, in microdollars per token. Use the maximum reviewed cache-write
# rate rather than assuming cache hits. Nonregional Standard only.
TARIFF = {
    "gpt-6-luna": ((250, 500), (500, 1000)),
    "gpt-6.1-terra": ((2500, 5000), (5000, 10000)),
}


@dataclass(frozen=True)
class FixtureBound:
    wire_sha256: str
    model: str
    max_input: int


@dataclass(frozen=True)
class FixtureAttempt:
    operation: str
    turn: str
    stage: str
    wire: bytes
    bound: FixtureBound
    count_fee: int | None = None


def rates(model, bound):
    standard, long_context = TARIFF[model]
    return long_context if bound > 272_000 else standard


def fixed_fields_digest(wire):
    body = json.loads(wire)
    del body["input"]
    return sha256(json.dumps(body, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def micros(input_tokens, output_tokens, rate_in, rate_out):
    return (input_tokens * rate_in + output_tokens * rate_out + 999) // 1000


def quote(attempt):
    if not isinstance(attempt.bound, FixtureBound):
        raise Denied("missing bound authority")
    if type(attempt.wire) is not bytes or not 1 <= len(attempt.wire) <= 256_000:
        raise Denied("wire size outside fixture review")
    if sha256(attempt.wire).hexdigest() != attempt.bound.wire_sha256:
        raise Denied("exact wire digest differs")
    def reject_constant(_value):
        raise Denied("non-JSON constant")

    try:
        body = json.loads(attempt.wire.decode("utf-8"), object_pairs_hook=unique_object,
                          parse_constant=reject_constant)
    except (ValueError, UnicodeError, RecursionError) as error:
        raise Denied("invalid request envelope") from error
    fields = {"model", "instructions", "input", "text", "max_output_tokens", "truncation", "store", "service_tier"}
    if not isinstance(body, dict) or body.keys() != fields:
        raise Denied("unreviewed request fields")
    model = body["model"]
    if not isinstance(model, str) or model not in TARIFF or model != attempt.bound.model:
        raise Denied("unreviewed model")
    if body["service_tier"] != "default" or body["truncation"] != "disabled" or body["store"] is not False:
        raise Denied("unreviewed processing mode")
    if not all(isinstance(body[key], str) and body[key] for key in ("instructions", "input")):
        raise Denied("complete text input required")
    output = body["max_output_tokens"]
    bound = attempt.bound.max_input
    if (type(output) is not int or not 16 <= output <= 128_000
            or type(bound) is not int or not 1 <= bound <= 1_050_000
            or bound + output > 1_050_000):
        raise Denied("unreviewed token bounds")
    text = body["text"]
    if not isinstance(text, dict) or text.keys() != {"format"} or not isinstance(text["format"], dict):
        raise Denied("unreviewed text settings")
    fmt = text["format"]
    if (fmt.keys() != {"type", "strict", "name", "schema"} or fmt["type"] != "json_schema"
            or fmt["strict"] is not True or not isinstance(fmt["name"], str)
            or not isinstance(fmt["schema"], dict) or not fmt["schema"]):
        raise Denied("strict structured schema required")
    schema_stage = SCHEMAS.get(fmt["name"])
    if schema_stage not in STAGES:
        raise Denied("unreviewed schema class")
    if attempt.stage == "count":
        if type(attempt.count_fee) is not int or not 0 <= attempt.count_fee <= MAX_COST:
            raise Denied("count endpoint pricing unknown")
        return attempt.count_fee
    if attempt.count_fee is not None or schema_stage != ("semantic" if attempt.stage == "connectivity" else attempt.stage):
        raise Denied("schema and requested stage differ")
    # Reasoning is included inside max_output_tokens; round reservations up.
    return micros(bound, output, *rates(model, bound + output))


class FixtureJourneyLedger:
    """One explicitly provisioned plan. No socket path or live mode exists."""

    _application_id = 0
    _quote = staticmethod(quote)
    _rates = staticmethod(rates)

    def __init__(self, path):
        self.path = Path(path)
        self.uri = self.path.resolve().as_uri() + "?mode=rw"

    @contextmanager
    def _transaction(self):
        with closing(sqlite3.connect(self.uri, uri=True)) as db, db:
            db.execute("PRAGMA synchronous=FULL")
            db.execute("BEGIN IMMEDIATE")
            if db.execute("PRAGMA application_id").fetchone() != (self._application_id,):
                raise Denied("ledger belongs to a different authority")
            yield db

    def provision(self, attempts, ceiling=MAX_COST, *, deferred=False):
        if type(ceiling) is not int or not 1 <= ceiling <= MAX_COST:
            raise Denied("invalid ceiling")
        attempts = tuple(attempts)
        if not 1 <= len(attempts) <= MAX_POSTS or any(
            not all(isinstance(value, str) and 0 < len(value) <= 256 for value in (a.operation, a.turn))
            for a in attempts
        ) or len({a.operation for a in attempts}) != len(attempts):
            raise Denied("invalid attempt plan")
        generation = [a for a in attempts if a.stage != "count"]
        if not generation or generation[0].stage != "connectivity" or any(
            a.stage == "connectivity" for a in generation[1:]
        ):
            raise Denied("exactly one initial connectivity request required")
        trips = {}
        for attempt in generation[1:]:
            trips.setdefault(attempt.turn, []).append(attempt.stage)
        if (not 1 <= len(trips) <= MAX_TURNS or generation[0].turn in trips
                or any(tuple(stages) != STAGES for stages in trips.values())):
            raise Denied("incomplete or excessive creator turns")
        counts = set()
        for i, attempt in enumerate(attempts):
            if attempt.stage != "count":
                continue
            digest = attempt.bound.wire_sha256
            if (digest in counts or i + 1 == len(attempts) or attempts[i+1].stage == "count"
                    or attempts[i+1].wire != attempt.wire or attempts[i+1].turn != attempt.turn
                    or attempts[i+1].bound != attempt.bound):
                raise Denied("unbound or duplicate token count")
            counts.add(digest)
        costs = [self._quote(attempt) for attempt in attempts]
        if sum(costs) > ceiling:
            raise Denied("complete journey exceeds monetary ceiling")
        try:
            os.close(os.open(self.path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600))
        except FileExistsError:
            raise Denied("ledger already provisioned") from None
        with closing(sqlite3.connect(self.uri, uri=True)) as db, db:
            db.execute("PRAGMA synchronous=FULL")
            db.execute("BEGIN IMMEDIATE")
            db.execute(f"PRAGMA application_id={self._application_id}")
            db.execute("""CREATE TABLE attempts (
                position INTEGER PRIMARY KEY, operation TEXT UNIQUE NOT NULL,
                digest TEXT NOT NULL, reserve INTEGER NOT NULL,
                phase TEXT NOT NULL CHECK(phase IN ('ready','pending','complete','uncertain')),
                charge INTEGER, stage TEXT NOT NULL, max_input INTEGER NOT NULL,
                max_output INTEGER NOT NULL, rate_in INTEGER NOT NULL, rate_out INTEGER NOT NULL,
                input_seen INTEGER, output_seen INTEGER, reasoning_seen INTEGER,
                fixed_fields TEXT)""")
            for i, (a, cost) in enumerate(zip(attempts, costs)):
                bound = a.bound.max_input
                output = json.loads(a.wire)["max_output_tokens"]
                db.execute("INSERT INTO attempts VALUES (?, ?, ?, ?, 'ready', NULL, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?)",
                           (i, a.operation, "" if deferred else a.bound.wire_sha256, cost, a.stage, bound, output,
                            *self._rates(a.bound.model, bound + output), fixed_fields_digest(a.wire) if deferred else None))
        return sum(costs)

    def seal_fixture(self, inference):
        """Bind the next stage's actual bytes without changing its reserved limits."""
        cost = self._quote(inference)
        if inference.stage == "count":
            raise Denied("seal requires a generation envelope")
        digest = inference.bound.wire_sha256
        with self._transaction() as db:
            rows = db.execute("""SELECT position,operation,digest,phase,stage,max_input,reserve,fixed_fields
                                 FROM attempts WHERE phase!='complete' ORDER BY position LIMIT 2""").fetchall()
            if rows and rows[0][4] != "count":
                rows = rows[:1]
            expected = (inference.stage, inference.bound.max_input)
            fixed = fixed_fields_digest(inference.wire)
            if (not rows or rows[-1][1] != inference.operation or rows[-1][4:6] != expected
                    or rows[-1][6] != cost or any(
                        row[2] != "" or row[3] != "ready" or row[5] != expected[1] or row[7] != fixed
                        for row in rows)):
                raise Denied("stage unavailable or envelope differs from reserved limits")
            db.executemany("UPDATE attempts SET digest=? WHERE position=?", [(digest, row[0]) for row in rows])

    def begin(self, operation, wire):
        return self.begin_dispatch(operation, wire)[0]

    def begin_dispatch(self, operation, wire):
        if type(wire) is not bytes or not 1 <= len(wire) <= 256_000:
            raise Denied("wire outside fixed fixture bounds")
        with self._transaction() as db:
            row = db.execute("""SELECT operation,digest,reserve,phase,stage FROM attempts
                                WHERE phase!='complete' ORDER BY position LIMIT 1""").fetchone()
            if row is None or row[3] != "ready" or (operation,sha256(wire).hexdigest()) != row[:2]:
                raise Denied("attempt unavailable, unreviewed or prior outcome held")
            db.execute("UPDATE attempts SET phase='pending' WHERE operation=?", (operation,))
            return row[2], row[4]

    def finish_fixture(self, operation, receipt):
        """Accept only the trusted fixture's reconciled receipt; unknown is held."""
        with self._transaction() as db:
            row = db.execute("""SELECT digest,reserve,stage,max_input,max_output,rate_in,rate_out
                                FROM attempts WHERE operation=? AND phase='pending'""",
                             (operation,)).fetchone()
            if row is None:
                raise Denied("no outstanding attempt")
            digest, reserve, stage, max_input, max_output, rate_in, rate_out = row
            quantities = ("input", "output", "reasoning", "charge")
            valid = (isinstance(receipt, dict) and receipt.keys() == {"operation", "sha256", *quantities}
                     and receipt["operation"] == operation and receipt["sha256"] == digest
                     and all(type(receipt[key]) is int for key in quantities)
                     and 0 <= receipt["input"] <= max_input
                     and 0 <= receipt["reasoning"] <= receipt["output"] <= max_output
                     and 0 <= receipt["charge"] <= reserve)
            if valid and stage == "count":
                valid = receipt["output"] == 0 and receipt["charge"] == reserve
            elif valid:
                valid = receipt["charge"] == micros(receipt["input"], receipt["output"], rate_in, rate_out)
            db.execute("""UPDATE attempts SET phase=?,input_seen=?,output_seen=?,
                          reasoning_seen=?,charge=? WHERE operation=?""",
                       ("complete" if valid else "uncertain",
                        *(tuple(receipt[key] for key in quantities) if valid else (None,) * 4),
                        operation))
        if not valid:
            raise Denied("billing outcome held")
