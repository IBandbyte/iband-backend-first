"""Offline quote for an already reviewed provider plan. Nothing is authorized here."""
import json
from pathlib import Path
import sys

STAGES = ("semantic", "story", "character", "continuity", "synthesis")
MAX_MICROS = 1_000_000
COUNT = "token_count"


def integer(record, key, minimum=0):
    value = record.get(key)
    if type(value) is not int or value < minimum:
        raise ValueError(f"missing or invalid {key}")
    return value


def text(record, key):
    value = record.get(key)
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"missing {key}")
    return value


def quote(plan):
    if plan.get("automatic_retries") is not False or plan.get("unknown_outcome") != "hold":
        raise ValueError("retries must be disabled and unknown outcomes held")
    attempts = plan["attempts"]
    if not isinstance(attempts, list) or not 6 <= len(attempts) <= 15:
        raise ValueError("plan must fit the 15-POST maximum")
    generations = []
    result = []
    known = set()
    for index, item in enumerate(attempts):
        identity = text(item, "id")
        stage = text(item, "stage")
        if identity in known:
            raise ValueError("duplicate attempt")
        known.add(identity)
        turn = integer(item, "turn")
        text(item, "pricing_evidence")
        if stage == COUNT:
            if index + 1 >= len(attempts) or attempts[index + 1].get("stage") == COUNT or (
                    attempts[index + 1].get("id"), attempts[index + 1].get("turn")) != (item.get("for"), turn):
                raise ValueError("metering attempt must name its immediately following generation")
            cost = integer(item, "worst_case_fee_micro_usd")
        else:
            text(item, "fixed_model_identity")
            text(item, "bound_evidence")
            if item.get("output_bound_includes_reasoning") is not True:
                raise ValueError("explicit complete output bound required")
            in_tokens = integer(item, "maximum_total_input_tokens", 1)
            out_tokens = integer(item, "maximum_total_output_tokens", 1)
            max_in_rate = integer(item, "worst_case_input_micro_usd_per_million")
            max_out_rate = integer(item, "worst_case_output_micro_usd_per_million")
            # Apply worst-case tier and cache rate to the full footprint;
            # rates have to come from the reviewed source, not this calculator.
            token_cost = (in_tokens * max_in_rate + out_tokens * max_out_rate + 999_999) // 1_000_000
            cost = max(token_cost, integer(item, "minimum_charge_micro_usd"))
            cost += integer(item, "surcharges_micro_usd")
            generations.append((turn, stage))
        result.append({"id": identity, "reserve_micro_usd": cost})
    turns, excess = divmod(len(generations)-1, len(STAGES))
    expected = [(0, "connectivity")] + [(turn, stage) for turn in range(1, turns+1) for stage in STAGES]
    if excess or not 1 <= turns <= 3 or generations != expected:
        raise ValueError("use connectivity followed by one to three complete ordered turns")
    total = sum(item["reserve_micro_usd"] for item in result)
    if total > MAX_MICROS:
        raise ValueError("whole-journey reservation exceeds USD 1.00")
    return {"authorization": False, "posts": len(attempts), "turns": turns,
            "reserve_micro_usd": total, "attempts": result}


if __name__ == "__main__":
    try:
        plan = json.loads(Path(sys.argv[1]).read_text())
        print(json.dumps(quote(plan), indent=2))
    except (IndexError, KeyError, OSError, TypeError, ValueError) as error:
        print(f"quote denied: {error}", file=sys.stderr)
        raise SystemExit(2) from None
