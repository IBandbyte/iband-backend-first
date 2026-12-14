"""Whole-journey authority for six synthetic count/generation pairs."""
from contextlib import contextmanager
from dataclasses import dataclass
from hashlib import sha256
import json
import secrets

from complete_journey_admission import STAGES, micros
from isolated_responses_authority import _read_synthetic_credential
from ledger_replay_guard import (
    create_private_database, create_witness, identity, private_path, require_identity,
    state_digest, transaction, witness_mutation,
)
from model_financial_authority import INPUT_RATE, MODEL, OUTPUT_RATE, STANDARD_TIER, _review_wire
from provider_gate import Denied, MAX_COST, MAX_POSTS, MAX_TURNS
from routed_fixture_journey_broker import RoutedFixtureJourneyBroker

CONTEXT_LIMIT = 400_000
OUTPUT_LIMIT = 128_000
CREATOR_TURNS = 1
JOURNEY_STAGES = ("connectivity", *STAGES)
COUNT_FIELDS = ("model", "instructions", "input", "text", "truncation")
DEPENDENCIES = {
    "connectivity": (),
    "semantic": (),
    "story": ("semantic",),
    "character": ("semantic",),
    "continuity": ("semantic",),
    "synthesis": ("semantic", "story", "character", "continuity"),
}


def _wire(value):
    try:
        return json.dumps(value, ensure_ascii=True, allow_nan=False, separators=(",", ":"))
    except (ValueError, RecursionError, TypeError):
        raise Denied("invalid synthetic JSON payload") from None


def _digest(wire):
    return sha256(wire.encode("utf-8")).hexdigest()


def _state(db):
    return state_digest(db, "SELECT * FROM journey", "SELECT * FROM stages ORDER BY position")


@dataclass(frozen=True)
class StagePlan:
    stage: str
    template: bytes
    max_input: int
    max_count_fee: int


@dataclass(frozen=True)
class CountedAnchor:
    binding: str
    device: int
    inode: int
    witness_device: int
    witness_inode: int


def _reserve(plans, ceiling):
    plans = tuple(plans)
    if (tuple(plan.stage for plan in plans if type(plan) is StagePlan) != JOURNEY_STAGES
            or len(plans) != len(JOURNEY_STAGES) or len(plans) * 2 > MAX_POSTS
            or CREATOR_TURNS > MAX_TURNS or type(ceiling) is not int or not 1 <= ceiling <= MAX_COST):
        raise Denied("exactly one complete counted creator turn required")
    rows = []
    for plan in plans:
        body, schema = _review_wire(plan.template, allow_messages=True)
        output = body["max_output_tokens"]
        if schema != ("semantic" if plan.stage == "connectivity" else plan.stage):
            raise Denied("schema does not match reserved stage")
        if (type(plan.max_input) is not int or not 1 <= plan.max_input <= CONTEXT_LIMIT - output
                or not 1 <= output <= OUTPUT_LIMIT):
            raise Denied("context or output limit exceeded")
        if type(plan.max_count_fee) is not int or not 1 <= plan.max_count_fee <= MAX_COST:
            raise Denied("explicit positive synthetic counting fee ceiling required")
        generation = micros(plan.max_input, output, INPUT_RATE, OUTPUT_RATE)
        rows.append((plan.stage, _wire(body), plan.max_input, output, plan.max_count_fee, generation))
    total = sum(row[-2] + row[-1] for row in rows)
    if total > ceiling:
        raise Denied("complete journey exceeds monetary ceiling including counting")
    return total, rows


class CountedJourneyLedger:
    """One turn, no renewal or recovery of uncertain attempts, and no live mode."""

    _application = False

    @staticmethod
    def _prepare_witness(path, witness):
        witness = private_path(witness)
        if path.parent == witness.parent:
            raise Denied("separate private replay witness required")
        return witness

    _create_witness = staticmethod(create_witness)
    @staticmethod
    def _witness_mutation(*args):
        return witness_mutation(*args)

    def __init__(self, path, witness, anchor):
        self.path = private_path(path)
        self.witness = self._prepare_witness(self.path, witness)
        if type(anchor) is not CountedAnchor:
            raise Denied("trusted replay witness anchor required")
        self.anchor = anchor
        self._ledger_id = (anchor.device, anchor.inode)
        self._witness_id = (anchor.witness_device, anchor.witness_inode)

    @classmethod
    def create(cls, path, witness, plans, *, ceiling=MAX_COST):
        total, rows = _reserve(plans, ceiling)
        path = private_path(path)
        witness = cls._prepare_witness(path, witness)
        create_private_database(path)
        ledger_id = identity(path)
        binding = secrets.token_hex(32)
        with transaction(path) as db:
            db.execute("""CREATE TABLE journey (
                binding TEXT, reserve INTEGER, ceiling INTEGER, post_attempts INTEGER, creator_turns INTEGER,
                application INTEGER NOT NULL)""")
            db.execute("INSERT INTO journey VALUES (?,?,?,?,?,?)",
                       (binding, total, ceiling, len(rows) * 2, CREATOR_TURNS, cls._application))
            db.execute("""CREATE TABLE stages (
                position INTEGER PRIMARY KEY, stage TEXT UNIQUE NOT NULL, template TEXT NOT NULL,
                max_input INTEGER, max_output INTEGER, count_reserve INTEGER, generation_reserve INTEGER,
                phase TEXT, count_wire TEXT, generation_wire TEXT, counted_input INTEGER,
                count_charge INTEGER, generation_charge INTEGER,
                input_seen INTEGER, output_seen INTEGER, reasoning_seen INTEGER, result TEXT,
                application_operation TEXT UNIQUE, application_execution TEXT)""")
            db.executemany("""INSERT INTO stages
                (position,stage,template,max_input,max_output,count_reserve,generation_reserve,phase)
                VALUES (?,?,?,?,?,?,?,'unsealed')""", [(i, *row) for i, row in enumerate(rows)])
            witness_id = cls._create_witness(witness, binding, _state(db))
            require_identity(path, ledger_id)
        return total, CountedAnchor(binding, *ledger_id, *witness_id)

    @contextmanager
    def _transaction(self):
        require_identity(self.path, self._ledger_id)
        with transaction(self.path) as db:
            require_identity(self.path, self._ledger_id)
            expected = db.execute("SELECT binding, application FROM journey").fetchall()
            if expected != [(self.anchor.binding, self._application)]:
                raise Denied("untrusted counted journey identity")
            with self._witness_mutation(self.witness, self._witness_id, self.anchor.binding, lambda: _state(db)):
                yield db
                require_identity(self.path, self._ledger_id)

    def verify_identity(self):
        with self._transaction():
            pass

    @staticmethod
    def _next(db):
        row = db.execute("""SELECT stage,phase,template,count_wire,generation_wire,max_input,max_output,
                            count_reserve,generation_reserve,counted_input FROM stages
                            WHERE phase!='complete' ORDER BY position LIMIT 1""").fetchone()
        if row is None:
            raise Denied("complete journey already used")
        return row

    def _operation(self, stage, kind):
        return f"{self.anchor.binding}.{stage}.{kind}"

    def next_request(self):
        """Seal the next verified dependency projection and return its exact command."""
        with self._transaction() as db:
            stage, phase, template, counting, generation, *_ = self._next(db)
            if phase == "unsealed":
                if self._application:
                    raise Denied("exact application wire not sealed")
                body = json.loads(template)
                dependencies = DEPENDENCIES[stage]
                if dependencies:
                    completed = dict(db.execute("SELECT stage,result FROM stages WHERE phase='complete'"))
                    outputs = {key: json.loads(completed[key]) for key in dependencies}
                    base = body["input"]
                    messages = [{"role": "user", "content": base}] if isinstance(base, str) else base
                    body["input"] = [*messages, {"role": "user", "content": _wire({"stage_outputs": outputs})}]
                generation = _wire(body)
                _review_wire(generation.encode("ascii"), allow_messages=True)
                counting = _wire({key: body[key] for key in COUNT_FIELDS})
                db.execute("""UPDATE stages SET phase='sealed',count_wire=?,generation_wire=?
                              WHERE stage=?""", (counting, generation, stage))
                phase = "sealed"
            if phase == "sealed":
                return {"operation": self._operation(stage, "count"), "wire": counting}
            if phase == "counted":
                return {"operation": self._operation(stage, "generation"), "wire": generation}
            raise Denied("prior POST outcome held")

    def begin_dispatch(self, operation, wire):
        with self._transaction() as db:
            stage, phase, _, counting, generation, _, _, count_reserve, gen_reserve, _ = self._next(db)
            if phase == "sealed":
                kind, approved, reserved = "count", counting, count_reserve
            elif phase == "counted":
                kind, approved, reserved = "generation", generation, gen_reserve
            else:
                raise Denied("stage not sealed or prior POST outcome held")
            if operation != self._operation(stage, kind) or wire != approved.encode("utf-8"):
                raise Denied("POST differs from immutable reviewed operation or exact wire")
            db.execute("UPDATE stages SET phase=? WHERE stage=?", (kind + "_pending", stage))
            return reserved, kind

    def finish_fixture(self, operation, receipt):
        with self._transaction() as db:
            stage, phase, _, counting, generation, bound, output, fee, reserve, counted = self._next(db)
            if phase not in ("count_pending", "generation_pending"):
                raise Denied("no reserved POST awaiting outcome")
            kind = phase.removesuffix("_pending")
            if operation != self._operation(stage, kind):
                raise Denied("settlement operation mismatch")
            if kind == "count":
                update = _count_settlement(receipt, operation, counting, generation, bound, fee)
            else:
                update = _generation_settlement(receipt, operation, generation, counted, output, reserve)
            if update is None:
                db.execute("UPDATE stages SET phase='uncertain' WHERE stage=?", (stage,))
            elif kind == "count":
                db.execute("""UPDATE stages SET phase='counted',counted_input=?,count_charge=?
                              WHERE stage=?""", (*update, stage))
            else:
                db.execute("""UPDATE stages SET phase='complete',input_seen=?,output_seen=?,
                              reasoning_seen=?,generation_charge=?,result=? WHERE stage=?""",
                           (*update, stage))
        if update is None:
            raise Denied("fixture receipt invalid or missing; outcome held")


def _count_settlement(receipt, operation, counting, generation, bound, fee):
    # These identity and charge fields are synthetic fixture attestations.
    if (isinstance(receipt, dict) and receipt.keys() ==
            {"operation", "sha256", "generation_sha256", "model", "response", "charge"}
            and receipt["operation"] == operation and receipt["model"] == MODEL
            and receipt["sha256"] == _digest(counting)
            and receipt["generation_sha256"] == _digest(generation)
            and type(receipt["charge"]) is int and 0 <= receipt["charge"] <= fee):
        body = receipt["response"]
        if (isinstance(body, dict) and body.keys() == {"object", "input_tokens"}
                and body["object"] == "response.input_tokens"
                and type(body["input_tokens"]) is int and 1 <= body["input_tokens"] <= bound):
            return body["input_tokens"], receipt["charge"]
    return None


def _generation_settlement(receipt, operation, wire, counted, limit, reserve):
    quantities = ("input", "output", "reasoning", "charge")
    if (isinstance(receipt, dict) and receipt.keys() ==
            {"operation", "sha256", "model", "service_tier", "result", *quantities}
            and receipt["operation"] == operation and receipt["sha256"] == _digest(wire)
            and receipt["model"] == MODEL and receipt["service_tier"] == STANDARD_TIER
            and all(type(receipt[key]) is int for key in quantities)
            and receipt["input"] == counted
            and 0 <= receipt["reasoning"] <= receipt["output"] <= limit
            and receipt["charge"] == micros(counted, receipt["output"], INPUT_RATE, OUTPUT_RATE)
            and receipt["charge"] <= reserve and isinstance(receipt["result"], dict)):
        try:
            result = _wire(receipt["result"])
        except Denied:
            return None
        return (*(receipt[key] for key in quantities), result)
    return None


class CountedSyntheticBroker(RoutedFixtureJourneyBroker):
    def __init__(self, ledger, address, port, *, credential_file, fixture_ca, timeout=2):
        ledger.verify_identity()
        super().__init__(ledger.path, address, port, _read_synthetic_credential(credential_file),
                         fixture_ca=fixture_ca, timeout=timeout)
        self.ledger = ledger

    def next_request(self):
        return self.ledger.next_request()
