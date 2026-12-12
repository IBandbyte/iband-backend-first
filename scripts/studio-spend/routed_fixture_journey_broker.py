"""Synthetic TLS transport only, with a fixed mock identity and addresses."""
import http.client
import re
import socket
import ssl

from complete_journey_fixture_broker import FixtureJourneyBroker

MOCK_HOST = "studio-provider.test"
ROUTED_MOCK_IP = "172.30.249.2"
MOCK_ADDRESSES = frozenset({"127.0.0.1", ROUTED_MOCK_IP})


class _FixedMockConnection(http.client.HTTPSConnection):
    def __init__(self, address, port, timeout, context):
        super().__init__(MOCK_HOST, port, timeout=timeout, context=context)
        self._mock_address = address
        self._mock_context = context

    def connect(self):
        raw = socket.create_connection((self._mock_address, self.port), timeout=self.timeout)
        try:
            self.sock = self._mock_context.wrap_socket(raw, server_hostname=MOCK_HOST)
        except BaseException:
            raw.close()
            raise


class RoutedFixtureJourneyBroker(FixtureJourneyBroker):
    def __init__(self, ledger, address, port, credential, *, fixture_ca, timeout=2):
        if address not in MOCK_ADDRESSES:
            raise ValueError("destination is outside the synthetic rehearsal")
        if not isinstance(credential, str) or not re.fullmatch(r"nonpaid-fixture-[0-9a-f]{64}", credential):
            raise ValueError("synthetic fixture credential required")
        super().__init__(ledger, port, credential, timeout=timeout)
        self._address = address
        # An explicit fixture CA excludes ambient OS roots, proxies and DNS.
        self._tls = ssl.create_default_context(cafile=fixture_ca)
        self._tls.minimum_version = ssl.TLSVersion.TLSv1_2

    def _connection(self):
        return _FixedMockConnection(self._address, self.port, self.timeout, self._tls)
