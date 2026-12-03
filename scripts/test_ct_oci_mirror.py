#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""Offline fixtures for the bounded controller CT OCI mirror. No registry writes."""
import contextlib
import io
import json
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

from scripts import ct_oci_mirror as mirror


class MirrorFixture(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.layers = self.root / "layers"
        self.layers.mkdir()
        self.archive = self.layers / mirror.ARCHIVE
        self.checksum = self.layers / mirror.CHECKSUM
        self.receipt = self.layers / mirror.RECEIPT
        self.archive.write_bytes(b"controller-ct-rootfs-fixture" * 40)
        self.checksum.write_text(
            "%s  %s\n" % (mirror.sha256_file(self.archive), self.archive.name),
            encoding="utf-8")
        packages = json.loads(mirror.PACKAGES.read_text(encoding="utf-8"))["packages"]
        self.receipt.write_text(json.dumps({
            "schema": "carbonpanel.proxmox-controller-ct.docker-receipt/v1",
            "signed_repo_required": True,
            "key_fingerprint": "9DC858229FC7DD38854AE2D88D81803C0EBFCD88",
            "fixture": False,
            "publishable": True,
            "base_suite": "trixie",
            "base_release_sha256": "f" * 64,
            "packages": packages,
            "package_sha256": {name: "a" * 64 for name in packages},
            "package_versions": {name: "1.2.3-1" for name in packages},
        }, indent=2, sort_keys=True) + "\n", encoding="utf-8")
        self.out = self.root / "out"
        self.version = "controller-ct-v1.0.0"
        self.sha = "a" * 40
        self.created = "2026-12-03T00:00:00+00:00"
        self.plan = mirror.build_plan(
            self.layers, self.out, self.version, self.sha, self.created)

    def tearDown(self):
        self.tmp.cleanup()

    def manifest(self):
        plan = self.plan
        layers = [{
            "mediaType": layer["media_type"],
            "digest": "sha256:" + layer["sha256"],
            "size": layer["size"],
            "annotations": {"org.opencontainers.image.title": layer["title"]},
        } for layer in plan["layers"]]
        return {
            "schemaVersion": 2,
            "mediaType": "application/vnd.oci.image.manifest.v1+json",
            "artifactType": plan["artifact_type"],
            "config": {
                "mediaType": plan["config"]["media_type"],
                "digest": "sha256:" + plan["config"]["sha256"],
                "size": plan["config"]["size"],
            },
            "layers": layers,
            "annotations": dict(plan["annotations"]),
        }


class PlanTests(MirrorFixture):
    def test_plan_binds_exact_three_layers_and_dedicated_refs(self):
        plan = self.plan
        self.assertEqual(plan["version"], self.version)
        self.assertEqual(plan["source_sha"], self.sha)
        self.assertEqual(plan["source_ref"], "refs/heads/main")
        self.assertEqual({layer["title"] for layer in plan["layers"]},
                         {mirror.ARCHIVE, mirror.CHECKSUM, mirror.RECEIPT})
        for layer in plan["layers"]:
            self.assertEqual(layer["sha256"], mirror.sha256_file(layer["path"]))
        self.assertEqual(plan["config"]["sha256"],
                         mirror.sha256_file(plan["config"]["path"]))
        self.assertEqual([target["reference"] for target in plan["targets"]], [
            "ghcr.io/athndev/carbonpanel-controller-ct:" + self.version,
            "docker.io/atharvnaphade/carbonpanel-controller-ct:" + self.version,
        ])
        self.assertNotIn(":latest", json.dumps(plan))
        self.assertEqual(plan["annotations"]["org.opencontainers.image.revision"], self.sha)
        self.assertEqual(plan["annotations"]["org.opencontainers.image.created"], self.created)

    def test_wrong_version_source_and_ref_are_refused(self):
        for version in ("1.0.0", "v1.0.0", "controller-ct-v1.0", "latest"):
            with self.assertRaises(mirror.MirrorError):
                mirror.build_plan(self.layers, self.out, version, self.sha, self.created)
        for source in ("a" * 39, "A" * 40, "a" * 41):
            with self.assertRaises(mirror.MirrorError):
                mirror.build_plan(self.layers, self.out, self.version, source, self.created)
        for created in ("", "not-a-date", "2026-12-03"):
            with self.assertRaises(mirror.MirrorError):
                mirror.build_plan(self.layers, self.out, self.version, self.sha, created)
        with self.assertRaises(mirror.MirrorError):
            mirror.build_plan(self.layers, self.out, self.version, self.sha, self.created,
                              source_ref="refs/heads/codex")

    def test_checksum_and_receipt_refusals(self):
        self.checksum.write_text("%s  %s\n" % ("b" * 64, self.archive.name),
                                 encoding="utf-8")
        with self.assertRaises(mirror.MirrorError):
            mirror.build_plan(self.layers, self.out, self.version, self.sha, self.created)

        self.checksum.write_text(
            "%s  %s\n" % (mirror.sha256_file(self.archive), self.archive.name),
            encoding="utf-8")
        receipt = json.loads(self.receipt.read_text(encoding="utf-8"))
        for field, value in (("fixture", True), ("publishable", False),
                             ("signed_repo_required", False),
                             ("base_suite", "bookworm")):
            bad = dict(receipt)
            bad[field] = value
            self.receipt.write_text(json.dumps(bad), encoding="utf-8")
            with self.assertRaises(mirror.MirrorError):
                mirror.build_plan(self.layers, self.out, self.version, self.sha, self.created)
        bad = dict(receipt)
        bad["packages"] = ["not-a-docker-package"]
        self.receipt.write_text(json.dumps(bad), encoding="utf-8")
        with self.assertRaises(mirror.MirrorError):
            mirror.build_plan(self.layers, self.out, self.version, self.sha, self.created)

    def test_reference_refuses_product_moving_and_foreign_tags(self):
        for reference in (
                "docker.io/atharvnaphade/carbonpanel:controller-ct-v1.0.0",
                "ghcr.io/athndev/carbonpanel:controller-ct-v1.0.0",
                "ghcr.io/athndev/carbonpanel-controller-ct:latest",
                "ghcr.io/athndev/carbonpanel-controller-ct:stable",
                "ghcr.io/athndev/carbonpanel-controller-ct:controller-ct-v2.0.0",
                "ghcr.io/someone/carbonpanel-controller-ct:controller-ct-v1.0.0",
                "ghcr.io/athndev/carbonpanel-controller-ct@sha256:" + "a" * 64):
            with self.assertRaises(mirror.MirrorError):
                mirror.validate_target_reference(reference, self.version)
        mirror.validate_target_reference(
            "ghcr.io/athndev/carbonpanel-controller-ct:" + self.version, self.version)

    def test_load_plan_refuses_a_foreign_target(self):
        bad = json.loads((self.out / "plan.json").read_text(encoding="utf-8"))
        bad["targets"][0]["reference"] = (
            "ghcr.io/athndev/carbonpanel:" + self.version)
        path = self.root / "bad-plan.json"
        path.write_text(json.dumps(bad), encoding="utf-8")
        with self.assertRaises(mirror.MirrorError):
            mirror.load_plan(path)
        self.archive.write_bytes(self.archive.read_bytes() + b"drift")
        with self.assertRaises(mirror.MirrorError):
            mirror.load_plan(self.out / "plan.json")

    def test_cli_plan_and_preflight_are_local_dry_runs(self):
        out = self.root / "cli-out"
        buffer = io.StringIO()
        with contextlib.redirect_stdout(buffer):
            self.assertEqual(mirror.main([
                "plan", "--layers", str(self.layers), "--version", self.version,
                "--source-sha", self.sha, "--created", self.created,
                "--out", str(out)]), 0)
        self.assertEqual(json.loads(buffer.getvalue())["version"], self.version)
        buffer = io.StringIO()
        with contextlib.redirect_stdout(buffer):
            self.assertEqual(mirror.main([
                "preflight", "--plan", str(out / "plan.json")]), 0)
        self.assertEqual(json.loads(buffer.getvalue())["action"], "dry-run")


class PushTests(MirrorFixture):
    def _fake(self, body):
        path = self.root / "fake-oras.py"
        path.write_text(body, encoding="utf-8")
        return [sys.executable, str(path)]

    def test_dry_run_never_invokes_oras(self):
        marker = self.root / "executed"
        oras = self._fake(
            "from pathlib import Path\n"
            "Path(%r).write_text('ran')\n" % str(marker))
        result = mirror.push_target(self.plan, "ghcr", oras, execute=False)
        self.assertEqual(result["action"], "dry-run")
        self.assertFalse(marker.exists())
        self.assertIn("--artifact-type", result["argv"])
        self.assertIn(self.plan["targets"][0]["reference"], result["argv"])
        self.assertNotIn("--force", result["argv"])
        self.assertEqual(result["argv"].count("--annotation"),
                         len(self.plan["annotations"]))
        for layer in self.plan["layers"]:
            self.assertIn(layer["title"] + ":" + layer["media_type"], result["argv"])
            self.assertNotIn(layer["path"] + ":" + layer["media_type"], result["argv"])
        dry = mirror.preflight_dry_run(self.plan)
        self.assertEqual(dry["action"], "dry-run")
        self.assertEqual(len(dry["targets"]), 2)

    def test_execute_refuses_missing_oras(self):
        missing = self.root / "does-not-exist-oras"
        with self.assertRaises(mirror.MirrorError):
            mirror.push_target(self.plan, "ghcr", [str(missing)], execute=True)

    def test_execute_parses_only_one_digest(self):
        digest = "sha256:" + "c" * 64
        oras = self._fake("print(%r)\n" % digest)
        result = mirror.push_target(self.plan, "dockerhub", oras, execute=True)
        self.assertEqual(result["action"], "pushed")
        self.assertEqual(result["digest"], digest)
        bad = self._fake("print('no digest here')\n")
        with self.assertRaises(mirror.MirrorError):
            mirror.push_target(self.plan, "ghcr", bad, execute=True)


class VerifyTests(MirrorFixture):
    def test_manifest_binding_refuses_drift(self):
        good = self.manifest()
        self.assertEqual(mirror.verify_manifest(self.plan, good)["status"], "PASS")
        for mutate in (
                lambda doc: doc.update(artifactType="application/vnd.example"),
                lambda doc: doc["config"].update(digest="sha256:" + "b" * 64),
                lambda doc: doc["layers"][0].update(digest="sha256:" + "b" * 64),
                lambda doc: doc["layers"][0]["annotations"].update(
                    {"org.opencontainers.image.title": "other.tar.zst"}),
                lambda doc: doc["annotations"].update(
                    {"org.opencontainers.image.revision": "b" * 40})):
            bad = json.loads(json.dumps(good))
            mutate(bad)
            with self.assertRaises(mirror.MirrorError):
                mirror.verify_manifest(self.plan, bad)

    def test_pulled_bytes_must_equal_the_verified_artifact(self):
        pulled = self.root / "pulled"
        pulled.mkdir()
        for name, source in (
                (mirror.ARCHIVE, self.archive),
                (mirror.CHECKSUM, self.checksum),
                (mirror.RECEIPT, self.receipt)):
            shutil.copy2(source, pulled / name)
        config = self.root / "pulled-config.json"
        shutil.copy2(self.plan["config"]["path"], config)
        self.assertEqual(mirror.verify_pulled(self.plan, pulled, config)["status"], "PASS")
        original = (pulled / mirror.ARCHIVE).read_bytes()
        (pulled / mirror.ARCHIVE).write_bytes(original + b"tamper")
        with self.assertRaises(mirror.MirrorError):
            mirror.verify_pulled(self.plan, pulled, config)
        (pulled / mirror.ARCHIVE).write_bytes(original)

    def test_extra_pulled_layer_is_refused(self):
        pulled = self.root / "pulled-extra"
        pulled.mkdir()
        for name, source in (
                (mirror.ARCHIVE, self.archive),
                (mirror.CHECKSUM, self.checksum),
                (mirror.RECEIPT, self.receipt)):
            shutil.copy2(source, pulled / name)
        config = self.root / "pulled-extra-config.json"
        shutil.copy2(self.plan["config"]["path"], config)
        (pulled / "unexpected.txt").write_text("no", encoding="utf-8")
        with self.assertRaises(mirror.MirrorError):
            mirror.verify_pulled(self.plan, pulled, config)

    def test_verify_remote_dry_run_and_execute_with_fake_oras(self):
        digest = "sha256:" + "d" * 64
        source_manifest = self.root / "source-manifest.json"
        source_manifest.write_text(json.dumps(self.manifest()), encoding="utf-8")
        log = self.root / "oras.log"
        fake = self.root / "fake-verify-oras.py"
        fake.write_text(
            "import json, os, shutil, sys\n"
            "args = sys.argv[1:]\n"
            "with open(os.environ['FAKE_LOG'], 'a', encoding='utf-8') as fh:\n"
            "    fh.write(' '.join(args) + '\\n')\n"
            "if args[:2] == ['manifest', 'fetch']:\n"
            "    if '--descriptor' in args:\n"
            "        print(json.dumps({'digest': os.environ['FAKE_DIGEST']}))\n"
            "    else:\n"
            "        shutil.copyfile(os.environ['FAKE_MANIFEST'], args[args.index('--output') + 1])\n"
            "elif args[0] == 'pull':\n"
            "    out = args[args.index('--output') + 1]\n"
            "    conf = args[args.index('--config') + 1]\n"
            "    for name in os.listdir(os.environ['FAKE_LAYERS']):\n"
            "        shutil.copyfile(os.path.join(os.environ['FAKE_LAYERS'], name),\n"
            "                        os.path.join(out, name))\n"
            "    shutil.copyfile(os.environ['FAKE_CONFIG'], conf)\n",
            encoding="utf-8")
        env = dict(os.environ, FAKE_LOG=str(log), FAKE_DIGEST=digest,
                   FAKE_MANIFEST=str(source_manifest),
                   FAKE_LAYERS=str(self.layers),
                   FAKE_CONFIG=self.plan["config"]["path"])
        old = dict(os.environ)
        try:
            os.environ.update(env)
            dry = mirror.verify_remote(self.plan, "ghcr", digest,
                                       [sys.executable, str(fake)],
                                       self.root / "verify-dry", execute=False)
            self.assertEqual(dry["action"], "dry-run")
            self.assertIn("--registry-config", dry["argv"]["pulls"]["anonymous"])
            self.assertNotIn("--registry-config", dry["argv"]["pulls"]["authenticated"])
            result = mirror.verify_remote(self.plan, "ghcr", digest,
                                          [sys.executable, str(fake)],
                                          self.root / "verify-live", execute=True)
            self.assertEqual(result["status"], "PASS")
            self.assertIn("anonymous-bytes", result["checks"])
            lines = log.read_text(encoding="utf-8").splitlines()
            self.assertEqual(len([line for line in lines if line.startswith("pull ")]), 2)
            self.assertTrue(any("--registry-config" in line for line in lines
                                if line.startswith("pull ")))
        finally:
            os.environ.clear()
            os.environ.update(old)


class PreflightTests(MirrorFixture):
    def test_absent_resume_private_and_refusals(self):
        targets = {target["name"]: target for target in self.plan["targets"]}
        good = self.manifest()
        digest = "sha256:" + "e" * 64
        cases = (
            ({"state": "absent"}, "publish"),
            ({"state": "present", "digest": digest, "manifest": good}, "resume"),
            ({"state": "present", "digest": digest,
              "manifest": {**good, "artifactType": "other"}}, "refuse"),
            ({"state": "private"}, "refuse"),
            ({"state": "unknown", "detail": "401"}, "refuse"),
        )
        for observation, action in cases:
            self.assertEqual(
                mirror.decide(self.plan, targets["ghcr"], observation)["action"], action)
        result = mirror.preflight(self.plan, {
            "ghcr": {"state": "absent"},
            "dockerhub": {"state": "present", "digest": digest, "manifest": good},
        })
        self.assertEqual([item["action"] for item in result["targets"]],
                         ["publish", "resume"])
        conflict = mirror.preflight(self.plan, {
            "ghcr": {"state": "present", "digest": digest, "manifest": good},
            "dockerhub": {"state": "present", "digest": "sha256:" + "f" * 64,
                          "manifest": good},
        })
        self.assertEqual([item["action"] for item in conflict["targets"]],
                         ["refuse", "refuse"])


if __name__ == "__main__":
    unittest.main()
