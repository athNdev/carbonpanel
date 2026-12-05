#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""Offline fixtures for the bounded controller CT OCI mirror. No registry writes."""
import contextlib
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from scripts import ct_oci_mirror as mirror

# Set ORAS_BIN to exercise the real binary from a non-PATH location; otherwise
# the real-ORAS regression is skipped and the rest of the suite stays offline.
ORAS_BIN = os.environ.get("ORAS_BIN") or shutil.which("oras")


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

    def test_pulled_config_inside_output_is_exactly_ignored(self):
        pulled = self.root / "pulled-inside"
        pulled.mkdir()
        for name, source in (
                (mirror.ARCHIVE, self.archive),
                (mirror.CHECKSUM, self.checksum),
                (mirror.RECEIPT, self.receipt)):
            shutil.copy2(source, pulled / name)
        config = pulled / mirror.PULL_CONFIG
        shutil.copy2(self.plan["config"]["path"], config)
        self.assertEqual(
            mirror.verify_pulled(self.plan, pulled, config)["status"], "PASS")
        # Only the named config is skipped; any other extra JSON still refuses.
        (pulled / "other.json").write_text("{}\n", encoding="utf-8")
        with self.assertRaises(mirror.MirrorError):
            mirror.verify_pulled(self.plan, pulled, config)
        (pulled / "other.json").unlink()
        # The ignored config blob is still byte-checked against the plan.
        config.write_bytes(config.read_bytes() + b"tamper")
        with self.assertRaises(mirror.MirrorError):
            mirror.verify_pulled(self.plan, pulled, config)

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
            self.assertIn("@" + digest, " ".join(dry["argv"]["manifest"]))
            for argv in dry["argv"]["pulls"].values():
                out = Path(argv[argv.index("--output") + 1])
                conf = Path(argv[argv.index("--config") + 1])
                self.assertEqual(conf.resolve().parent, out.resolve())
                self.assertNotIn("--allow-path-traversal", argv)
            result = mirror.verify_remote(self.plan, "ghcr", digest,
                                          [sys.executable, str(fake)],
                                          self.root / "verify-live", execute=True)
            self.assertEqual(result["status"], "PASS")
            self.assertIn("anonymous-bytes", result["checks"])
            lines = log.read_text(encoding="utf-8").splitlines()
            self.assertEqual(len([line for line in lines if line.startswith("pull ")]), 2)
            fetches = [line for line in lines
                       if line.startswith("manifest fetch") and "--descriptor" not in line]
            self.assertEqual(len(fetches), 1)
            self.assertIn("@" + digest, fetches[0])
            self.assertTrue(any("--registry-config" in line for line in lines
                                if line.startswith("pull ")))
        finally:
            os.environ.clear()
            os.environ.update(old)

    def _verify_dockerhub(self, state):
        digest = "sha256:" + "d" * 64
        completed = subprocess.CompletedProcess([], 0, "", "")
        with mock.patch.object(
                mirror, "_manifest_descriptor",
                return_value={"state": "present", "digest": digest}), \
                mock.patch.object(
                    mirror, "_fetch_manifest",
                    return_value={"state": "present", "manifest": self.manifest()}), \
                mock.patch.object(mirror, "_run", return_value=completed), \
                mock.patch.object(mirror, "verify_pulled",
                                  return_value={"status": "PASS"}), \
                mock.patch.object(mirror, "dockerhub_tag_state",
                                  return_value=state):
            return mirror.verify_remote(
                self.plan, "dockerhub", digest, "oras",
                self.root / ("verify-public-" + state[0]), execute=True)

    def test_dockerhub_post_push_requires_public_tag_visibility(self):
        result = self._verify_dockerhub(("present", "visible anonymously"))
        self.assertIn("anonymous-tag-visibility", result["checks"])
        with self.assertRaises(mirror.MirrorError):
            self._verify_dockerhub(("unknown", "repository is private or absent"))
        with self.assertRaises(mirror.MirrorError):
            self._verify_dockerhub(("absent", "tag is not visible anonymously"))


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

    def test_dry_run_names_authenticated_probe_and_post_push_visibility(self):
        dry = mirror.preflight_dry_run(self.plan)
        dockerhub = next(item for item in dry["targets"]
                         if item["name"] == "dockerhub")
        self.assertIn("--descriptor", dockerhub["probe"])
        self.assertEqual(dockerhub["probe"][1:3], ["manifest", "fetch"])
        post = dockerhub["post_push_visibility"]
        self.assertEqual(post[0], "GET")
        self.assertIn("/tags/" + self.plan["targets"][1]["tag"] + "/", post[1])
        ghcr = next(item for item in dry["targets"] if item["name"] == "ghcr")
        self.assertNotIn("post_push_visibility", ghcr)


class DockerHubObservationTests(MirrorFixture):
    """Docker Hub pre-push state must come from the authenticated ORAS path."""

    def _target(self):
        return next(target for target in self.plan["targets"]
                    if target["name"] == "dockerhub")

    def _observe(self, descriptor, fetch=None):
        with mock.patch.object(mirror, "_manifest_descriptor",
                               return_value=descriptor), \
                mock.patch.object(mirror, "_fetch_manifest",
                                  return_value=fetch), \
                mock.patch.object(mirror, "dockerhub_tag_state",
                                  side_effect=AssertionError(
                                      "pre-push must not use the anonymous probe")):
            return mirror.observe_live(self._target(), "oras", "gh", self.root)

    def test_authenticated_404_for_absent_or_private_repo_is_publishable(self):
        target = self._target()
        # A private or not-yet-created repository 404s for the exact tag. The
        # authenticated descriptor is authoritative and must not consult the
        # anonymous probe before the push.
        observation = self._observe({"state": "absent", "detail": "404"})
        self.assertEqual(observation["state"], "absent")
        self.assertIn("authenticated 404", observation["detail"])
        decision = mirror.decide(self.plan, target, observation)
        self.assertEqual(decision["action"], "publish")

    def test_public_absent_tag_stays_publishable(self):
        target = self._target()

        class PublicRepository:
            status = 200

            def read(self):
                return b'{"is_private": false}'

            def __enter__(self):
                return self

            def __exit__(self, *_):
                return False

        def public_without_tag(request, timeout=20):
            if "/tags/" in request.full_url:
                raise mirror.urllib.error.HTTPError(
                    request.full_url, 404, "Not Found", {}, None)
            return PublicRepository()

        # A public repository without the tag still 404s anonymously; that is
        # expected and the authenticated absence decision must still publish.
        with mock.patch.object(mirror.urllib.request, "urlopen",
                               side_effect=public_without_tag):
            self.assertEqual(mirror.dockerhub_tag_state(target)[0], "absent")
        observation = self._observe({"state": "absent", "detail": "404"})
        self.assertEqual(observation["state"], "absent")
        self.assertEqual(mirror.decide(self.plan, target, observation)["action"],
                         "publish")

    def test_same_tag_different_digest_is_refused(self):
        target = self._target()
        other = self.manifest()
        other["annotations"]["org.opencontainers.image.revision"] = "b" * 40
        observation = self._observe(
            {"state": "present", "digest": "sha256:" + "f" * 64},
            fetch={"state": "present", "manifest": other})
        self.assertEqual(observation["state"], "present")
        decision = mirror.decide(self.plan, target, observation)
        self.assertEqual(decision["action"], "refuse")
        self.assertIn("does not match this exact artifact", decision["reason"])

    def test_authentication_failure_stays_unknown_and_refuses(self):
        target = self._target()
        observation = self._observe(
            {"state": "unknown", "detail": "401 Unauthorized"})
        self.assertEqual(observation["state"], "unknown")
        self.assertEqual(mirror.decide(self.plan, target, observation)["action"],
                         "refuse")


class DockerHubStateTests(MirrorFixture):
    def _response(self, payload, status=200):
        body = json.dumps(payload).encode("utf-8")

        class Response:
            def read(self):
                return body

            def __enter__(self):
                return self

            def __exit__(self, *_):
                return False

        response = Response()
        response.status = status
        return response

    def _not_found(self, url):
        return mirror.urllib.error.HTTPError(url, 404, "Not Found", {}, None)

    def _tag(self):
        return self.plan["targets"][1]

    def test_public_tag_is_present_and_public_404_is_absent(self):
        target = self._tag()

        def present(request, timeout=20):
            return self._response({"name": target["tag"]})

        with mock.patch.object(mirror.urllib.request, "urlopen", side_effect=present):
            state, _ = mirror.dockerhub_tag_state(target)
        self.assertEqual(state, "present")

        def public_without_tag(request, timeout=20):
            if "/tags/" in request.full_url:
                raise self._not_found(request.full_url)
            return self._response({"is_private": False})

        with mock.patch.object(mirror.urllib.request, "urlopen",
                               side_effect=public_without_tag):
            state, _ = mirror.dockerhub_tag_state(target)
        self.assertEqual(state, "absent")

    def test_private_or_unprovable_404_is_unknown_not_absent(self):
        target = self._tag()
        for repository, expected in (
                ({"is_private": True}, "unknown"),
                ({"is_private": None}, "unknown"),
                ({}, "unknown")):
            def probe(request, timeout=20, repository=repository):
                if "/tags/" in request.full_url:
                    raise self._not_found(request.full_url)
                return self._response(repository)

            with mock.patch.object(mirror.urllib.request, "urlopen", side_effect=probe):
                state, detail = mirror.dockerhub_tag_state(target)
            self.assertEqual(state, expected)
            self.assertIn("repository state", detail)

        def repository_absent(request, timeout=20):
            if "/tags/" in request.full_url:
                raise self._not_found(request.full_url)
            raise self._not_found(request.full_url)

        with mock.patch.object(mirror.urllib.request, "urlopen",
                               side_effect=repository_absent):
            state, detail = mirror.dockerhub_tag_state(target)
        self.assertEqual(state, "unknown")
        self.assertIn("private or absent", detail)

    def test_non_404_tag_status_is_unknown_without_visibility_probe(self):
        target = self._tag()
        calls = []

        def server_error(request, timeout=20):
            calls.append(request.full_url)
            raise mirror.urllib.error.HTTPError(request.full_url, 500, "boom", {}, None)

        with mock.patch.object(mirror.urllib.request, "urlopen",
                               side_effect=server_error):
            state, _ = mirror.dockerhub_tag_state(target)
        self.assertEqual(state, "unknown")
        self.assertEqual(len(calls), 1)


class GHCRStateTests(MirrorFixture):
    """GHCR absence comes from the authenticated descriptor, never an API 404."""

    def _target(self):
        return self.plan["targets"][0]

    def _gh_404(self):
        text = ("HTTP/2.0 404 Not Found\n"
                "Content-Type: application/json\n\n"
                '{"message":"Package not found.","status":"404"}\n')
        path = self.root / "fake-gh-404.py"
        path.write_text("import sys\nsys.stdout.write(%r)\n" % text,
                        encoding="utf-8")
        return [sys.executable, str(path)]

    def _oras(self, digest=None, manifest=None, error=None):
        path = self.root / "fake-ghcr-oras.py"
        lines = ["import json", "import shutil", "import sys",
                 "args = sys.argv[1:]"]
        if digest is not None:
            lines += [
                "if args[:2] == ['manifest', 'fetch']:",
                "    if '--descriptor' in args:",
                "        print(json.dumps({'digest': %r}))" % digest,
            ]
            if manifest is not None:
                lines += [
                    "    else:",
                    "        shutil.copyfile(%r, args[args.index('--output') + 1])"
                    % str(manifest),
                ]
            lines += ["    sys.exit(0)"]
        if error is not None:
            lines += ["sys.stderr.write(%r)" % error]
        lines += ["sys.exit(1)"]
        path.write_text("\n".join(lines) + "\n", encoding="utf-8")
        return [sys.executable, str(path)]

    def _observe(self, oras):
        return mirror.observe_live(self._target(), oras, self._gh_404(), self.root)

    def test_api_404_with_existing_authenticated_tag_never_publishes(self):
        target = self._target()
        self.assertEqual(
            mirror.github_package_state(target, self._gh_404())[0], "unknown")

        live = self.root / "live-tag.json"
        live.write_text(json.dumps(self.manifest()), encoding="utf-8")
        digest = "sha256:" + "c" * 64
        observation = self._observe(self._oras(digest=digest, manifest=live))
        self.assertEqual(observation["state"], "present")
        self.assertEqual(
            mirror.decide(self.plan, target, observation)["action"], "resume")

        drift = self.manifest()
        drift["annotations"]["org.opencontainers.image.revision"] = "b" * 40
        live.write_text(json.dumps(drift), encoding="utf-8")
        observation = self._observe(self._oras(digest=digest, manifest=live))
        self.assertEqual(observation["state"], "present")
        decision = mirror.decide(self.plan, target, observation)
        self.assertEqual(decision["action"], "refuse")
        self.assertIn("does not match this exact artifact", decision["reason"])

    def test_definitive_authenticated_descriptor_absence_publishes(self):
        target = self._target()
        for error in ("Error: %s: not found\n" % target["reference"],
                      "%s: not found\n" % target["reference"],
                      "MANIFEST_UNKNOWN: manifest unknown\n"):
            with self.subTest(error=error):
                observation = self._observe(self._oras(error=error))
                self.assertEqual(observation["state"], "absent")
                self.assertEqual(
                    mirror.decide(self.plan, target, observation)["action"],
                    "publish")

    def test_ambiguous_descriptor_failures_are_unknown_and_refuse(self):
        target = self._target()
        for error in (
                'Error: Get "https://ghcr.io/v2/athndev/'
                'carbonpanel-controller-ct/manifests/controller-ct-v1.0.0": '
                '404 Not Found\n',
                "HTTP 404 not found\n",
                "Error: %s: unauthorized: not found\n" % target["reference"],
                "Error: %s: manifest unknown: connection reset\n" %
                target["reference"],
                "Error: proxyconnect tcp: dial tcp 127.0.0.1:3128: "
                "404 Not Found\n",
                "Error: dial tcp 127.0.0.1:3128: connect: connection refused\n"):
            with self.subTest(error=error):
                observation = self._observe(self._oras(error=error))
                self.assertEqual(observation["state"], "unknown")
                self.assertEqual(
                    mirror.decide(self.plan, target, observation)["action"],
                    "refuse")


@unittest.skipUnless(ORAS_BIN, "real oras binary is required for this regression")
class RealOrasTests(MirrorFixture):
    """Offline real-ORAS OCI layout exercise of the exact pull shape."""

    def _run(self, argv, cwd=None):
        result = subprocess.run(argv, capture_output=True, text=True, cwd=cwd)
        self.assertEqual(result.returncode, 0, result.stderr or result.stdout)
        return result

    def test_oci_layout_pull_keeps_config_inside_output_and_verifies(self):
        layout = self.root / "layout"
        layout.mkdir()
        reference = str(layout) + ":" + self.version
        config = self.plan["config"]
        argv = [ORAS_BIN, "push", "--oci-layout", reference,
                "--artifact-type", self.plan["artifact_type"],
                "--config", config["path"] + ":" + config["media_type"]]
        for key, value in sorted(self.plan["annotations"].items()):
            argv += ["--annotation", key + "=" + value]
        for layer in self.plan["layers"]:
            argv.append(layer["title"] + ":" + layer["media_type"])
        self._run(argv, cwd=self.plan["layers_dir"])

        out_dir = self.root / "layout-pull"
        out_dir.mkdir()
        pull = mirror._pull_argv(self.plan, self.plan["targets"][0],
                                 "sha256:" + "0" * 64, out_dir)
        config_path = Path(pull[pull.index("--config") + 1])
        self.assertEqual(config_path.resolve(), (out_dir / mirror.PULL_CONFIG).resolve())
        self.assertEqual(config_path.resolve().parent, out_dir.resolve())
        self.assertNotIn("--allow-path-traversal", pull)
        # The same pull flags target the local OCI layout instead of a registry.
        pull[-1] = reference
        pull.insert(-1, "--oci-layout")
        self._run([ORAS_BIN] + pull)

        self.assertTrue(config_path.is_file())
        self.assertEqual(
            mirror.verify_pulled(self.plan, out_dir, config_path)["status"], "PASS")
        for layer in self.plan["layers"]:
            self.assertEqual(mirror.sha256_file(out_dir / layer["title"]),
                             layer["sha256"])


class WorkflowContractTests(unittest.TestCase):
    def setUp(self):
        try:
            import yaml
        except ModuleNotFoundError:
            # Keep the Debian-rootfs qualification job independent of PyYAML;
            # the release-tools CI job (which already tests YAML contracts)
            # executes these assertions.
            self.skipTest("PyYAML is required for workflow contract assertions")
        self.root = mirror.ROOT
        self.workflow = yaml.safe_load(
            (self.root / mirror.WORKFLOW).read_text(encoding="utf-8"))
        self.ci = yaml.safe_load(
            (self.root / ".github/workflows/ci.yml").read_text(encoding="utf-8"))
        self.jobs = self.workflow["jobs"]

    def _index(self, steps, fragment):
        return next(i for i, step in enumerate(steps)
                    if fragment in (step.get("name") or ""))

    def test_qualification_and_fast_ci_run_the_oci_mirror_tests(self):
        qualify = self.jobs["qualify"]["steps"]
        fixtures = next(step for step in qualify
                        if "Targeted fixtures" in (step.get("name") or ""))
        self.assertIn("python3 -m unittest", fixtures["run"])
        for module in ("scripts.test_proxmox_controller_ct",
                       "scripts.test_ct_oci_mirror",
                       "scripts.test_ct_release_draft_gate"):
            self.assertIn(module, fixtures["run"])
        release_tools = self.ci["jobs"]["release-tools"]
        commands = [step.get("run", "") for step in release_tools["steps"]]
        self.assertTrue(any("scripts.test_ct_oci_mirror" in command
                            for command in commands))

    def test_publication_requires_explicit_dispatch_and_publish(self):
        triggers = self.workflow.get("on") or self.workflow.get(True)
        self.assertEqual(set(triggers), {"pull_request", "workflow_dispatch"})
        self.assertNotIn("push", triggers)
        self.assertNotIn("schedule", triggers)
        self.assertEqual(self.jobs["gate"]["if"],
                         "github.event_name == 'workflow_dispatch' && inputs.publish == true")
        self.assertEqual(self.jobs["publish-oci"]["if"],
                         "needs.gate.outputs.allowed == 'true'")
        self.assertIn("gate", self.jobs["publish-oci"]["needs"])

    def test_registry_write_permission_is_publish_only(self):
        self.assertEqual(self.workflow["permissions"], {"contents": "read"})
        self.assertEqual(self.jobs["publish-oci"]["permissions"], {
            "contents": "read", "actions": "read", "packages": "write"})
        for name, job in self.jobs.items():
            if name == "publish-oci":
                continue
            self.assertNotIn("packages", job.get("permissions", {}), name)
        self.assertEqual(self.jobs["gate"]["permissions"],
                         {"contents": "read", "actions": "read"})
        self.assertEqual(self.jobs["publish-select"]["permissions"],
                         {"contents": "write"})

    def test_credentials_fail_closed_before_registry_login(self):
        steps = self.jobs["publish-oci"]["steps"]
        credential = self._index(steps, "Fail closed without registry credentials")
        docker_login = self._index(steps, "Sign in to Docker Hub")
        ghcr_login = self._index(steps, "Sign in to the linked GitHub container registry")
        self.assertLess(credential, docker_login)
        self.assertLess(credential, ghcr_login)
        step = steps[credential]
        self.assertNotEqual(step.get("continue-on-error"), True)
        for variable in ("DOCKER_HUB_USERNAME", "DOCKER_HUB_PASSWORD", "GHCR_TOKEN"):
            self.assertIn('test -n "$%s"' % variable, step["run"])
        self.assertIn("exit 1", step["run"])
        self.assertIn("secrets.DOCKER_HUB_USERNAME", step["env"]["DOCKER_HUB_USERNAME"])
        self.assertIn("secrets.DOCKER_HUB_PASSWORD", step["env"]["DOCKER_HUB_PASSWORD"])
        self.assertIn("github.token", step["env"]["GHCR_TOKEN"])

    def test_preflight_refusal_is_printed_and_evidence_excludes_layers(self):
        steps = self.jobs["publish-oci"]["steps"]
        preflight = next(step for step in steps
                         if "preflight" in (step.get("name") or "").lower())
        self.assertIn("status=0", preflight["run"])
        self.assertIn("|| status=$?", preflight["run"])
        self.assertIn('cat "$RUNNER_TEMP/ct-oci/preflight.json"', preflight["run"])
        self.assertIn('test "$status" -eq 0', preflight["run"])
        upload = next(step for step in steps if "Upload the OCI mirror evidence" in
                      (step.get("name") or ""))
        self.assertEqual(upload.get("if"), "always()")
        self.assertEqual(upload["with"].get("if-no-files-found"), "warn")
        path = upload["with"]["path"]
        self.assertIn("ct-oci/*.json", path)
        self.assertIn("verify-*/*/config.json", path)
        self.assertIn("verify-*/*/*.sha256", path)
        self.assertNotIn("package-receipt", path)
        for line in path.splitlines():
            self.assertFalse(line.strip().endswith("verify-*/"),
                             "full pulled layer directories must not be uploaded")


if __name__ == "__main__":
    unittest.main()
