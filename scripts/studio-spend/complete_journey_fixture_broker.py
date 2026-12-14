"""Exercise reserved generation and counting through a non-paid loopback broker."""
from contextlib import closing
import http.client
import json

from complete_journey_admission import FixtureJourneyLedger
from provider_gate import Denied, OutcomeUncertain
from structured_envelope_review import unique_object


class FixtureJourneyBroker:
    def __init__(self, ledger, port, credential, *, timeout=2):
        if type(port) is not int or not 1 <= port <= 65535:
            raise ValueError("invalid fixture port")
        if not isinstance(credential, str) or not credential.startswith("nonpaid-fixture-"):
            raise ValueError("only disposable fixture credentials are supported")
        self.ledger = FixtureJourneyLedger(ledger)
        self.port = port
        self.timeout = timeout
        self._credential = credential

    def _connection(self):
        return http.client.HTTPConnection("127.0.0.1", self.port, timeout=self.timeout)

    def _headers(self, operation):
        return {
            "Authorization": "Bearer " + self._credential,
            "Content-Type": "application/json",
            "Idempotency-Key": operation,
        }

    def submit(self, request):
        if not isinstance(request, dict) or request.keys() != {"operation", "wire"}:
            raise Denied("only reviewed fixture submissions are supported")
        operation = request["operation"]
        if not isinstance(operation, str) or not isinstance(request["wire"], str):
            raise Denied("invalid fixture submission")
        wire = request["wire"].encode("utf-8")
        _, stage = self.ledger.begin_dispatch(operation, wire)
        # The private ledger chooses the only two allowed paths. Caller cannot
        # set method, headers, port, model, or destination independently.
        path = "/v1/responses/input_tokens" if stage == "count" else "/v1/responses"
        receipt = None
        try:
            with closing(self._connection()) as client:
                client.request("POST", path, wire, self._headers(operation))
                response = client.getresponse()
                body = response.read(65537)
                if response.status == 200 and len(body) <= 65536:
                    receipt = json.loads(body, object_pairs_hook=unique_object)
        except (OSError, http.client.HTTPException, ValueError, Denied):
            pass
        try:
            self.ledger.finish_fixture(operation, receipt)
        except Denied as error:
            raise OutcomeUncertain("fixture billing outcome held") from error
        return {"accepted": True, "operation": operation}
