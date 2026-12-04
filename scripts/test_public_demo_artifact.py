# SPDX-License-Identifier: MPL-2.0
"""Focused tests for the read-only public-demo artifact contract."""

import argparse
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from scripts import public_demo_artifact as artifact

ROOT = Path(__file__).resolve().parent.parent
COMMIT = "a" * 40
OTHER_COMMIT = "b" * 40
DIGEST = "sha256:" + "1" * 64
OTHER_DIGEST = "sha256:" + "2" * 64


def version_index(commit=COMMIT, digest=DIGEST):
    return {
        "schema_version": 3,
        "channels": {
            "stable": {"commit": "c" * 40, "image": {"digest": "sha256:" + "3" * 64}},
            "nightly": {
                "display": "Nightly",
                "commit": commit,
                "image": {"digest": digest, "revision": commit},
                "promotion": {"state": "final", "promoted": True, "receipt": "final-" + commit},
            },
        },
    }


class PublicDemoArtifactTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.site = self.root / "site"
        self.site.mkdir()
        (self.site / "index.html").write_text("<html><body>demo</body></html>", encoding="utf-8")
        (self.site / "version.json").write_text('{"version":"public-demo-aaaaaaaaaaaa"}\n', encoding="utf-8")
        (self.site / "_app" / "immutable").mkdir(parents=True)
        (self.site / "_app" / "immutable" / "app.js").write_text("export const demo = true;\n", encoding="utf-8")
        self.receipt = self.root / "nightly.json"
        self.receipt.write_text(json.dumps(version_index()), encoding="utf-8")

    def tearDown(self):
        self.temporary.cleanup()

    def package_args(self, **overrides):
        values = {
            "site": str(self.site),
            "output": str(self.root / "artifact"),
            "source_commit": COMMIT,
            "source_ref": "refs/heads/main",
            "ci_verified": "true",
            "nightly_receipt": str(self.receipt),
            "nightly_url": artifact.DEFAULT_NIGHTLY_URL,
            "captured_at": "2026-12-04T00:00:00Z",
            "run_id": "123",
            "run_attempt": "1",
            "workflow_ref": "refs/heads/main/.github/workflows/public-demo-artifact.yml",
            "require_profile_stamp": False,
            "replace": True,
        }
        values.update(overrides)
        return argparse.Namespace(**values)

    def validate_args(self, **overrides):
        values = {
            "artifact": str(self.root / "artifact"),
            "manifest": str(self.root / "artifact" / artifact.MANIFEST_NAME),
            "expect_source_commit": COMMIT,
            "expect_nightly_commit": COMMIT,
            "expect_nightly_digest": DIGEST,
            "require_profile_stamp": False,
            "require_nightly_match": False,
        }
        values.update(overrides)
        return argparse.Namespace(**values)

    def test_package_writes_exact_immutable_manifest(self):
        result = artifact.package(self.package_args())
        manifest = json.loads((self.root / "artifact" / artifact.MANIFEST_NAME).read_text(encoding="utf-8"))
        self.assertEqual(result["source_commit"], COMMIT)
        self.assertEqual(manifest["build_profile"], "public-demo")
        self.assertEqual(manifest["build_opt_in"],
                         {"variable": "CARBONPANEL_PUBLIC_DEMO", "value": "1"})
        self.assertEqual(manifest["source"]["commit"], COMMIT)
        self.assertEqual(manifest["source"]["ci"]["conclusion"], "success")
        self.assertEqual(manifest["nightly_receipt"]["commit"], COMMIT)
        self.assertTrue(manifest["nightly_receipt"]["matches_source"])
        self.assertEqual(manifest["artifact"]["base_path"], "")
        self.assertEqual(manifest["artifact"]["routing"], "spa-fallback")
        self.assertEqual(manifest["artifact"]["host_neutral"], True)
        self.assertEqual(manifest["distribution"]["artifact_name"], "public-demo-" + COMMIT)
        self.assertNotIn(artifact.MANIFEST_NAME,
                         [entry["path"] for entry in manifest["artifact"]["files"]])
        validated = artifact.validate_manifest(
            self.root / "artifact" / artifact.MANIFEST_NAME, self.root / "artifact",
            expected_source=COMMIT)
        self.assertTrue(validated["valid"])
        self.assertEqual(validated["asset_sha256"], manifest["artifact"]["asset_sha256"])
        self.assertEqual(result["manifest_sha256"], validated["manifest_sha256"])

    def test_validate_rejects_tampered_asset_and_extra_file(self):
        artifact.package(self.package_args())
        (self.root / "artifact" / "_app" / "immutable" / "app.js").write_text("changed\n", encoding="utf-8")
        with self.assertRaisesRegex(artifact.ArtifactError, "changed after packaging"):
            artifact.validate_manifest(self.root / "artifact" / artifact.MANIFEST_NAME, self.root / "artifact")
        artifact.package(self.package_args())
        (self.root / "artifact" / "extra.txt").write_text("extra\n", encoding="utf-8")
        with self.assertRaisesRegex(artifact.ArtifactError, "changed after packaging"):
            artifact.validate_manifest(self.root / "artifact" / artifact.MANIFEST_NAME, self.root / "artifact")

    def test_validate_rejects_bad_profile_and_host_assumption(self):
        artifact.package(self.package_args())
        manifest_path = self.root / "artifact" / artifact.MANIFEST_NAME
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest["artifact"]["base_path"] = "/demo"
        manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
        with self.assertRaisesRegex(artifact.ArtifactError, "empty base path"):
            artifact.validate_manifest(manifest_path, self.root / "artifact")
        manifest["artifact"]["base_path"] = ""
        manifest["build_profile"] = "production"
        manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
        with self.assertRaisesRegex(artifact.ArtifactError, "build profile"):
            artifact.validate_manifest(manifest_path, self.root / "artifact")

    def test_profile_stamp_is_optional_until_required(self):
        artifact.package(self.package_args())
        with self.assertRaisesRegex(artifact.ArtifactError, "profile stamp"):
            artifact.validate_manifest(self.root / "artifact" / artifact.MANIFEST_NAME,
                                       self.root / "artifact", require_profile_stamp=True)
        (self.site / artifact.PROFILE_STAMP).write_text('{"profile":"public-demo"}\n', encoding="utf-8")
        artifact.package(self.package_args())
        result = artifact.validate_manifest(self.root / "artifact" / artifact.MANIFEST_NAME,
                                            self.root / "artifact", require_profile_stamp=True)
        self.assertEqual(result["profile_stamp"], {"path": artifact.PROFILE_STAMP,
                                                   "present": True, "valid": True})

    def test_package_accepts_candidate_ahead_of_nightly_but_not_as_promotable(self):
        receipt = self.root / "older-nightly.json"
        receipt.write_text(json.dumps(version_index(commit=OTHER_COMMIT, digest=OTHER_DIGEST)), encoding="utf-8")
        artifact.package(self.package_args(nightly_receipt=str(receipt)))
        manifest = json.loads((self.root / "artifact" / artifact.MANIFEST_NAME).read_text(encoding="utf-8"))
        self.assertFalse(manifest["nightly_receipt"]["matches_source"])
        with self.assertRaisesRegex(artifact.ArtifactError, "not the published Nightly"):
            artifact.validate_manifest(self.root / "artifact" / artifact.MANIFEST_NAME,
                                       self.root / "artifact", require_nightly_match=True)

    def test_package_rejects_short_sha_non_main_ref_and_unverified_ci(self):
        with self.assertRaisesRegex(artifact.ArtifactError, "full 40-hex"):
            artifact.package(self.package_args(source_commit="a" * 7))
        with self.assertRaisesRegex(artifact.ArtifactError, "trusted main ref"):
            artifact.package(self.package_args(source_ref="refs/tags/carbonpanel-v2.1.0"))
        with self.assertRaisesRegex(artifact.ArtifactError, "verified exact-main CI"):
            artifact.package(self.package_args(ci_verified="false"))

    def test_nightly_receipt_parses_index_and_rejects_bad_digest(self):
        receipt = artifact.nightly_receipt(argparse.Namespace(
            receipt=str(self.receipt), url=None, expect_commit=COMMIT,
            expect_digest=DIGEST, output=None))
        self.assertEqual(receipt["commit"], COMMIT)
        bad = self.root / "bad.json"
        bad.write_text(json.dumps(version_index(digest="sha256:not-a-digest")), encoding="utf-8")
        with self.assertRaisesRegex(artifact.ArtifactError, "sha256 digest"):
            artifact.nightly_receipt(argparse.Namespace(
                receipt=str(bad), url=None, expect_commit=None,
                expect_digest=None, output=None))

    def test_archive_is_deterministic_and_pins_manifest(self):
        artifact.package(self.package_args())
        first = artifact.archive(argparse.Namespace(
            artifact=str(self.root / "artifact"), output=str(self.root / "first.zip"),
            receipt=str(self.root / "first.json"), require_profile_stamp=False))
        second = artifact.archive(argparse.Namespace(
            artifact=str(self.root / "artifact"), output=str(self.root / "second.zip"),
            receipt=str(self.root / "second.json"), require_profile_stamp=False))
        self.assertEqual(first["archive"]["sha256"], second["archive"]["sha256"])
        result = artifact.validate_archive(argparse.Namespace(
            archive=str(self.root / "first.zip"), receipt=str(self.root / "first.json"),
            require_profile_stamp=False))
        self.assertTrue(result["valid"])
        self.assertEqual(result["source_commit"], COMMIT)

    def test_validate_archive_detects_archive_tampering(self):
        artifact.package(self.package_args())
        artifact.archive(argparse.Namespace(
            artifact=str(self.root / "artifact"), output=str(self.root / "bundle.zip"),
            receipt=str(self.root / "bundle.json"), require_profile_stamp=False))
        with open(self.root / "bundle.zip", "ab") as stream:
            stream.write(b"tamper")
        with self.assertRaisesRegex(artifact.ArtifactError, "archive hash"):
            artifact.validate_archive(argparse.Namespace(
                archive=str(self.root / "bundle.zip"), receipt=str(self.root / "bundle.json"),
                require_profile_stamp=False))

    def recheck_args(self, **overrides):
        values = {
            "manifest": str(self.root / "artifact" / artifact.MANIFEST_NAME),
            "artifact": str(self.root / "artifact"),
            "nightly_receipt": str(self.receipt),
            "nightly_url": artifact.DEFAULT_NIGHTLY_URL,
            "last_good_manifest": None,
            "checked_at": "2026-12-04T00:00:00Z",
            "require_profile_stamp": False,
            "require_eligible": False,
            "output": str(self.root / "recheck.json"),
        }
        values.update(overrides)
        return argparse.Namespace(**values)

    def test_recheck_marks_matching_live_nightly_eligible(self):
        artifact.package(self.package_args())
        result = artifact.recheck(self.recheck_args())
        self.assertTrue(result["eligible"])
        self.assertEqual(result["promotion"]["action"], "promote")
        self.assertEqual(result["live_nightly"]["commit"], COMMIT)
        self.assertTrue((self.root / "recheck.json").is_file())

    def test_recheck_holds_stale_candidate_and_requires_last_good(self):
        artifact.package(self.package_args())
        stale = self.root / "stale-nightly.json"
        stale.write_text(json.dumps(version_index(commit=OTHER_COMMIT, digest=OTHER_DIGEST)), encoding="utf-8")
        with patch.object(artifact, "ancestor_relation", return_value="first_older"):
            result = artifact.recheck(self.recheck_args(nightly_receipt=str(stale)))
        self.assertFalse(result["eligible"])
        self.assertEqual(result["promotion"]["action"], "hold")
        self.assertIn("stale", result["reason"])
        self.assertTrue(result["promotion"]["requires_retained_last_good"])
        with self.assertRaisesRegex(artifact.ArtifactError, "not eligible"):
            with patch.object(artifact, "ancestor_relation", return_value="first_older"):
                artifact.recheck(self.recheck_args(nightly_receipt=str(stale), require_eligible=True))

    def test_recheck_holds_an_unpromoted_live_receipt(self):
        artifact.package(self.package_args())
        candidate = version_index()
        candidate["channels"]["nightly"]["promotion"] = {"state": "candidate", "promoted": False}
        receipt = self.root / "candidate-nightly.json"
        receipt.write_text(json.dumps(candidate), encoding="utf-8")
        result = artifact.recheck(self.recheck_args(nightly_receipt=str(receipt)))
        self.assertFalse(result["eligible"])
        self.assertIn("not a final promoted revision", result["reason"])

    def test_recheck_rejects_digest_drift_for_same_commit(self):
        artifact.package(self.package_args())
        manifest_path = self.root / "artifact" / artifact.MANIFEST_NAME
        manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
        manifest["nightly_receipt"]["digest"] = OTHER_DIGEST
        manifest_path.write_text(json.dumps(manifest), encoding="utf-8")
        result = artifact.recheck(self.recheck_args(artifact=None))
        self.assertFalse(result["eligible"])
        self.assertIn("digest differs", result["reason"])

    def test_recheck_requires_candidate_to_descend_from_retained_last_good(self):
        artifact.package(self.package_args())
        previous = self.root / "previous-manifest.json"
        previous.write_text(json.dumps({
            "schema": artifact.SCHEMA,
            "build_profile": artifact.PROFILE,
            "source": {"commit": OTHER_COMMIT},
            "nightly_receipt": {"commit": OTHER_COMMIT, "digest": OTHER_DIGEST},
            "artifact": {"asset_sha256": "sha256:" + "4" * 64},
        }), encoding="utf-8")
        with patch.object(artifact, "ancestor_relation", return_value="first_newer"):
            result = artifact.recheck(self.recheck_args(last_good_manifest=str(previous)))
        self.assertFalse(result["eligible"])
        self.assertIn("does not descend", result["reason"])
        self.assertEqual(result["last_good"]["source_commit"], OTHER_COMMIT)

    def test_workflow_is_read_only_and_independent_of_pages(self):
        workflow = (ROOT / ".github" / "workflows" / "public-demo-artifact.yml").read_text(encoding="utf-8")
        self.assertIn("Continuous Integration", workflow)
        self.assertIn("workflow_dispatch", workflow)
        self.assertIn("CARBONPANEL_PUBLIC_DEMO", workflow)
        self.assertIn("public-demo-manifest.json", workflow)
        self.assertIn("scripts/public_demo_artifact.py", workflow)
        self.assertIn("--ci-verified", workflow)
        self.assertIn("recheck", workflow)
        self.assertIn("actions/upload-artifact@", workflow)
        for forbidden in ("pages-deploy", "deploy-pages", "upload-pages-artifact",
                          "contents: write", "secrets.", "environment:"):
            self.assertNotIn(forbidden, workflow)


if __name__ == "__main__":
    unittest.main()
