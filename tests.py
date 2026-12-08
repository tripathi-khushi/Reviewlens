import json
import unittest
import urllib.error

import server


class CleaningTests(unittest.TestCase):
    def test_clean_csv_handles_empty_duplicates_and_invalid_ratings(self):
        csv_text = """review_id,product,rating,date,review_text
R1,Test,5,2026-10-01,"Good product"
R2,Test,2,2026-10-02,""
R3,Test,five,2026-10-03,"Good product"
R4,Test,,2026-10-04,"Terrible quality"
"""
        cleaned, stats = server.clean_csv(csv_text)
        self.assertEqual(len(cleaned), 2)
        self.assertIsNone(cleaned[1]["rating"])
        self.assertEqual(stats["skipped_empty"], 1)
        self.assertEqual(stats["duplicates_removed"], 1)


class SchemaTests(unittest.TestCase):
    def test_valid_schema(self):
        payload = {"results": [{
            "sentiment": "negative",
            "topics": ["quality", "support"],
            "summary": "The product broke and support did not help.",
            "needs_reply": True,
        }]}
        result = server.validate_batch_response(payload, 1)
        self.assertEqual(result[0]["sentiment"], "negative")

    def test_invalid_topic_rejected(self):
        payload = {"results": [{
            "sentiment": "positive",
            "topics": ["performance"],
            "summary": "Works well.",
            "needs_reply": False,
        }]}
        with self.assertRaises(ValueError):
            server.validate_batch_response(payload, 1)

    def test_unhashable_sentiment_is_rejected(self):
        payload = {"results": [{
            "sentiment": [],
            "topics": ["quality"],
            "summary": "The product broke.",
            "needs_reply": True,
        }]}
        with self.assertRaises(ValueError):
            server.validate_batch_response(payload, 1)


class HashTests(unittest.TestCase):
    def test_same_normalized_text_has_same_hash(self):
        first = server.text_hash("  Good product  ")
        second = server.text_hash("good product")
        self.assertEqual(first, second)


class RetryTests(unittest.TestCase):
    def test_failed_provider_batch_is_reported_without_cache(self):
        reviews = [{"review_text": "bad"}]
        original = server.call_gemini
        calls = {"count": 0}

        def always_fail(batch):
            calls["count"] += 1
            raise RuntimeError("invalid response")

        server.call_gemini = always_fail
        try:
            provider_calls, analysed = server.analyze_review_batch(reviews)
            self.assertEqual(provider_calls, 1)
            self.assertTrue(analysed[0][1]["analysis_failed"])
            self.assertEqual(calls["count"], 1)
        finally:
            server.call_gemini = original

    def test_provider_failure_reason_is_returned_without_raw_error(self):
        sample_csv = (server.ROOT / "sample.csv").read_text(encoding="utf-8")
        reviews, cleaning = server.clean_csv(sample_csv)
        original = server.call_gemini
        batch_sizes = []

        def quota_failure(batch):
            batch_sizes.append(len(batch))
            raise server.AnalysisProviderError(
                "provider error",
                "Gemini quota or rate limit reached. Check the project quota and try again.",
            )

        server.call_gemini = quota_failure
        try:
            provider_calls, analysed = server.analyze_review_batch(reviews)
            self.assertEqual(provider_calls, 2)
            self.assertEqual(batch_sizes, [10, 4])
            self.assertEqual(len(analysed), 14)
            self.assertEqual(
                analysed[0][1]["failure_reason"],
                "Gemini quota or rate limit reached. Check the project quota and try again.",
            )
            batch_sizes.clear()
            payload = server.analyze_reviews(reviews, cleaning)
            self.assertEqual(payload["summary"]["failed"], 14)
            self.assertEqual(payload["stats"]["ai_calls"], 2)
            self.assertEqual(batch_sizes, [10, 4])
            self.assertEqual(payload["failure_reasons"][0]["count"], 14)
        finally:
            server.call_gemini = original


class ProviderFailureMessageTests(unittest.TestCase):
    def test_quota_status_has_actionable_message(self):
        provider_error = urllib.error.HTTPError(
            "https://example.invalid", 429, "Too Many Requests", {}, None
        )
        try:
            message = server.provider_failure_message(provider_error)
            self.assertIn("quota", message.lower())
        finally:
            provider_error.close()

    def test_provider_error_message_does_not_expose_request_url(self):
        secret_url = "https://example.invalid/?key=do-not-show"
        provider_error = urllib.error.HTTPError(
            secret_url, 403, "Forbidden", {}, None
        )
        try:
            message = server.provider_failure_message(provider_error)
            self.assertIn("API key", message)
            self.assertNotIn("do-not-show", message)
        finally:
            provider_error.close()


if __name__ == "__main__":
    unittest.main()
