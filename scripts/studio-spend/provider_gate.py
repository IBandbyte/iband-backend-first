"""Test-only provider admission control. The only destination is a local fixture."""
import http.client
import json
from contextlib import closing
from pathlib import Path
import sqlite3

MODEL = "fixture-byte-metered-v1"
MAX_TURNS = 3
MAX_POSTS = 15
MAX_INPUT_TOKENS = 4096
MAX_OUTPUT_TOKENS = 256
# Synthetic tariff in integer USD microdollars. The fixture bills one
# input token per UTF-8 request byte, including the complete envelope.
INPUT_RATE = 10
OUTPUT_RATE = 100
MAX_COST = 1_000_000


class Denied(RuntimeError):
    pass


class OutcomeUncertain(RuntimeError):
    pass


def initialize(path, *, ceiling=MAX_COST):
    # Provision one ledger explicitly. Opening a missing ledger fails closed.
    if type(ceiling) is not int or not 0 < ceiling <= MAX_COST:
        raise ValueError("invalid monetary ceiling")
    path = Path(path)
    with path.open("xb"):
        pass
    with closing(sqlite3.connect(path)) as db, db:
        db.executescript("""
            CREATE TABLE policy (ceiling INTEGER NOT NULL);
            CREATE TABLE dispatch (
                operation TEXT PRIMARY KEY,
                turn TEXT NOT NULL,
                reserved INTEGER NOT NULL,
                state TEXT NOT NULL CHECK(state IN ('pending', 'complete', 'uncertain'))
            );
        """)
        db.execute("INSERT INTO policy VALUES (?)", (ceiling,))
        db.execute("""
            CREATE TABLE envelope_review (
                operation TEXT PRIMARY KEY REFERENCES dispatch(operation),
                turn TEXT NOT NULL,
                request_class TEXT NOT NULL,
                input_bound INTEGER NOT NULL,
                output_bound INTEGER NOT NULL,
                fixture_sha256 TEXT NOT NULL,
                reviewed_sha256 TEXT NOT NULL,
                UNIQUE(turn, request_class)
            )
        """)


class FixtureGate:
    def __init__(self, path, port, *, timeout=2):
        if type(port) is not int or not 1 <= port <= 65535:
            raise ValueError("invalid fixture port")
        self.ledger = Path(path).resolve().as_uri() + "?mode=rw"
        self.port = port
        self.timeout = timeout

    def dispatch(self, turn, operation, model, prompt, output_tokens):
        if not all(isinstance(v, str) and v.strip() for v in (turn, operation)):
            raise Denied("missing turn or operation identity")
        if model != MODEL or not isinstance(prompt, str):
            raise Denied("unapproved fixture model or invalid input")
        if type(output_tokens) is not int or not 1 <= output_tokens <= MAX_OUTPUT_TOKENS:
            raise Denied("output token limit")
        body = json.dumps(
            {"model": model, "input": prompt, "max_output_tokens": output_tokens},
            ensure_ascii=True, separators=(",", ":"),
        ).encode("ascii")
        if len(body) > MAX_INPUT_TOKENS:
            raise Denied("input token limit")
        self.admit(turn, operation, len(body) * INPUT_RATE + output_tokens * OUTPUT_RATE)

        try:
            # Direct IPv4 loopback, no ambient proxy, redirect, or retry.
            with closing(http.client.HTTPConnection("127.0.0.1", self.port,
                                                       timeout=self.timeout)) as client:
                client.request("POST", "/responses", body,
                               {"Content-Type": "application/json"})
                response = client.getresponse()
                raw = response.read(65537)
                if response.status != 200 or len(raw) > 65536:
                    raise ValueError("fixture response rejected")
                result = json.loads(raw)
                used = result["output_tokens"]
                if (result["model"] != model or result["input_tokens"] != len(body)
                        or type(used) is not int or not 0 <= used <= output_tokens):
                    raise ValueError("fixture metering contract violated")
        except Exception as error:
            # If this write fails, the persisted pending state still holds the gate.
            self._finish(operation, "uncertain")
            raise OutcomeUncertain("provider outcome uncertain") from error
        self._finish(operation, "complete")
        return result

    def admit(self, turn, operation, reserve, *, envelope=None):
        if not all(isinstance(value, str) and 0 < len(value) <= 256 for value in (turn, operation)):
            raise Denied("missing or invalid operation identity")
        if type(reserve) is not int or reserve <= 0:
            raise Denied("invalid reservation")
        with closing(sqlite3.connect(self.ledger, uri=True)) as db, db:
            db.execute("PRAGMA synchronous = FULL")
            db.execute("BEGIN IMMEDIATE")
            if db.execute("SELECT 1 FROM dispatch WHERE state <> 'complete'").fetchone():
                raise Denied("dispatch pending or outcome uncertain")
            if db.execute("SELECT 1 FROM dispatch WHERE operation = ?", (operation,)).fetchone():
                raise Denied("operation already dispatched")
            if envelope is not None and db.execute(
                "SELECT 1 FROM envelope_review WHERE turn = ? AND request_class = ?", (turn, envelope[0])
            ).fetchone():
                raise Denied("reviewed request class already dispatched for execution")
            posts, total = db.execute(
                "SELECT count(*), coalesce(sum(reserved), 0) FROM dispatch"
            ).fetchone()
            if posts >= MAX_POSTS:
                raise Denied("request ceiling")
            turns = {row[0] for row in db.execute("SELECT DISTINCT turn FROM dispatch")}
            if turn not in turns and len(turns) >= MAX_TURNS:
                raise Denied("creator turn ceiling")
            (ceiling,) = db.execute("SELECT ceiling FROM policy").fetchone()
            if type(ceiling) is not int or not 0 < ceiling <= MAX_COST:
                raise Denied("invalid durable monetary ceiling")
            if total + reserve > ceiling:
                raise Denied("monetary ceiling")
            db.execute("INSERT INTO dispatch VALUES (?, ?, ?, 'pending')",
                       (operation, turn, reserve))
            if envelope is not None:
                db.execute("INSERT INTO envelope_review VALUES (?, ?, ?, ?, ?, ?, ?)",
                           (operation, turn, *envelope))


    def _finish(self, operation, state):
        with closing(sqlite3.connect(self.ledger, uri=True)) as db, db:
            db.execute("PRAGMA synchronous = FULL")
            updated = db.execute(
                "UPDATE dispatch SET state = ? WHERE operation = ? AND state = 'pending'",
                (state, operation),
            )
            if updated.rowcount != 1:
                raise OutcomeUncertain("durable dispatch state missing")
