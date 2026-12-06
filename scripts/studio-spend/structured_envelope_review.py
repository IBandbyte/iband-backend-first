"""Bind exact loopback request bytes to an offline, non-authorizing provider quote."""
import hashlib
import json

from provider_gate import Denied

# Published standard, nonregional tariff. This snapshot is deprecated.
# It is a cost witness only and is unavailable as a dispatch authorization.
SNAPSHOT = "gpt-5.4-nano-2026-03-17"
CONTEXT_BOUND = 400_000
OUTPUT_BOUND = 1024
RESERVE_MICRODOLLARS = (CONTEXT_BOUND * 20 + OUTPUT_BOUND * 125 + 99) // 100
SCHEMAS = {
    "movie_journey_intelligence": "semantic",
    "movie_mentor_story_contribution": "story",
    "movie_mentor_character_contribution": "character",
    "movie_mentor_continuity_contribution": "continuity",
    "movie_mentor_synthesis": "synthesis",
}


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise Denied("duplicate request field")
        result[key] = value
    return result


def deny_constant(_value):
    raise Denied("non-JSON constant")


def parse_envelope(wire, turn, operation):
    if type(wire) is not str or not 1 <= len(wire.encode("utf-8")) <= 65536:
        raise Denied("fixture envelope size")
    try:
        body = json.loads(wire, object_pairs_hook=unique_object,
                          parse_constant=deny_constant)
    except (ValueError, RecursionError) as error:
        raise Denied("invalid structured envelope") from error
    if not isinstance(body, dict) or set(body) != {"model", "instructions", "input", "text", "max_output_tokens"}:
        raise Denied("unreviewed structured fields")
    if body["model"] != "gpt-isolated" or type(body["max_output_tokens"]) is not int or body["max_output_tokens"] != OUTPUT_BOUND:
        raise Denied("unreviewed fixture model or output budget")
    if any(not isinstance(body[key], str) or not body[key] for key in ("instructions", "input")):
        raise Denied("request must carry complete text")
    text = body["text"]
    if not isinstance(text, dict) or set(text) != {"format"}:
        raise Denied("unreviewed text settings")
    fmt = text["format"]
    if (not isinstance(fmt, dict) or set(fmt) != {"type", "name", "strict", "schema"}
            or fmt["type"] != "json_schema" or fmt["strict"] is not True
            or not isinstance(fmt["schema"], dict) or not fmt["schema"]
            or not isinstance(fmt["name"], str) or fmt["name"] not in SCHEMAS):
        raise Denied("unreviewed structured schema")
    kind = SCHEMAS[fmt["name"]]
    if turn == "acceptance-connectivity" or operation == "acceptance-connectivity":
        if turn != operation or kind != "semantic":
            raise Denied("invalid connectivity identity")
        kind = "connectivity"
    # Preserve instructions, full creator input/history/context text, and schema.
    # Disable truncation and implicitly accumulated server conversation state.
    reviewed = dict(body, model=SNAPSHOT, service_tier="default", store=False, truncation="disabled")
    proposed = json.dumps(reviewed, ensure_ascii=True, allow_nan=False, separators=(",", ":")).encode("ascii")
    return kind, CONTEXT_BOUND, OUTPUT_BOUND, hashlib.sha256(wire.encode("utf-8")).hexdigest(), hashlib.sha256(proposed).hexdigest()
