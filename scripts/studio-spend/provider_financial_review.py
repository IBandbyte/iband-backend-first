"""Offline pricing review for a proposed snapshot. This module provides no transport."""
from provider_gate import Denied, MAX_COST

REVIEW_MODEL = "gpt-5.4-mini-2026-03-17"
CONTEXT_BOUND = 400_000
OUTPUT_LIMIT = 1024
# USD 0.75 and 4.50 per million tokens, in millionths of a microdollar/token.
INPUT_RATE = 750_000
OUTPUT_RATE = 4_500_000
SCALE = 1_000_000
CLASSES = frozenset({"connectivity", "semantic", "story", "character", "continuity", "synthesis"})


def worst_case_microdollars(request_class, body):
    if request_class not in CLASSES:
        raise Denied("unreviewed request class")
    if set(body) != {"model", "input", "instructions", "max_output_tokens", "service_tier", "store", "truncation"}:
        raise Denied("unreviewed request fields")
    if body["model"] != REVIEW_MODEL:
        raise Denied("unreviewed model")
    if (body["service_tier"] != "default" or body["store"] is not False
            or body["truncation"] != "disabled"):
        raise Denied("unreviewed processing or truncation mode")
    if not all(isinstance(body[key], str) and body[key] for key in ("input", "instructions")):
        raise Denied("text-only stateless request required")
    output = body["max_output_tokens"]
    if type(output) is not int or not 1 <= output <= OUTPUT_LIMIT:
        raise Denied("missing or unreviewed output limit")
    # Charge the entire published context bound at the uncached rate.
    # The API output cap includes reasoning. Never reserve on UTF-8 bytes,
    # token estimates, prompt-cache discounts, or successful response delivery.
    scaled_cost = CONTEXT_BOUND * INPUT_RATE + output * OUTPUT_RATE
    return (scaled_cost + SCALE - 1) // SCALE


def review_journey(request_classes, body, *, ceiling=MAX_COST):
    if type(ceiling) is not int or not 1 <= ceiling <= MAX_COST:
        raise Denied("unreviewed aggregate ceiling")
    if not 1 <= len(request_classes) <= 15 or request_classes.count("connectivity") != 1:
        raise Denied("unreviewed connectivity or attempt count")
    total = sum(worst_case_microdollars(kind, body) for kind in request_classes)
    if total > ceiling:
        raise Denied("maximum possible journey cost exceeds approved ceiling")
    return total
