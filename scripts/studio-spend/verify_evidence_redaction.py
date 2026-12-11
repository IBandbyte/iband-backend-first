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


if __name__ == "__main__":
    unittest.main(verbosity=2)
