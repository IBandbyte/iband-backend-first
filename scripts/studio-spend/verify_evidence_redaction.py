import json
import unittest

from evidence_redaction import redact


class EvidenceRedaction(unittest.TestCase):
    def test_sensitive_values_removed_with_structure_retained(self):
        rows = [
            ("https://fixture.test/?__clerk_db_jwt=fixture-query&x=7", "fixture-query"),
            ("https://fixture.test/?x=1&amp;__clerk_testing_token=fixture-encoded", "fixture-encoded"),
            ("https%3A%2F%2Ffixture.test%3Faccess%5Ftoken%3Dfixture-escaped%26x%3D7", "fixture-escaped"),
            ('{"authorization":"Bearer fixture-auth","status":200}', "fixture-auth"),
            ('Authorization: Basic fixture-basic', "fixture-basic"),
            ('Set-Cookie: __session=fixture-session; HttpOnly', "fixture-session"),
            ('{"cookie":"sid=fixture-json-cookie","status":200}', "fixture-json-cookie"),
            ('CLERK_SECRET_KEY=fixture-env', "fixture-env"),
        ]
        for sample, secret in rows:
            clean = redact(sample)
            self.assertNotIn(secret, clean)
            self.assertIn("[REDACTED]", clean)
            self.assertEqual(redact(clean), clean)
        self.assertEqual(redact("GREEN APPLICATION_STUDIO_GENUINE_FRESH_COMPLETE_CREATIVE_WORK"),
                         "GREEN APPLICATION_STUDIO_GENUINE_FRESH_COMPLETE_CREATIVE_WORK")
        print("GREEN STUDIO_EVIDENCE_REDACTS_CLERK_QUERY_HEADERS_COOKIES_AND_KEYS")


    def test_encoded_values_and_quoted_credentials_preserve_evidence(self):
        raw_url = "https://fixture.test/?access_token=prefix%26opaque-tail&x=7#status"
        self.assertEqual(redact(raw_url), "https://fixture.test/?access_token=[REDACTED]&x=7#status")
        self.assertEqual(redact("https://fixture.test/?api-key=opaque-key&x=7"),
                         "https://fixture.test/?api-key=[REDACTED]&x=7")
        event = json.dumps({"Authorization": 'Bearer fixture-prefix"opaque-tail', "status": 200})
        self.assertEqual(json.loads(redact(event)), {"Authorization": "[REDACTED]", "status": 200})
        self.assertEqual(redact('CLERK_SECRET_KEY="opaque-environment"'),
                         'CLERK_SECRET_KEY="[REDACTED]"')
        self.assertEqual(redact("broker credential nonpaid-fixture-" + "a"*64),
                         "broker credential [REDACTED]")
        for sample in (raw_url, event, 'CLERK_SECRET_KEY="opaque-environment"'):
            self.assertEqual(redact(redact(sample)), redact(sample))
        print("GREEN STUDIO_EVIDENCE_REDACTS_ENCODED_AND_QUOTED_CREDENTIALS")


if __name__ == "__main__":
    unittest.main(verbosity=2)
