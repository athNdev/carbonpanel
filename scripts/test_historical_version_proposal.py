#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""Fail-closed checks for the historical version replacement proposal."""
import copy
import json
from pathlib import Path
import tempfile
import unittest

from scripts import historical_version_proposal as proposal_tool

ROOT = Path(__file__).resolve().parent.parent
STABLE_COMMIT = "f88748be6a216b187e675bbb1f110df07e544148"
PREVIEW_COMMIT = "5bbc06fefe5fc0c600672ef8401f9bf7e4495a01"
SOURCE_ONLY_COMMIT = "69ddb46d596aea8ed117a3dba6a1f63521572664"


def all_tags():
    names = ("v1.0.40", "v3.0.0-alpha.1", "carbonpanel-v2.0.0",
             "carbonpanel-v2.0.1", "carbonpanel-v2.1.0",
             "v1.0.38", "v3.0.0-beta.4", "v2.0.15", "v3.0.0-beta.3",
             "v1.0.0", "carbonpanel-v1.0.0", "v2.0.0-preview.1",
             "carbonpanel-v2.0.0-preview.1")
    return {name: proposal_tool.tag_state(ROOT, name) for name in names}


class HistoricalVersionReplacementTests(unittest.TestCase):
    def setUp(self):
        self.proposal = proposal_tool.load(ROOT)
        self.tags = all_tags()

    def test_proposal_validates_against_real_tags_and_catalog(self):
        self.assertEqual(
            proposal_tool.validate(self.proposal, ROOT, tags=self.tags), [])

    def test_mapping_uses_exact_published_preview_and_source_only_identities(self):
        timeline = {item["display"]: item for item in self.proposal["public_timeline"]}
        self.assertEqual(list(timeline), ["1.0.0", "2.0.0-preview.1", "2.0.0",
                                          "2.0.1", "2.1.0", "2.2.0"])
        self.assertEqual(timeline["1.0.0"]["source"]["tag"], "v1.0.40")
        self.assertEqual(timeline["1.0.0"]["artifact_identity"], "v1.0.40")
        self.assertEqual(timeline["2.0.0-preview.1"]["source"]["tag"], "v3.0.0-alpha.1")
        self.assertEqual(timeline["2.0.0-preview.1"]["artifact_identity"], "v3.0.0-alpha.1")
        self.assertEqual(timeline["2.0.0"]["source"]["tag"], "carbonpanel-v2.0.0")
        self.assertEqual(timeline["2.0.0"]["artifact_identity"], "carbonpanel-v2.0.0")
        self.assertEqual(self.tags["v1.0.40"]["peeled_commit"], STABLE_COMMIT)
        self.assertEqual(self.tags["v3.0.0-alpha.1"]["peeled_commit"], PREVIEW_COMMIT)
        self.assertEqual(self.tags["carbonpanel-v2.0.0"]["peeled_commit"], SOURCE_ONLY_COMMIT)

    def test_disputed_and_upstream_entries_are_removed_but_attributed(self):
        removed = {item["tag"]: item for item in self.proposal["removed_public_entries"]}
        self.assertEqual(set(removed), set(proposal_tool.EXPECTED_REMOVED))
        self.assertEqual(removed["v1.0.38"]["display"], "1.0.38")
        self.assertEqual(removed["v3.0.0-beta.4"]["display"], "3.0.0-beta.4")
        self.assertEqual(removed["v2.0.15"]["display"], "2.0.15")
        self.assertEqual(removed["v3.0.0-beta.3"]["display"], "3.0.0-beta.3")
        timeline_tags = {item["source"].get("tag") for item in self.proposal["public_timeline"]}
        for tag, entry in removed.items():
            self.assertNotIn(tag, timeline_tags)
            self.assertTrue(entry["attribution"].strip())
            self.assertTrue(entry["reason"].strip())
        catalog = json.loads((ROOT / "docs/release-history.json").read_text(encoding="utf-8"))
        by_name = {item["name"]: item for item in catalog["tags"]}
        for tag, classification in proposal_tool.EXPECTED_REMOVED.items():
            self.assertEqual(by_name[tag]["classification"], classification)

    def test_retained_versions_stay_unchanged(self):
        timeline = {item["display"]: item for item in self.proposal["public_timeline"]}
        self.assertEqual(timeline["2.0.1"]["source"]["commit"],
                         "46d2cbc7def0fbc0b4e45e4d8088cb8d6919755e")
        self.assertEqual(timeline["2.1.0"]["source"]["commit"],
                         "7b17d06d6f31b4636529d3431eac90dbdbb3efd7")
        self.assertEqual(timeline["2.2.0"]["source"]["marker"], "Unreleased")
        self.assertIsNone(timeline["2.2.0"]["source"]["tag"])
        self.assertEqual(self.tags["carbonpanel-v2.0.1"]["peeled_commit"],
                         timeline["2.0.1"]["source"]["commit"])
        self.assertEqual(self.tags["carbonpanel-v2.1.0"]["peeled_commit"],
                         timeline["2.1.0"]["source"]["commit"])
        self.assertFalse(self.tags["carbonpanel-v1.0.0"]["exists"])

    def test_inherited_v100_tag_is_not_the_replacement_alias(self):
        state = self.tags["v1.0.0"]
        self.assertTrue(state["exists"])
        self.assertEqual(state["peeled_commit"],
                         "33b5bb5d98b94370400624425fd40af2499f8a74")
        self.assertNotEqual(state["peeled_commit"], STABLE_COMMIT)
        self.assertEqual(
            proposal_tool.validate(self.proposal, ROOT, tags=self.tags), [])

    def test_new_alias_tag_is_rejected(self):
        tags = copy.deepcopy(self.tags)
        tags["carbonpanel-v1.0.0"] = {
            "name": "carbonpanel-v1.0.0", "exists": True,
            "object": "1" * 40, "kind": "commit",
            "peeled_commit": STABLE_COMMIT, "ancestor_of_head": True,
        }
        errors = proposal_tool.validate(self.proposal, ROOT, tags=tags)
        self.assertTrue(any("forbidden public alias tag carbonpanel-v1.0.0" in item
                            for item in errors))

    def test_historical_tag_moved_to_stable_commit_is_rejected(self):
        tags = copy.deepcopy(self.tags)
        tags["v1.0.0"] = dict(tags["v1.0.0"], peeled_commit=STABLE_COMMIT)
        errors = proposal_tool.validate(self.proposal, ROOT, tags=tags)
        self.assertTrue(any("historical tag v1.0.0 must not peel to the stable commit" in item
                            for item in errors))

    def test_replacement_claim_is_rejected_while_artifacts_are_absent(self):
        proposal = copy.deepcopy(self.proposal)
        proposal["artifact_replacement"]["status"] = "qualified"
        errors = proposal_tool.validate(proposal, ROOT, tags=self.tags)
        self.assertTrue(any("no replacement artifact set may be claimed" in item
                            for item in errors))

    def test_publication_flag_is_rejected(self):
        proposal = copy.deepcopy(self.proposal)
        proposal["publication"]["published"] = True
        errors = proposal_tool.validate(proposal, ROOT, tags=self.tags)
        self.assertTrue(any("publication.published must remain false" in item
                            for item in errors))

    def test_audit_records_ancestry_assets_registries_and_ct_dependency(self):
        report = proposal_tool.audit(ROOT)
        self.assertEqual(report["validation_errors"], [])
        ancestry = report["tag_ancestry"]
        self.assertFalse(ancestry["v1.0.38"]["ancestor_of_head"])
        self.assertEqual(ancestry["v1.0.38"]["peeled_commit"],
                         "ea2f97313dd73352bec03df503030b1782abc20c")
        self.assertFalse(ancestry["v2.0.15"]["ancestor_of_head"])
        self.assertFalse(ancestry["v3.0.0-beta.3"]["ancestor_of_head"])
        self.assertTrue(ancestry["v3.0.0-beta.4"]["ancestor_of_head"])
        self.assertTrue(ancestry["v1.0.40"]["ancestor_of_head"])
        self.assertEqual(report["published_assets"]["release_asset_count"], 8)
        self.assertEqual(report["published_assets"]["manifest_asset"],
                         "release-manifest.json")
        self.assertEqual(report["registry_tags"]["alpha_preview_digest"],
                         "sha256:5c909828f7fc39bfeef5cb2302af67d1ce603c1182527094f0b621bd497b276c")
        self.assertTrue(report["consumer_dependencies"]["proxmox_controller_ct"]
                        ["agrees_with_version_index"])
        self.assertEqual(report["consumer_dependencies"]["proxmox_controller_ct"]
                         ["version"], "1.0.40")
        self.assertIn("docs/releases.md", report["rollback_references"])
        self.assertIn("packaging/proxmox-controller-ct/manifest.json",
                      report["rollback_references"])
        self.assertIn("CHANGELOG.md", report["public_timeline_references"])
        self.assertTrue(any("no qualified replacement artifacts" in item
                            for item in report["blockers"]))
        self.assertTrue(any("inherited 2025 v1.0.0 tag" in item
                            for item in report["blockers"]))

    def test_preflight_never_claims_ready_without_replacement_artifacts(self):
        report = proposal_tool.audit(ROOT)["preflight"]
        self.assertFalse(report["ready"])
        checks = {item["check"]: item for item in report["checks"]}
        self.assertTrue(checks["historical tag v1.0.0 is not the replacement alias"]["ok"])
        self.assertFalse(checks["replacement artifacts recorded"]["ok"])
        self.assertFalse(checks[
            "authenticated release assets and both registry indexes verified"]["ok"])

    def test_private_rollback_manifest_is_local_only(self):
        with tempfile.TemporaryDirectory() as temporary:
            out = Path(temporary) / "rollback.json"
            path = proposal_tool.write_rollback_manifest(ROOT, out)
            data = json.loads(path.read_text(encoding="utf-8"))
        self.assertEqual(data["schema"],
                         "carbonpanel.historical-version-replacement.rollback/v1")
        self.assertEqual(data["scope"], "private-local")
        self.assertEqual(data["pre_change"]["stable"]["tag"], "v1.0.40")
        self.assertEqual(data["pre_change"]["stable"]["commit"], STABLE_COMMIT)
        self.assertEqual(data["refs"]["v1.0.40"]["peeled_commit"], STABLE_COMMIT)
        self.assertFalse(data["public_actions"]["refs_moved"])
        with self.assertRaises(ValueError):
            proposal_tool.write_rollback_manifest(ROOT, ROOT / "docs" / "website-source.json")


if __name__ == "__main__":
    unittest.main()
