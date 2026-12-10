# SPDX-License-Identifier: MPL-2.0
"""Focused, offline tests for the Cloudflare Workers promotion adapter."""

import contextlib
import io
import json
import unittest

from scripts import cloudflare_workers_promotion as promotion

COMMIT = "a" * 40
OTHER_COMMIT = "b" * 40
STRAY_COMMIT = "c" * 40
OLD_VERSION = "version-old"
NEW_VERSION = "version-new"
OLD_STAMP = "public-demo-bbbbbbbbbbbb"
NEW_STAMP = "public-demo-aaaaaaaaaaaa"
ACCOUNT = "1" * 32
ORIGIN = "https://demo.example"


def identity(commit=OTHER_COMMIT, version=OLD_STAMP):
    return {"profile": promotion.PROFILE, "source_commit": commit, "version": version}


def qualification(source=COMMIT, previous=OTHER_COMMIT, **overrides):
    decision = {
        "schema": "carbon-panel-public-demo-promotion-verification/v1",
        "eligible": True,
        "action": "promote",
        "candidate": {
            "source_commit": source,
            "archive_sha256": "sha256:" + "d" * 64,
            "manifest_sha256": "sha256:" + "e" * 64,
            "asset_sha256": "sha256:" + "1" * 64,
            "nightly_receipt": {
                "commit": source,
                "digest": "sha256:" + "1" * 64,
                "receipt": "final-" + source,
            },
        },
        "last_good": {"source_commit": previous},
        "rollback": {
            "strategy": "restore-retained-last-good",
            "last_good": {"source_commit": previous},
            "archive": {
                "path": "retained.zip",
                "sha256": "sha256:" + "f" * 64,
                "manifest_sha256": "sha256:" + "e" * 64,
                "asset_sha256": "sha256:" + "1" * 64,
            },
            "receipt_checked": True,
        },
    }
    decision.update(overrides)
    return decision


class MockWorkers:
    """In-memory provider that models one active version and its public identity."""

    def __init__(self, current_commit=OTHER_COMMIT, candidate_commit=COMMIT,
                 candidate_identity=None):
        self.deployment = {"version_id": OLD_VERSION, "source_commit": current_commit}
        self.public = identity(current_commit)
        self.candidate = {"version_id": NEW_VERSION, "source_commit": candidate_commit}
        self.candidate_identity = candidate_identity or identity(candidate_commit, NEW_STAMP)
        self.active_id = OLD_VERSION
        self.activations = []
        self.identity_reads = 0
        self.fail_on = set()
        self.raise_on_activate = None

    def active_deployment(self):
        if self.active_id == NEW_VERSION:
            return dict(self.candidate)
        return dict(self.deployment)

    def public_identity(self):
        self.identity_reads += 1
        if self.active_id == NEW_VERSION:
            return dict(self.candidate_identity)
        return dict(self.public)

    def activate(self, version_id):
        if version_id in self.fail_on:
            raise RuntimeError(f"cannot activate {version_id}")
        self.activations.append(version_id)
        if version_id == self.raise_on_activate:
            raise RuntimeError("transport lost after the activation was sent")
        self.active_id = version_id


class PromotionTest(unittest.TestCase):
    def test_promotes_and_positively_verifies_every_identity(self):
        provider = MockWorkers()
        receipt = promotion.promote(
            qualification(), NEW_VERSION, provider, COMMIT, recorded_at="2026-12-10T00:00:00Z")

        self.assertEqual(provider.activations, [NEW_VERSION])
        self.assertEqual(receipt["schema"], promotion.SCHEMA)
        self.assertEqual(receipt["recorded_at"], "2026-12-10T00:00:00Z")
        self.assertEqual(receipt["source_commit"], COMMIT)
        self.assertEqual(receipt["previous"], {
            "version_id": OLD_VERSION, "source_commit": OTHER_COMMIT, "version": OLD_STAMP})
        self.assertEqual(receipt["deployment"], {
            "version_id": NEW_VERSION, "source_commit": COMMIT})
        self.assertEqual(receipt["public"], {
            "source_commit": COMMIT, "version": NEW_STAMP})
        self.assertEqual(receipt["rollback"], {
            "strategy": "pinned-workers-version",
            "version_id": OLD_VERSION,
            "identity_verified": True,
        })
        # One read before the pin and one after activation.
        self.assertEqual(provider.identity_reads, 2)

    def test_refuses_stale_qualification_before_any_activation(self):
        provider = MockWorkers(current_commit=STRAY_COMMIT)
        with self.assertRaisesRegex(promotion.PromotionError, "stale qualification"):
            promotion.promote(qualification(), NEW_VERSION, provider, COMMIT)
        self.assertEqual(provider.activations, [])
        self.assertEqual(provider.identity_reads, 0)

    def test_refuses_mismatched_candidate_commit(self):
        provider = MockWorkers()
        with self.assertRaisesRegex(promotion.PromotionError, "qualification candidate is"):
            promotion.promote(qualification(), NEW_VERSION, provider, OTHER_COMMIT)
        self.assertEqual(provider.activations, [])

    def test_refuses_ineligible_qualification(self):
        provider = MockWorkers()
        with self.assertRaisesRegex(promotion.PromotionError, "not eligible"):
            promotion.promote(qualification(eligible=False), NEW_VERSION, provider, COMMIT)

    def test_refuses_qualification_whose_nightly_receipt_is_stale(self):
        stale = qualification()
        stale["candidate"]["nightly_receipt"]["commit"] = OTHER_COMMIT
        with self.assertRaisesRegex(promotion.PromotionError, "qualification is stale"):
            promotion.promote(stale, NEW_VERSION, MockWorkers(), COMMIT)

    def test_refuses_last_good_equal_to_candidate(self):
        with self.assertRaisesRegex(promotion.PromotionError, "must differ"):
            promotion.promote(qualification(previous=COMMIT), NEW_VERSION, MockWorkers(), COMMIT)

    def test_refuses_a_qualification_whose_last_good_identities_disagree(self):
        split = qualification()
        split["last_good"]["source_commit"] = STRAY_COMMIT
        with self.assertRaisesRegex(promotion.PromotionError, "top-level last-good disagrees"):
            promotion.promote(split, NEW_VERSION, MockWorkers(), COMMIT)

    def test_refuses_a_qualification_without_full_digests(self):
        broken = qualification()
        broken["candidate"]["archive_sha256"] = "d" * 64
        with self.assertRaisesRegex(promotion.PromotionError, "archive digest must be a sha256 digest"):
            promotion.promote(broken, NEW_VERSION, MockWorkers(), COMMIT)

    def test_refuses_public_identity_that_disagrees_with_the_pinned_deployment(self):
        provider = MockWorkers()
        provider.public = identity(COMMIT, OLD_STAMP)
        with self.assertRaisesRegex(promotion.PromotionError, "refusing to pin"):
            promotion.promote(qualification(), NEW_VERSION, provider, COMMIT)
        self.assertEqual(provider.activations, [])

    def test_rolls_back_when_activated_version_annotation_disagrees(self):
        provider = MockWorkers(candidate_commit=STRAY_COMMIT,
                               candidate_identity=identity(STRAY_COMMIT, NEW_STAMP))
        with self.assertRaisesRegex(promotion.PromotionError, "rolled back to version-old"):
            promotion.promote(qualification(), NEW_VERSION, provider, COMMIT)
        self.assertEqual(provider.activations, [NEW_VERSION, OLD_VERSION])
        self.assertEqual(provider.active_id, OLD_VERSION)

    def test_rolls_back_when_public_identity_does_not_switch(self):
        provider = MockWorkers(candidate_identity=identity(OTHER_COMMIT, OLD_STAMP))
        with self.assertRaisesRegex(promotion.PromotionError, "rolled back to version-old"):
            promotion.promote(qualification(), NEW_VERSION, provider, COMMIT)
        self.assertEqual(provider.activations, [NEW_VERSION, OLD_VERSION])
        self.assertEqual(provider.active_id, OLD_VERSION)

    def test_rolls_back_when_activation_transport_fails(self):
        workers = MockWorkers()
        workers.raise_on_activate = NEW_VERSION
        with self.assertRaisesRegex(promotion.PromotionError, "rolled back"):
            promotion.promote(qualification(), NEW_VERSION, workers, COMMIT)
        self.assertEqual(workers.activations, [NEW_VERSION, OLD_VERSION])

    def test_reports_a_rollback_that_also_fails(self):
        provider = MockWorkers(candidate_identity=identity(OTHER_COMMIT, OLD_STAMP))
        provider.fail_on.add(OLD_VERSION)
        with self.assertRaisesRegex(promotion.PromotionError, "rollback to version-old also failed"):
            promotion.promote(qualification(), NEW_VERSION, provider, COMMIT)

    def test_refuses_an_empty_version_id(self):
        with self.assertRaisesRegex(promotion.PromotionError, "candidate Workers version id is required"):
            promotion.promote(qualification(), "", MockWorkers(), COMMIT)

    def test_refuses_promoting_the_already_active_version(self):
        provider = MockWorkers()
        with self.assertRaisesRegex(promotion.PromotionError, "already active"):
            promotion.promote(qualification(), OLD_VERSION, provider, COMMIT)
        self.assertEqual(provider.activations, [])


class FakeTransport:
    def __init__(self, responses):
        self.responses = list(responses)
        self.calls = []

    def __call__(self, method, url, body, headers):
        self.calls.append({"method": method, "url": url, "body": body, "headers": headers})
        return self.responses.pop(0)


def api(result, status=200):
    return {"status": status, "body": json.dumps({"success": status in (200, 201), "result": result})}


def public(body, status=200):
    return {"status": status, "body": json.dumps(body)}


class CloudflareWorkersProviderTest(unittest.TestCase):
    def provider(self, responses):
        transport = FakeTransport(responses)
        return promotion.CloudflareWorkersProvider(
            ACCOUNT, "carbonpanel-demo", ORIGIN, "token", transport=transport), transport

    def test_reads_the_active_deployment_and_its_source_annotation(self):
        provider, transport = self.provider([
            api([{"id": "dep", "versions": [{"version_id": OLD_VERSION, "percentage": 100}]}]),
            api({"annotations": {promotion.SOURCE_ANNOTATION: OTHER_COMMIT}}),
        ])
        deployment = provider.active_deployment()
        self.assertEqual(deployment, {"version_id": OLD_VERSION, "source_commit": OTHER_COMMIT})
        self.assertEqual(transport.calls[0]["method"], "GET")
        self.assertEqual(
            transport.calls[0]["url"],
            f"{promotion.API}/accounts/{ACCOUNT}/workers/scripts/carbonpanel-demo/deployments?per_page=1")
        self.assertEqual(transport.calls[0]["headers"]["Authorization"], "Bearer token")
        self.assertEqual(
            transport.calls[1]["url"],
            f"{promotion.API}/accounts/{ACCOUNT}/workers/scripts/carbonpanel-demo/versions/{OLD_VERSION}")

    def test_activates_a_single_version_at_full_traffic(self):
        provider, transport = self.provider([api({})])
        provider.activate(NEW_VERSION)
        self.assertEqual(transport.calls[0]["method"], "POST")
        self.assertTrue(transport.calls[0]["url"].endswith("/deployments"))
        self.assertEqual(transport.calls[0]["body"], {
            "versions": [{"version_id": NEW_VERSION, "percentage": 100}]})

    def test_reads_the_public_demo_identity(self):
        provider, transport = self.provider([
            public({"profile": promotion.PROFILE, "sourceRevision": COMMIT, "version": NEW_STAMP}),
            public({"version": NEW_STAMP}),
        ])
        self.assertEqual(provider.public_identity(), {
            "profile": promotion.PROFILE, "source_commit": COMMIT, "version": NEW_STAMP})
        self.assertEqual(transport.calls[0]["url"], ORIGIN + "/demo.json")
        self.assertEqual(transport.calls[1]["url"], ORIGIN + "/version.json")

    def test_refuses_a_version_without_the_source_annotation(self):
        provider, _ = self.provider([
            api([{"versions": [{"version_id": OLD_VERSION, "percentage": 100}]}]),
            api({"annotations": {}}),
        ])
        with self.assertRaisesRegex(promotion.PromotionError, "has no carbonpanel/source-commit"):
            provider.active_deployment()

    def test_refuses_a_failed_api_envelope(self):
        provider, _ = self.provider([
            {"status": 200, "body": json.dumps({"success": False, "errors": [{"code": 1}]})},
        ])
        with self.assertRaisesRegex(promotion.PromotionError, "Workers API GET .* failed"):
            provider.active_deployment()

    def test_refuses_a_non_https_origin(self):
        with self.assertRaisesRegex(promotion.PromotionError, "must be an https URL"):
            promotion.CloudflareWorkersProvider(
                ACCOUNT, "carbonpanel-demo", "http://demo.example", "token",
                transport=FakeTransport([]))


class CliTest(unittest.TestCase):
    def test_fails_closed_without_a_host_token(self):
        stderr = io.StringIO()
        with contextlib.redirect_stderr(stderr):
            code = promotion.main([
                "promote",
                "--qualification", "unused.json",
                "--source-commit", COMMIT,
                "--version-id", NEW_VERSION,
                "--account-id", ACCOUNT,
                "--script-name", "carbonpanel-demo",
                "--origin", ORIGIN,
                "--token-env", "CARBONPANEL_TEST_MISSING_TOKEN",
            ])
        self.assertEqual(code, 1)
        self.assertIn("CARBONPANEL_TEST_MISSING_TOKEN is not set", stderr.getvalue())


if __name__ == "__main__":
    unittest.main()
