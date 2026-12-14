"""Accept exact Movie Mentor envelopes only within the pre-reserved fixture plan."""
import json
import re

from counted_journey_authority import COUNT_FIELDS, CountedJourneyLedger, _wire
from model_financial_authority import _review_wire
from provider_gate import Denied

APP_PREFIXES = (r"provider-call-[0-9a-f-]{36}", r"inference-execution-[0-9a-f-]{36}")


class ApplicationCountedLedger(CountedJourneyLedger):
    _application = True

    def seal_application(self, operation, execution, wire):
        body, schema = _review_wire(wire)
        with self._transaction() as db:
            stage, phase, template, _, _, bound, *_ = self._next(db)
            if phase != "unsealed":
                raise Denied("application stage already admitted or prior outcome held")
            connectivity = stage == "connectivity"
            if connectivity:
                valid_identity = operation == execution == "acceptance-connectivity"
            else:
                valid_identity = all(type(value) is str and re.fullmatch(pattern, value)
                                     for pattern, value in zip(APP_PREFIXES, (operation, execution)))
                current = db.execute("SELECT DISTINCT application_execution FROM stages WHERE "
                                     "position>0 AND application_execution IS NOT NULL").fetchall()
                valid_identity = valid_identity and (not current or current == [(execution,)])
            if not valid_identity or schema != ("semantic" if connectivity else stage):
                raise Denied("application dispatch identity or stage denied")
            approved = json.loads(template)
            if any(value != approved[key] for key, value in body.items() if key != "input"):
                raise Denied("application envelope differs from the reviewed configuration")
            counted = _wire({key: body[key] for key in COUNT_FIELDS})
            # This is the synthetic origin's exact billing unit. Apply the
            # pre-reserved cap to every complete, late-built envelope.
            if len(counted.encode("utf-8")) > bound:
                raise Denied("complete request exceeds pre-reserved fixture input bound")
            if db.execute("SELECT 1 FROM stages WHERE application_operation=?", (operation,)).fetchone():
                raise Denied("duplicate application operation already reserved")
            db.execute("""UPDATE stages SET count_wire=?,generation_wire=?,phase='sealed',
                          application_operation=?,application_execution=? WHERE stage=?""",
                       (counted, wire.decode("utf-8"), operation, execution, stage))
            return stage

    def fixture_result(self, operation):
        with self._transaction() as db:
            row = db.execute("""SELECT stage,result,input_seen,output_seen,reasoning_seen FROM stages
                                WHERE application_operation=? AND phase='complete'""", (operation,)).fetchone()
            if row is None:
                raise Denied("application provider outcome not settled")
            stage, result, input_tokens, output, reasoning = row
            return {"stage": stage, "result": json.loads(result),
                    "usage": {"input_tokens": input_tokens, "output_tokens": output,
                              "output_tokens_details": {"reasoning_tokens": reasoning},
                              "total_tokens": input_tokens + output}}

    def evidence(self):
        with self._transaction() as db:
            reserve, ceiling, posts, turns = db.execute(
                "SELECT reserve,ceiling,post_attempts,creator_turns FROM journey"
            ).fetchone()
            rows = db.execute("""SELECT stage,phase,count_wire,generation_wire,counted_input,
                          count_charge,generation_charge,max_input,application_operation,application_execution
                          FROM stages ORDER BY position""").fetchall()
            keys = ("stage", "phase", "count_wire", "generation_wire", "counted_input", "count_charge",
                    "generation_charge", "max_input", "application_operation", "application_execution")
            return {"reserved_microdollars": reserve, "ceiling_microdollars": ceiling,
                    "planned_posts": posts, "creator_turns": turns,
                    "stages": [dict(zip(keys, row)) for row in rows]}
