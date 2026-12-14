"""Pinned model financial gate tested only with synthetic receipts and TLS.

The Creator-supplied figures are fixture inputs until independently reviewed.
This module grants no production transport or credential authority.
"""
from dataclasses import dataclass
from hashlib import sha256
import json

from complete_journey_admission import FixtureAttempt, FixtureJourneyLedger, STAGES, micros
from provider_gate import Denied
from routed_fixture_journey_broker import RoutedFixtureJourneyBroker
from structured_envelope_review import SCHEMAS, unique_object

MODEL = "gpt-5.4-mini-2026-03-17"
STANDARD_TIER = "default"
# Thousandths of a USD microdollar per token. Charge every input token
# at the uncached rate. The output cap covers visible AND reasoning tokens.
INPUT_RATE = 750
OUTPUT_RATE = 4500
FIELDS = {"model", "instructions", "input", "text", "max_output_tokens", "truncation", "store", "service_tier"}


@dataclass(frozen=True)
class SyntheticBound:
    wire_sha256: str
    content_tokens: int
    overhead_tokens: int
    complete_billable_coverage: bool
    reasoning_within_output_cap: bool

    @property
    def model(self):
        return MODEL

    @property
    def max_input(self):
        return self.content_tokens + self.overhead_tokens


def _no_constant(_value):
    raise Denied("non-JSON number")


def _review_wire(wire, *, allow_messages=False):
    if type(wire) is not bytes or not 1 <= len(wire) <= 256_000:
        raise Denied("wire outside review limits")
    try:
        body = json.loads(wire.decode("utf-8"), object_pairs_hook=unique_object, parse_constant=_no_constant)
    except (ValueError, UnicodeError, RecursionError) as error:
        raise Denied("invalid request envelope") from error
    if not isinstance(body, dict) or body.keys() != FIELDS:
        raise Denied("unreviewed request fields")
    if (body["model"] != MODEL or body["service_tier"] != STANDARD_TIER
            or body["store"] is not False or body["truncation"] != "disabled"):
        raise Denied("unapproved model or processing mode")
    if not isinstance(body["instructions"], str) or not body["instructions"]:
        raise Denied("full instructions required")
    content = body["input"]
    if allow_messages and isinstance(content, list):
        if not content or any(
            not isinstance(message, dict) or message.keys() != {"role", "content"}
            or message["role"] not in ("user", "assistant", "system", "developer")
            or not isinstance(message["content"], str) or not message["content"]
            for message in content
        ):
            raise Denied("complete text messages required")
    elif not isinstance(content, str) or not content:
        raise Denied("full text input required")
    if type(body["max_output_tokens"]) is not int or body["max_output_tokens"] < 1:
        raise Denied("explicit output limit required")
    text = body["text"]
    if not isinstance(text, dict) or text.keys() != {"format"}:
        raise Denied("unreviewed text configuration")
    fmt = text["format"]
    if (not isinstance(fmt, dict) or fmt.keys() != {"type", "strict", "name", "schema"}
            or fmt["type"] != "json_schema" or fmt["strict"] is not True
            or not isinstance(fmt["name"], str) or fmt["name"] not in SCHEMAS
            or not isinstance(fmt["schema"], dict) or not fmt["schema"]):
        raise Denied("strict reviewed schema required")
    return body, SCHEMAS[fmt["name"]]


def quote_model_attempt(attempt):
    """Round each independent POST up and include the exact reviewed overhead."""
    if not isinstance(attempt, FixtureAttempt) or not isinstance(attempt.bound, SyntheticBound):
        raise Denied("synthetic exact-envelope proof required; live authority disabled")
    if attempt.stage not in ("connectivity", *STAGES) or attempt.count_fee is not None:
        raise Denied("unreviewed billable operation")
    body, schema_stage = _review_wire(attempt.wire)
    if schema_stage != ("semantic" if attempt.stage == "connectivity" else attempt.stage):
        raise Denied("schema stage differs from reviewed operation")
    bound = attempt.bound
    if (type(bound.content_tokens) is not int or bound.content_tokens < 1
            or type(bound.overhead_tokens) is not int or bound.overhead_tokens < 0
            or bound.complete_billable_coverage is not True
            or bound.reasoning_within_output_cap is not True
            or sha256(attempt.wire).hexdigest() != bound.wire_sha256):
        raise Denied("incomplete or mismatched token bound")
    return micros(bound.max_input, body["max_output_tokens"], INPUT_RATE, OUTPUT_RATE)


class ModelFinancialLedger(FixtureJourneyLedger):
    # A separate SQLite application ID prevents reopening a different
    # fixture's database as this model-specific authority.
    _application_id = 0x4D4D3534
    _quote = staticmethod(quote_model_attempt)
    _rates = staticmethod(lambda _model, _tokens: (INPUT_RATE, OUTPUT_RATE))

    def provision(self, attempts, *, live=False):
        if live is not False:
            raise Denied("independently authoritative tariff and billable bounds are unavailable")
        return super().provision(attempts)

    def seal_fixture(self, _inference):
        raise Denied("the entire immutable journey must be reviewed before dispatch")

    def begin_dispatch(self, operation, wire):
        _review_wire(wire)
        return super().begin_dispatch(operation, wire)

    def finish_fixture(self, operation, receipt):
        # The synthetic upstream must attest the same pinned model and tier.
        # Any mismatch makes the already reserved outcome permanently held.
        if isinstance(receipt, dict) and receipt.get("model") == MODEL and receipt.get("service_tier") == STANDARD_TIER:
            receipt = {key: value for key, value in receipt.items() if key not in {"model", "service_tier"}}
        else:
            receipt = None
        super().finish_fixture(operation, receipt)


class ModelSyntheticBroker(RoutedFixtureJourneyBroker):
    """Reuse the qualified private TLS transport. Never load a live credential."""

    def __init__(self, ledger, address, port, credential, *, fixture_ca, timeout=2):
        super().__init__(ledger, address, port, credential, fixture_ca=fixture_ca, timeout=timeout)
        self.ledger = ModelFinancialLedger(ledger)
