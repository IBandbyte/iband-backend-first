"""Local fixture adapter for the recovered durable ledger."""
import json
import sys

from provider_gate import Denied, FixtureGate, initialize
from structured_envelope_review import parse_envelope, RESERVE_MICRODOLLARS

action, ledger = sys.argv[1:]
try:
    if action == "initialize":
        initialize(ledger, **json.load(sys.stdin))
    else:
        gate = FixtureGate(ledger, 1)
        args = json.load(sys.stdin)
        if action == "admit":
            gate.admit(**args)
        elif action == "admit_reviewed_fixture":
            turn, operation = args["turn"], args["operation"]
            envelope = parse_envelope(args["wire"], turn, operation)
            gate.admit(turn, operation, RESERVE_MICRODOLLARS, envelope=envelope)
        elif action == "inspect_reviewed_fixture":
            import sqlite3
            from contextlib import closing
            with closing(sqlite3.connect(gate.ledger, uri=True)) as db:
                db.row_factory = sqlite3.Row
                rows = db.execute("""SELECT e.*, d.reserved, d.state
                                     FROM envelope_review e JOIN dispatch d USING(operation)
                                     ORDER BY d.rowid""")
                print(json.dumps([dict(row) for row in rows]))
        elif action == "finish":
            if args["state"] not in {"complete", "uncertain"}:
                raise ValueError("invalid terminal state")
            gate._finish(**args)
        else:
            raise ValueError("unknown action")
except Denied as error:
    print(str(error))
    sys.exit(3)
