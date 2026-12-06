"""Credential-owning egress boundary for a fixed, non-paid IPv4 loopback fixture."""
from contextlib import closing
from dataclasses import dataclass
import http.client
import json
from types import MappingProxyType

from provider_gate import Denied, FixtureGate, OutcomeUncertain
from structured_envelope_review import parse_envelope, RESERVE_MICRODOLLARS, unique_object


@dataclass(frozen=True)
class ReviewedFixtureRequest:
    turn: str
    sha256: str


class FixtureEgressBroker:
    """Trusted broker. The caller can submit bytes and an operation, never a destination."""

    def __init__(self, ledger, port, credential, reviewed, *, timeout=2):
        if type(port) is not int or not 1 <= port <= 65535:
            raise ValueError("invalid fixture port")
        if not isinstance(credential, str) or not credential.startswith("nonpaid-fixture-"):
            raise ValueError("only disposable fixture credentials are supported")
        self._ledger = FixtureGate(ledger, port, timeout=timeout)
        self._port = port
        self._timeout = timeout
        self._credential = credential
        self._reviewed = MappingProxyType(dict(reviewed))

    def submit(self, request):
        if not isinstance(request, dict) or set(request) != {"operation", "wire"}:
            raise Denied("only reviewed inference submission is supported")
        operation, wire = request["operation"], request["wire"]
        if not isinstance(operation, str) or operation not in self._reviewed:
            raise Denied("operation has no reviewed envelope")
        grant = self._reviewed[operation]
        envelope = parse_envelope(wire, grant.turn, operation)
        if envelope[3] != grant.sha256:
            raise Denied("exact wire hash differs from review")
        cost = RESERVE_MICRODOLLARS
        self._ledger.admit(grant.turn, operation, cost, envelope=envelope)

        try:
            with closing(http.client.HTTPConnection("127.0.0.1", self._port, timeout=self._timeout)) as upstream:
                # Fixed route and method, with no generic proxy, redirects, retrieval, or retry.
                upstream.request("POST", "/v1/responses", wire.encode("utf-8"), {
                    "Authorization": "Bearer " + self._credential,
                    "Content-Type": "application/json",
                    "Idempotency-Key": operation,
                })
                response = upstream.getresponse()
                raw = response.read(65537)
                if response.status != 200 or len(raw) > 65536:
                    raise ValueError("unconfirmed fixture outcome")
                receipt = json.loads(raw, object_pairs_hook=unique_object)
                if not self._billing_proven(receipt, operation, grant.sha256, envelope, cost):
                    raise ValueError("unconfirmed fixture billing")
        except Exception as error:
            # If the ledger write itself fails, its persisted pending state still holds.
            self._ledger._finish(operation, "uncertain")
            raise OutcomeUncertain("fixture billing outcome held") from error
        # Never release the reservation. This proves the fixture result only.
        self._ledger._finish(operation, "complete")
        return {"accepted": True, "operation": operation}

    @staticmethod
    def _billing_proven(receipt, operation, digest, envelope, cost):
        fields = {"operation", "sha256", "input_tokens", "output_tokens",
                  "reasoning_tokens", "charge_microdollars"}
        if not isinstance(receipt, dict) or set(receipt) != fields:
            return False
        if receipt["operation"] != operation or receipt["sha256"] != digest:
            return False
        if not all(type(receipt[key]) is int for key in fields - {"operation", "sha256"}):
            return False
        charge = (20 * receipt["input_tokens"] + 125 * receipt["output_tokens"] + 99) // 100
        return (0 <= receipt["input_tokens"] <= envelope[1]
                and 0 <= receipt["reasoning_tokens"] <= receipt["output_tokens"] <= envelope[2]
                and 0 <= charge == receipt["charge_microdollars"] <= cost)
