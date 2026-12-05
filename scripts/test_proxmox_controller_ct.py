#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""OSS-415 offline fixtures. No host CT, no downloads, no publication."""
import copy
import gzip
import hashlib
import io
import json
import os
import shutil
import tarfile
import tempfile
import types
import unittest
from pathlib import Path

from scripts import proxmox_controller_ct as ct


class ProvenanceTests(unittest.TestCase):
    def test_manifest_matches_trusted_sources(self):
        m = ct.load_manifest()
        result = ct.verify_manifest_against_repo(m)
        self.assertEqual(result["status"], "PASS")
        self.assertEqual(result["controller_digest"],
                         "sha256:ead260ef33c9a9fa8929097e4e50db02243e8889a74efeb95c8fda622862c001")
        self.assertEqual(result["base_suite"], "trixie")

    def test_pin_drift_is_refused(self):
        m = ct.load_manifest()
        for field, value in (
            ("version", "9.9.9"),
            ("commit", "0" * 40),
            ("ghcr_digest", "sha256:" + "1" * 64),
        ):
            mutated = copy.deepcopy(m)
            mutated["controller"][field] = value
            with self.assertRaises(ct.CtError):
                ct.verify_manifest_against_repo(mutated)
        base = copy.deepcopy(m)
        base["base"]["suite"] = "bookworm"
        with self.assertRaises(ct.CtError):
            ct.verify_manifest_against_repo(base)

    def test_moving_tag_refused(self):
        m = ct.load_manifest()
        m["controller"]["image"] = "atharvnaphade/carbonpanel:latest"
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8") as f:
            json.dump(m, f)
            path = f.name
        try:
            with self.assertRaises(ct.CtError):
                ct.load_manifest(path)
        finally:
            os.unlink(path)


class ArchiveTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        self.staging = self.root / "staging"
        ct.build_rootfs(self.staging, fixture=True)

    def tearDown(self):
        self.tmp.cleanup()

    def _archive(self):
        return ct.make_archive(self.staging, self.root / "ct.tar.zst", "controller-ct-v1.0.0")

    def test_enabled_firstboot_wants_link_required(self):
        out = self._archive()
        _, _, _, links = ct.archive_members(out["archive"], out["checksum"])
        self.assertIn(ct.WANTS_LINK, links)
        self.assertIn(links[ct.WANTS_LINK], (
            "../carbon-panel-ct-firstboot.service",
            "/etc/systemd/system/carbon-panel-ct-firstboot.service"))
        ct.verify_archive(out["archive"], out["checksum"])
        # Negative: remove only the enable symlink.
        self.staging.joinpath(ct.WANTS_LINK.lstrip("./")).unlink()
        out = self._archive()
        with self.assertRaises(ct.CtError):
            ct.verify_archive(out["archive"], out["checksum"])

    def test_require_real_receipt_gates(self):
        out = self._archive()
        with self.assertRaises(ct.CtError):
            ct.verify_archive(out["archive"], out["checksum"], require_real=True)
        packages = json.loads(ct.PACKAGES.read_text(encoding="utf-8"))["packages"]
        real = {
            "schema": "carbonpanel.proxmox-controller-ct.docker-receipt/v1",
            "signed_repo_required": True,
            "key_fingerprint": "9DC858229FC7DD38854AE2D88D81803C0EBFCD88",
            "fixture": False,
            "publishable": True,
            "base_suite": "trixie",
            "base_release_sha256": "f" * 64,
            "packages": packages,
            "package_sha256": {p: "a" * 64 for p in packages},
            "package_versions": {p: "1.2.3-1" for p in packages},
        }
        receipt_source = self.staging.parent / "docker-package-receipt.json"
        receipt_source.write_text(json.dumps(real), encoding="utf-8")
        out = self._archive()
        result = ct.verify_archive(out["archive"], out["checksum"], require_real=True)
        self.assertEqual(result["status"], "PASS")
        real["publishable"] = False
        receipt_source.write_text(json.dumps(real), encoding="utf-8")
        out = self._archive()
        with self.assertRaises(ct.CtError):
            ct.verify_archive(out["archive"], out["checksum"], require_real=True)

    def test_exact_env_patterns_only(self):
        for bad in ("./.env", "./opt/app/.env.production"):
            with self.assertRaises(ct.CtError):
                ct.check_member_name(bad)
        for good in ("./usr/share/man/man7/systemd.environment-generator.7.gz",
                     "./etc/environment", "./usr/lib/systemd/system/docker.socket"):
            ct.check_member_name(good)

    def test_normal_debian_links_are_allowed(self):
        out = self._archive()
        members, _, seen, links = ct.archive_members(out["archive"], out["checksum"])
        self.assertIn("./usr/sbin/arptables", seen)
        self.assertIn(
            "./etc/systemd/system/multi-user.target.wants/carbon-panel-ct-firstboot.service",
            seen)
        result = ct.verify_archive(out["archive"], out["checksum"])
        self.assertEqual(result["status"], "PASS")

    def test_link_ancestor_and_absolute_hardlink_refused(self):
        with self.assertRaises(ct.CtError):
            ct.check_symlink_ancestors(["./etc/alternatives/arptables/evil"],
                                        {"./etc/alternatives/arptables"})
        hardlink = types.SimpleNamespace(name="./usr/bin/docker", linkname="/etc/passwd")
        with self.assertRaises(ct.CtError):
            ct.check_link_target(hardlink, is_symlink=False)

    def test_zstd_roundtrip(self):
        payload = b"carbon-panel controller ct" * 100
        self.assertEqual(ct.zstd_decompress(ct.zstd_compress(payload)), payload)

    def test_archive_success(self):
        out = self._archive()
        result = ct.verify_archive(out["archive"], out["checksum"])
        self.assertEqual(result["status"], "PASS")
        self.assertTrue(result["fixture"])
        self.assertIn("@sha256:", result["image"])

    def test_checksum_and_layout_refusals(self):
        out = self._archive()
        (self.root / "ct.tar.zst").write_bytes(b"tampered")
        with self.assertRaises(ct.CtError):
            ct.verify_archive(out["archive"], out["checksum"])
        out = self._archive()
        unit = self.staging / "etc" / "systemd" / "system" / "carbon-panel-ct-firstboot.service"
        unit.write_text(unit.read_text(encoding="utf-8").replace(
            "After=network-online.target docker.service", "After=network.target"))
        out = self._archive()
        with self.assertRaises(ct.CtError):
            ct.verify_archive(out["archive"], out["checksum"])

    def test_forbidden_and_wrong_pin_refusals(self):
        out = self._archive()
        members, _, seen, links = ct.archive_members(out["archive"], out["checksum"])
        self.assertIn("./etc/", "".join(seen))
        with self.assertRaises(ct.CtError):
            ct.check_socket_path("./var/run/docker.sock")
        ct.check_socket_path("./usr/lib/systemd/system/docker.socket")
        members["./etc/enrollment-secret.bin"] = b"secret"
        with self.assertRaises(ct.CtError):
            ct.check_no_forbidden(members)
        # A real tampered archive (moving image tag) must fail verification.
        bad_stage = self.root / "bad-stage"
        try:
            shutil.copytree(self.staging, bad_stage, symlinks=True)
        except (OSError, shutil.Error):
            self.skipTest("platform cannot copy fixture symlinks without elevation")
        (bad_stage / "usr" / "local" / "share" / "carbon-panel" / "controller-image.txt").write_text(
            "atharvnaphade/carbonpanel:latest\n", encoding="utf-8")
        bad = ct.make_archive(bad_stage, self.root / "bad.tar.zst", "controller-ct-v1.0.0")
        with self.assertRaises(ct.CtError):
            ct.verify_archive(bad["archive"], bad["checksum"])

    def test_non_root_system_ownership_preserved(self):
        if not hasattr(os, "geteuid") or os.geteuid() != 0:
            self.skipTest("chown requires root in the owned fixture runner")
        target = self.staging / "etc" / "carbon-owner-check.conf"
        target.write_text("owned\n", encoding="utf-8")
        os.chown(target, 1000, 1000)
        out = self._archive()
        _, ownership, seen, _ = ct.archive_members(out["archive"], out["checksum"])
        self.assertIn("./bin", seen)
        uid, gid, mode, _, _ = ownership["./etc/carbon-owner-check.conf"]
        self.assertEqual(uid, 1000)
        self.assertEqual(gid, 1000)
        self.assertEqual(mode & 0o777, 0o644)

    def test_fixture_archive_is_not_publishable(self):
        out = self._archive()
        members, _, _, _ = ct.archive_members(out["archive"])
        receipt = json.loads(members[ct.RECEIPT])
        self.assertFalse(receipt["publishable"])
        self.assertTrue(receipt["signed_repo_required"])


class PreparedRootfsTests(unittest.TestCase):
    def test_real_overlay_with_missing_app_dirs(self):
        """The real debootstrap overlay has no /usr/local/share/carbon-panel."""
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            prepared = root / "prepared"
            (prepared / "etc" / "apt" / "trusted.gpg.d").mkdir(parents=True)
            (prepared / "etc" / "apt" / "trusted.gpg.d" / "debian-archive-key-13.gpg").write_bytes(b"key")
            key = root / "docker.gpg"
            key.write_bytes(b"binary-keyring")
            packages = json.loads((ct.PACKAGES).read_text(encoding="utf-8"))["packages"]
            receipt = root / "receipt.json"
            receipt.write_text(json.dumps({
                "schema": "carbonpanel.proxmox-controller-ct.docker-receipt/v1",
                "signed_repo_required": True,
                "key_fingerprint": "9DC858229FC7DD38854AE2D88D81803C0EBFCD88",
                "fixture": False,
                "publishable": True,
                "packages": packages,
                "package_sha256": {p: "a" * 64 for p in packages},
            }), encoding="utf-8")
            result = ct.build_rootfs(prepared, prepared_rootfs=prepared,
                                     docker_key=key, package_receipt=str(receipt))
            self.assertFalse(result["fixture"])
            self.assertTrue((prepared / "usr" / "local" / "share" / "carbon-panel" /
                             "install-carbon-panel.sh").is_file())
            self.assertTrue((prepared / "etc" / "systemd" / "system" /
                             "carbon-panel-ct-firstboot.service").is_file())
            self.assertTrue((prepared / "opt" / "carbon-panel").is_dir())
            self.assertTrue((prepared / "var" / "lib" / "carbon-panel-ct").is_dir())


class FirstBootTests(unittest.TestCase):
    def test_success_idempotence_and_refusals(self):
        m = ct.load_manifest()
        result = ct.run_firstboot_fixture(
            ct.FIRSTBOOT / "carbon-panel-ct-firstboot.sh",
            ct.ROOT / "scripts" / "proxmox" / "install-carbon-panel.sh",
            m["controller"]["image"])
        self.assertEqual(result["status"], "PASS")
        self.assertEqual(len(result["checks"]), 5)


class PublicationGateTests(unittest.TestCase):
    def setUp(self):
        self.sha = "a" * 40
        self.art = "b" * 64
        self.version = "controller-ct-v1.0.0"
        self.identity = f"oss-runtime {self.version} {self.sha[:12]} {self.art[:12]}"

    def test_stage_only_and_explicit_publish(self):
        stage = ct.publication_gate("workflow_dispatch", "refs/heads/main", self.sha,
                                    self.version, self.art, self.identity, False,
                                    main_sha=self.sha, ci_success=True)
        self.assertFalse(stage["allowed"])
        self.assertTrue(stage["stage_only"])
        ok = ct.publication_gate("workflow_dispatch", "refs/heads/main", self.sha,
                                 self.version, self.art, self.identity, True,
                                 main_sha=self.sha, ci_success=True)
        self.assertTrue(ok["allowed"])

    def test_every_guard_refuses(self):
        cases = (
            ("push", "refs/heads/main", self.sha, self.version, self.art, self.identity, True),
            ("workflow_dispatch", "refs/heads/codex", self.sha, self.version, self.art, self.identity, True),
            ("workflow_dispatch", "refs/heads/main", "xyz", self.version, self.art, self.identity, True),
            ("workflow_dispatch", "refs/heads/main", self.sha, "v1.0.0", self.art, self.identity, True),
            ("workflow_dispatch", "refs/heads/main", self.sha, self.version, "notsha", self.identity, True),
            ("workflow_dispatch", "refs/heads/main", self.sha, self.version, self.art, "someone else", True),
        )
        for case in cases:
            self.assertFalse(ct.publication_gate(*case, main_sha=self.sha, ci_success=True)["allowed"])
        self.assertFalse(ct.publication_gate("workflow_dispatch", "refs/heads/main", "b" * 40,
                                             self.version, self.art, self.identity, True,
                                             main_sha=self.sha, ci_success=True)["allowed"])
        self.assertFalse(ct.publication_gate("workflow_dispatch", "refs/heads/main", self.sha,
                                             self.version, self.art, self.identity, True,
                                             main_sha=self.sha, ci_success=False)["allowed"])


def _tar_bytes(entries):
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w") as tf:
        for name, data in entries:
            info = tarfile.TarInfo(name)
            info.size = len(data)
            info.mode = 0o755
            info.uid = 0
            info.gid = 0
            info.uname = ""
            info.gname = ""
            info.mtime = 0
            tf.addfile(info, io.BytesIO(data))
    return buf.getvalue()


def _oci_blob(tf, data):
    digest = hashlib.sha256(data).hexdigest()
    info = tarfile.TarInfo("blobs/sha256/" + digest)
    info.size = len(data)
    info.mtime = 0
    tf.addfile(info, io.BytesIO(data))
    return "sha256:" + digest


def _candidate_fixture(root):
    """Create a small but structurally real Linux archive and OCI image."""
    root = Path(root)
    version, commit = "9.9.9", "a" * 40
    tag = "carbonpanel-v" + version
    binaries = {"carbon-panel": b"fixture-panel-binary",
                "carbon-storage": b"fixture-storage-binary"}
    linux = root / ("carbon-panel_v%s_linux_amd64.tar.gz" % version)
    entries = [("BUILD-INFO.json", json.dumps({
        "version": "v" + version, "semver": version, "git_tag": tag,
        "commit": commit, "os": "linux", "arch": "amd64",
    }).encode())]
    entries += [(name, data) for name, data in binaries.items()]
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tf:
        for name, data in entries:
            info = tarfile.TarInfo(name)
            info.size = len(data)
            info.mode = 0o755
            info.mtime = 0
            tf.addfile(info, io.BytesIO(data))
    linux.write_bytes(buf.getvalue())

    layer_plain = _tar_bytes([
        ("app", b""),
        ("app/carbon-panel", binaries["carbon-panel"]),
        ("usr/local/bin/carbon-storage", binaries["carbon-storage"]),
    ])
    layer_packed = gzip.compress(layer_plain, mtime=0)
    diff_id = "sha256:" + hashlib.sha256(layer_plain).hexdigest()
    config = {
        "architecture": "amd64", "os": "linux",
        "config": {"Labels": {
            "org.opencontainers.image.version": version,
            "org.opencontainers.image.revision": commit,
        }},
        "rootfs": {"type": "layers", "diff_ids": [diff_id]},
    }
    config_raw = json.dumps(config, sort_keys=True).encode()
    config_digest = "sha256:" + hashlib.sha256(config_raw).hexdigest()
    manifest = {
        "schemaVersion": 2,
        "mediaType": "application/vnd.oci.image.manifest.v1+json",
        "config": {"mediaType": "application/vnd.oci.image.config.v1+json",
                   "digest": config_digest, "size": len(config_raw)},
        "layers": [{"mediaType": "application/vnd.oci.image.layer.v1.tar+gzip",
                    "digest": "sha256:" + hashlib.sha256(layer_packed).hexdigest(),
                    "size": len(layer_packed)}],
    }
    manifest_raw = json.dumps(manifest, sort_keys=True).encode()
    manifest_digest = "sha256:" + hashlib.sha256(manifest_raw).hexdigest()
    nested = {
        "schemaVersion": 2,
        "mediaType": "application/vnd.oci.image.index.v1+json",
        "manifests": [{"mediaType": "application/vnd.oci.image.manifest.v1+json",
                       "digest": manifest_digest, "size": len(manifest_raw),
                       "platform": {"architecture": "amd64", "os": "linux"}}],
    }
    nested_raw = json.dumps(nested, sort_keys=True).encode()
    distribution = "sha256:" + hashlib.sha256(nested_raw).hexdigest()
    oci = root / "image.oci.tar"
    with tarfile.open(oci, mode="w") as tf:
        for name, data in (("oci-layout", b'{"imageLayoutVersion":"1.0.0"}'),
                           ("index.json", json.dumps({
                               "schemaVersion": 2,
                               "mediaType": "application/vnd.oci.image.index.v1+json",
                               "manifests": [{"mediaType": nested["mediaType"],
                                              "digest": distribution,
                                              "size": len(nested_raw)}],
                           }, sort_keys=True).encode())):
            info = tarfile.TarInfo(name)
            info.size = len(data)
            info.mtime = 0
            tf.addfile(info, io.BytesIO(data))
        _oci_blob(tf, nested_raw)
        _oci_blob(tf, manifest_raw)
        _oci_blob(tf, config_raw)
        _oci_blob(tf, layer_packed)

    candidate = {
        "schema": ct.CANDIDATE_SCHEMA,
        "candidate": True,
        "artifact_version": "controller-ct-v%s-candidate.1" % version,
        "product": {
            "version": version, "tag": tag, "commit": commit,
            "stage_run": "12345", "stage_tag": tag, "stage_digest": distribution,
            "stage_receipt_sha256": "0" * 64,
            "release_manifest_sha256": "0" * 64,
            "checksums_sha256": "0" * 64,
        },
        "linux_archive": {
            "name": linux.name,
            "sha256": hashlib.sha256(linux.read_bytes()).hexdigest(),
            "os": "linux", "arch": "amd64",
            "binaries": {name: hashlib.sha256(data).hexdigest()
                         for name, data in binaries.items()},
        },
        "image": {
            "oci_archive": oci.name,
            "distribution_digest": distribution,
            "amd64_manifest_digest": manifest_digest,
            "config_digest": config_digest,
            "docker_archive_sha256": "0" * 64,
            "docker_archive_size": 1,
            "repo_tag": "carbonpanel-candidate:" + version,
        },
    }
    derived = ct.derive_docker_archive(candidate, oci, root / "provisional.tar")
    candidate["image"]["docker_archive_sha256"] = derived["sha256"]
    candidate["image"]["docker_archive_size"] = derived["size"]

    stage = root / "stage.json"
    stage.write_text(json.dumps({
        "run": "12345", "repo": "athNdev/carbonpanel", "workflow_sha": commit,
        "tag": tag, "commit": commit, "digest": distribution,
    }), encoding="utf-8")
    release = root / "release-manifest.json"
    release.write_text(json.dumps({
        "version": "v" + version, "commit": commit, "git_tag": tag,
        "semver": version,
        "artifacts": [{"name": linux.name, "sha256": candidate["linux_archive"]["sha256"]}],
    }), encoding="utf-8")
    checksums = root / "checksums.txt"
    checksums.write_text(
        "%s  %s\n%s  release-manifest.json\n" % (
            candidate["linux_archive"]["sha256"], linux.name,
            hashlib.sha256(release.read_bytes()).hexdigest()), encoding="utf-8")
    candidate["product"]["stage_receipt_sha256"] = hashlib.sha256(stage.read_bytes()).hexdigest()
    candidate["product"]["release_manifest_sha256"] = hashlib.sha256(release.read_bytes()).hexdigest()
    candidate["product"]["checksums_sha256"] = hashlib.sha256(checksums.read_bytes()).hexdigest()
    spec = root / "candidate.json"
    spec.write_text(json.dumps(candidate, indent=2), encoding="utf-8")
    return candidate, spec, linux, oci, stage, release, checksums


class CandidateTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = Path(self.tmp.name)
        (self.candidate, self.spec, self.linux, self.oci, self.stage,
         self.release, self.checksums) = _candidate_fixture(self.root)

    def tearDown(self):
        self.tmp.cleanup()

    def test_ledger_and_staged_inputs(self):
        c = ct.load_candidate(self.spec)
        result = ct.verify_candidate_inputs(
            c, linux_archive=self.linux, oci_archive=self.oci,
            stage_receipt=self.stage, checksums=self.checksums,
            release_manifest=self.release)
        self.assertEqual(result["status"], "PASS")
        self.assertTrue(result["candidate"])
        self.assertEqual(result["product_version"], "9.9.9")
        with self.assertRaises(ct.CtError):
            ct.verify_candidate_inputs(c)

    def test_stage_digest_must_match_image_distribution(self):
        c = ct.load_candidate(self.spec)
        self.assertEqual(c["product"]["stage_digest"], c["image"]["distribution_digest"])
        bad = copy.deepcopy(c)
        bad["product"]["stage_digest"] = "sha256:" + "3" * 64
        bad_spec = self.root / "mismatched-stage-digest.json"
        bad_spec.write_text(json.dumps(bad), encoding="utf-8")
        with self.assertRaisesRegex(ct.CtError, "stage_digest"):
            ct.load_candidate(bad_spec)
        with self.assertRaisesRegex(ct.CtError, "stage_digest"):
            ct.verify_candidate_inputs(bad, stage_receipt=self.stage, oci_archive=self.oci)

    def test_checked_in_2_2_0_candidate_ledger_validates(self):
        c = ct.load_candidate(ct.CANDIDATES / "2.2.0.json")
        self.assertEqual(c["product"]["version"], "2.2.0")
        self.assertEqual(c["product"]["stage_run"], "47457961992")
        self.assertEqual(c["product"]["commit"], "f465b1ab915125ea0d1216be5cadea7ce2d753d2")
        self.assertEqual(c["product"]["stage_digest"], c["image"]["distribution_digest"])

    def test_candidate_refusals_are_pinned(self):
        c = ct.load_candidate(self.spec)
        bad = copy.deepcopy(c)
        bad["product"]["stage_run"] = "99999"
        with self.assertRaises(ct.CtError):
            ct.verify_candidate_inputs(bad, stage_receipt=self.stage)
        bad = copy.deepcopy(c)
        bad["schema"] = "carbonpanel.proxmox-controller-ct.candidate/v2"
        with self.assertRaises(ct.CtError):
            ct.validate_candidate(bad)
        bad = copy.deepcopy(c)
        del bad["image"]["distribution_digest"]
        with self.assertRaises(ct.CtError):
            ct.validate_candidate(bad)

    def test_wrong_source_inputs_are_refused(self):
        c = ct.load_candidate(self.spec)
        bad = copy.deepcopy(c)
        bad["linux_archive"]["sha256"] = "1" * 64
        bad_spec = self.root / "bad.json"
        bad_spec.write_text(json.dumps(bad), encoding="utf-8")
        with self.assertRaises(ct.CtError):
            ct.verify_candidate_inputs(ct.load_candidate(bad_spec),
                                       linux_archive=self.linux)
        bad = copy.deepcopy(c)
        bad["product"]["commit"] = "b" * 40
        bad_spec.write_text(json.dumps(bad), encoding="utf-8")
        with self.assertRaises(ct.CtError):
            ct.verify_candidate_inputs(ct.load_candidate(bad_spec),
                                       stage_receipt=self.stage)
        bad = copy.deepcopy(c)
        bad["image"]["config_digest"] = "sha256:" + "2" * 64
        bad_spec.write_text(json.dumps(bad), encoding="utf-8")
        with self.assertRaises(ct.CtError):
            ct.verify_candidate_inputs(ct.load_candidate(bad_spec), oci_archive=self.oci)

    def test_candidate_archive_is_never_publishable(self):
        c = ct.load_candidate(self.spec)
        staging = self.root / "staging"
        ct.build_rootfs(staging, fixture=True, candidate=c, candidate_oci=self.oci)
        out = ct.make_archive(staging, self.root / "candidate.tar.zst",
                              c["artifact_version"], candidate=c)
        result = ct.verify_archive(out["archive"], out["checksum"], candidate=c)
        self.assertEqual(result["status"], "PASS")
        self.assertTrue(result["candidate"])
        with self.assertRaises(ct.CtError):
            ct.verify_archive(out["archive"], out["checksum"],
                              require_real=True, candidate=c)
        gate = ct.publication_gate(
            "workflow_dispatch", "refs/heads/main", "a" * 40,
            c["artifact_version"], "b" * 64,
            "oss-runtime %s %s %s" % (c["artifact_version"], "a" * 12, "b" * 12),
            True, main_sha="a" * 40, ci_success=True)
        self.assertFalse(gate["allowed"])
        self.assertIn("candidate", gate["reason"])

    def test_derived_docker_archive_is_deterministic(self):
        c = ct.load_candidate(self.spec)
        one = ct.derive_docker_archive(c, self.oci, self.root / "one.tar")
        two = ct.derive_docker_archive(c, self.oci, self.root / "two.tar")
        self.assertEqual(one["sha256"], two["sha256"])
        self.assertEqual(one["image_id"], c["image"]["config_digest"])
        with tarfile.open(one["archive"], mode="r:") as tf:
            manifest = json.loads(tf.extractfile("manifest.json").read())[0]
            self.assertEqual(manifest["Config"], c["image"]["config_digest"][7:] + ".json")

    def test_candidate_firstboot_loads_local_image(self):
        c = ct.load_candidate(self.spec)
        archive = self.root / "docker.tar"
        derived = ct.derive_docker_archive(c, self.oci, archive)
        result = ct.run_candidate_firstboot_fixture(
            ct.FIRSTBOOT / "carbon-panel-ct-firstboot.sh",
            ct.ROOT / "scripts" / "proxmox" / "install-carbon-panel.sh",
            c, archive.read_bytes())
        self.assertEqual(result["status"], "PASS")
        self.assertIn("no-pull", result["checks"])

    def test_derive_candidate_ledger_from_verified_inputs(self):
        derived = ct.derive_candidate_ledger(
            "9.9.9", "12345",
            linux_archive=self.linux, oci_archive=self.oci,
            stage_receipt=self.stage, checksums=self.checksums,
            release_manifest=self.release)
        expected = ct.load_candidate(self.spec)
        self.assertEqual(derived, expected)
        # Derived ledger must itself pass the normal verifier.
        result = ct.verify_candidate_inputs(
            derived, linux_archive=self.linux, oci_archive=self.oci,
            stage_receipt=self.stage, checksums=self.checksums,
            release_manifest=self.release)
        self.assertEqual(result["status"], "PASS")

    def test_derive_candidate_refuses_mismatched_stage_run(self):
        with self.assertRaises(ct.CtError):
            ct.derive_candidate_ledger(
                "9.9.9", "99999",
                linux_archive=self.linux, oci_archive=self.oci,
                stage_receipt=self.stage, checksums=self.checksums,
                release_manifest=self.release)


if __name__ == "__main__":
    unittest.main()
