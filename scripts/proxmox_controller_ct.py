#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""OSS-415: build and verify an importable, unprivileged amd64 system CT rootfs
for the Carbon Panel CONTROLLER.

Offline by default. Real upstream bytes (pinned Ubuntu rootfs, signed Docker
key and package receipt) are *inputs* checked here; downloads and chroot work
belong to the owned disposable runner in the workflow. Nothing in this module
publishes, provisions a host, or touches a host Docker socket.
"""
import argparse
import copy
import ctypes
import gzip
import hashlib
import io
import json
import os
import posixpath
import re
import shutil
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LANE = ROOT / "packaging" / "proxmox-controller-ct"
MANIFEST = LANE / "manifest.json"
PACKAGES = LANE / "docker-packages.json"
FIRSTBOOT = LANE / "firstboot"
CANDIDATES = LANE / "candidates"
SHA256 = re.compile(r"^[0-9a-f]{64}$")
FULL_SHA = re.compile(r"^[0-9a-f]{40}$")
PRODUCT_VERSION = re.compile(r"^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$")
VERSION = re.compile(r"^controller-ct-v\d+\.\d+\.\d+$")
CANDIDATE_VERSION = re.compile(r"^controller-ct-v\d+\.\d+\.\d+-candidate\.\d+$")
CANDIDATE_SCHEMA = "carbonpanel.proxmox-controller-ct.candidate/v1"
CANDIDATE_SPEC = "./usr/local/share/carbon-panel/candidate.json"
CANDIDATE_IMAGE_ARCHIVE = "./usr/local/share/carbon-panel/controller-image.docker.tar"
CANDIDATE_IMAGE_SHA = CANDIDATE_IMAGE_ARCHIVE + ".sha256"
OCI_LAYER_GZIP = frozenset({
    "application/vnd.oci.image.layer.v1.tar+gzip",
    "application/vnd.docker.image.rootfs.diff.tar.gzip",
})
# Prefer the resolved GNU tar path: on Windows, CreateProcess searches System32
# before PATH and would otherwise pick bsdtar, which lacks --sort/--acls/--xattrs.
TAR = os.environ.get("CARBONPANEL_TAR") or shutil.which("tar") or "tar"
PLACEHOLDER = re.compile(r"^(changeme|todo|placeholder|xxx+|0{8,})$", re.I)
# Exact path/basename patterns only. Substring matching wrongly rejected
# legitimate shipped assets such as systemd.environment-generator.7.gz.
FORBIDDEN_SOCKETS = frozenset({"./var/run/docker.sock", "./run/docker.sock"})
FORBIDDEN_PATHS = frozenset({
    "./etc/machine-id", "./var/lib/dbus/machine-id",
    "./var/lib/carbon-node/enrollment/enrollment-secret.bin",
    "./var/lib/carbon-panel/enrollment/enrollment-secret.bin",
})
FORBIDDEN_BASENAMES = frozenset({
    "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519",
    "enrollment-secret.bin", "enrollment_secret.bin",
    "seed-manifest.json", "level.dat",
})
SSH_HOST_KEY = re.compile(r"^ssh_host_(rsa|dsa|ecdsa|ed25519)_key$")
REQUIRED = (
    "./usr/lib/os-release",
    "./etc/systemd/system/carbon-panel-ct-firstboot.service",
    "./usr/local/sbin/carbon-panel-ct-firstboot",
    "./usr/local/share/carbon-panel/install-carbon-panel.sh",
    "./usr/local/share/carbon-panel/controller-image.txt",
    "./usr/share/carbon-panel/metadata.json",
    "./usr/share/carbon-panel/docker-package-receipt.json",
)
METADATA = "./usr/share/carbon-panel/metadata.json"
RECEIPT = "./usr/share/carbon-panel/docker-package-receipt.json"
IMAGE_PIN = "./usr/local/share/carbon-panel/controller-image.txt"
UNIT = "./etc/systemd/system/carbon-panel-ct-firstboot.service"
WANTS_LINK = "./etc/systemd/system/multi-user.target.wants/carbon-panel-ct-firstboot.service"


class CtError(RuntimeError):
    pass


def sha256_file(path):
    h = hashlib.sha256()
    with Path(path).open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def load_manifest(path=None):
    m = json.loads(Path(path or MANIFEST).read_text(encoding="utf-8"))
    if m.get("schema") != "carbonpanel.proxmox-controller-ct.manifest/v1":
        raise CtError("unexpected manifest schema")
    if m.get("version_domain") != "controller-ct-v":
        raise CtError("artifact must use the independent controller-ct-v domain")
    if m["base"].get("distro") != "debian":
        raise CtError("unsupported base profile")
    image = m["controller"].get("image", "")
    if "@sha256:" not in image or ":latest" in image:
        raise CtError("controller image must be name@sha256 digest, never a moving tag")
    digest = image.split("@sha256:", 1)[1]
    if SHA256.fullmatch(digest) is None:
        raise CtError("controller image digest is not 64-hex")
    if digest != m["controller"]["ghcr_digest"].removeprefix("sha256:"):
        raise CtError("Docker Hub and GHCR digests disagree")
    if m["runtime"]["apt_key_fingerprint"].replace(" ", "").upper() != "9DC858229FC7DD38854AE2D88D81803C0EBFCD88":
        raise CtError("unexpected Docker signing key fingerprint")
    return m


def verify_manifest_against_repo(manifest=None):
    """Fail closed unless the manifest agrees with checked-in trusted sources."""
    m = manifest or load_manifest()
    versions = json.loads((ROOT / "docs" / "version-index.json").read_text(encoding="utf-8"))
    stable = versions["stable"]
    c = m["controller"]
    for key in ("version", "commit"):
        if c[key] != stable[key]:
            raise CtError("controller %s disagrees with version-index.json" % key)
    if stable["digest"].removeprefix("sha256:") not in c["image"]:
        raise CtError("controller digest disagrees with version-index.json")
    if c["ghcr_digest"] != stable["digest"]:
        raise CtError("GHCR digest disagrees with canonical Stable contract")
    if SHA256.fullmatch(c["amd64_manifest_digest"].removeprefix("sha256:")) is None:
        raise CtError("amd64 manifest digest is not a full 64-hex digest")
    base = m["base"]
    if base["distro"] != "debian" or base["suite"] != "trixie" or base["arch"] != "amd64":
        raise CtError("base must be the signed Debian 13 amd64 trixie archive")
    if base["archive_url"] != "https://deb.debian.org/debian" or "--force-check-gpg" not in base["sig_verification"]:
        raise CtError("base archive must be signature-verified by debootstrap")
    if m["runtime"]["apt_repo"] != "https://download.docker.com/linux/debian" or m["runtime"]["apt_suite"] != "trixie":
        raise CtError("Docker upstream repo must match the Debian base suite")
    return {
        "status": "PASS",
        "controller_version": c["version"],
        "controller_commit": c["commit"],
        "controller_digest": stable["digest"],
        "base_suite": base["suite"],
        "base_sig_verification": base["sig_verification"],
    }


# --- Explicit 2.x candidate rehearsal ---------------------------------------
# A candidate never changes docs/version-index.json or the Stable manifest. Its
# product inputs are pinned in a checked-in ledger and the resulting CT is
# build-only, non-publishable and uses its own version suffix that the
# publication gate always refuses.

def load_candidate(path):
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    return validate_candidate(data)


def validate_candidate(c):
    if not isinstance(c, dict) or c.get("schema") != CANDIDATE_SCHEMA:
        raise CtError("unexpected candidate schema")
    if c.get("candidate") is not True:
        raise CtError("candidate ledger must be explicitly marked candidate=true")
    artifact = c.get("artifact_version", "")
    if CANDIDATE_VERSION.fullmatch(artifact) is None:
        raise CtError("candidate artifact version must use controller-ct-vX.Y.Z-candidate.N")
    product = c.get("product") or {}
    version = product.get("version", "")
    if PRODUCT_VERSION.fullmatch(version) is None:
        raise CtError("candidate product version must be X.Y.Z")
    if artifact != "controller-ct-v%s-candidate.%s" % (
            version, artifact.rsplit("-candidate.", 1)[-1]):
        raise CtError("candidate artifact version does not match the product version")
    if product.get("tag") != "carbonpanel-v%s" % version:
        raise CtError("candidate product tag does not match the product version")
    if FULL_SHA.fullmatch(product.get("commit", "")) is None:
        raise CtError("candidate commit must be a full 40-hex SHA")
    if not re.fullmatch(r"[1-9][0-9]*", str(product.get("stage_run", ""))):
        raise CtError("candidate stage run must be a numeric workflow run id")
    if product.get("stage_tag") != product["tag"]:
        raise CtError("candidate stage tag does not match the product tag")
    stage_digest = product.get("stage_digest", "")
    if not stage_digest.startswith("sha256:") or SHA256.fullmatch(stage_digest[7:]) is None:
        raise CtError("candidate stage_digest must be a sha256 digest")
    for field in ("stage_receipt_sha256", "release_manifest_sha256", "checksums_sha256"):
        if SHA256.fullmatch(product.get(field, "")) is None:
            raise CtError("candidate %s must be a full SHA-256" % field)
    linux = c.get("linux_archive") or {}
    expected_name = "carbon-panel_v%s_linux_amd64.tar.gz" % version
    if linux.get("name") != expected_name:
        raise CtError("candidate Linux archive name is not the pinned linux/amd64 bundle")
    if linux.get("os") != "linux" or linux.get("arch") != "amd64":
        raise CtError("candidate CT requires the linux/amd64 staged archive")
    if SHA256.fullmatch(linux.get("sha256", "")) is None:
        raise CtError("candidate Linux archive needs an exact SHA-256")
    binaries = linux.get("binaries") or {}
    for name in ("carbon-panel", "carbon-storage"):
        if SHA256.fullmatch(binaries.get(name, "")) is None:
            raise CtError("candidate Linux archive is missing the %s hash" % name)
    image = c.get("image") or {}
    for field in ("distribution_digest", "amd64_manifest_digest", "config_digest"):
        digest = image.get(field, "")
        if not digest.startswith("sha256:") or SHA256.fullmatch(digest[7:]) is None:
            raise CtError("candidate image %s must be a sha256 digest" % field)
    if SHA256.fullmatch(image.get("docker_archive_sha256", "")) is None:
        raise CtError("candidate image needs the derived Docker archive SHA-256")
    if not isinstance(image.get("docker_archive_size"), int) or image["docker_archive_size"] <= 0:
        raise CtError("candidate image needs the derived Docker archive size")
    if not re.fullmatch(r"[a-z0-9][a-z0-9._/-]*:[A-Za-z0-9._-]+", image.get("repo_tag", "")):
        raise CtError("candidate image repo tag is not a valid local tag")
    if stage_digest != image["distribution_digest"]:
        raise CtError("candidate stage_digest does not match the image distribution_digest")
    if c.get("publishable") is not None:
        raise CtError("candidate ledgers must not carry a publishable claim")
    return c


def _sha256_bytes(data):
    return hashlib.sha256(data).hexdigest()


def _check_sha(label, digest, data):
    if SHA256.fullmatch(digest or "") is None:
        raise CtError(label + " is not a full SHA-256")
    if _sha256_bytes(data) != digest:
        raise CtError(label + " checksum mismatch")
    return True


def _load_linux_archive(c, path):
    path = Path(path)
    if not path.is_file():
        raise CtError("candidate Linux archive is missing: " + str(path))
    data = path.read_bytes()
    _check_sha("candidate Linux archive", c["linux_archive"]["sha256"], data)
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:gz") as tf:
        names = set(tf.getnames())
        if "BUILD-INFO.json" not in names:
            raise CtError("candidate Linux archive has no BUILD-INFO.json")
        info = json.loads(tf.extractfile("BUILD-INFO.json").read())
        if str(info.get("version", "")).lstrip("v") != c["product"]["version"]:
            raise CtError("candidate Linux archive version does not match the ledger")
        if info.get("semver") != c["product"]["version"] or info.get("git_tag") != c["product"]["tag"]:
            raise CtError("candidate Linux archive semver/tag does not match the ledger")
        if info.get("commit") != c["product"]["commit"]:
            raise CtError("candidate Linux archive commit does not match the ledger")
        if info.get("os") != "linux" or info.get("arch") != "amd64":
            raise CtError("candidate Linux archive is not linux/amd64")
        for name in ("carbon-panel", "carbon-storage"):
            if name not in names:
                raise CtError("candidate Linux archive is missing " + name)
            _check_sha("candidate Linux " + name,
                       c["linux_archive"]["binaries"][name], tf.extractfile(name).read())
    return {"name": path.name, "sha256": c["linux_archive"]["sha256"],
            "version": c["product"]["version"], "commit": c["product"]["commit"]}


def _load_checksums(c, path):
    data = Path(path).read_bytes()
    _check_sha("candidate checksums", c["product"]["checksums_sha256"], data)
    entries = {}
    for line in data.decode("utf-8").splitlines():
        parts = line.split()
        if len(parts) >= 2:
            entries[parts[-1].lstrip("*")] = parts[0]
    for name in (c["linux_archive"]["name"], "release-manifest.json"):
        if entries.get(name) is None:
            raise CtError("candidate checksums.txt is missing " + name)
    if entries[c["linux_archive"]["name"]] != c["linux_archive"]["sha256"]:
        raise CtError("candidate checksums.txt disagrees with the Linux archive pin")
    if entries["release-manifest.json"] != c["product"]["release_manifest_sha256"]:
        raise CtError("candidate checksums.txt disagrees with the release manifest pin")
    return entries


def _load_release_manifest(c, path):
    data = Path(path).read_bytes()
    _check_sha("candidate release manifest", c["product"]["release_manifest_sha256"], data)
    manifest = json.loads(data)
    if manifest.get("version") != "v" + c["product"]["version"]:
        raise CtError("candidate release manifest version does not match the ledger")
    if manifest.get("commit") != c["product"]["commit"]:
        raise CtError("candidate release manifest commit does not match the ledger")
    if manifest.get("git_tag") != c["product"]["tag"] or manifest.get("semver") != c["product"]["version"]:
        raise CtError("candidate release manifest tag does not match the ledger")
    names = {item.get("name"): item for item in manifest.get("artifacts", []) if isinstance(item, dict)}
    item = names.get(c["linux_archive"]["name"])
    if not item or item.get("sha256") != c["linux_archive"]["sha256"]:
        raise CtError("candidate release manifest does not bind the Linux archive")
    return {"version": manifest["version"], "commit": manifest["commit"]}


def _load_stage_receipt(c, path):
    data = Path(path).read_bytes()
    _check_sha("candidate stage receipt", c["product"]["stage_receipt_sha256"], data)
    receipt = json.loads(data)
    expected = {
        "run": str(c["product"]["stage_run"]),
        "repo": "athNdev/carbonpanel",
        "workflow_sha": c["product"]["commit"],
        "tag": c["product"]["stage_tag"],
        "commit": c["product"]["commit"],
        "digest": c["product"]["stage_digest"],
    }
    if receipt != expected:
        raise CtError("candidate stage receipt does not match the exact staged release")
    return receipt


def _oci_platform(c, path):
    """Read and verify the OCI layout, returning the amd64 manifest/config/layers."""
    path = Path(path)
    if not path.is_file():
        raise CtError("candidate OCI archive is missing: " + str(path))
    with tarfile.open(path, mode="r:") as tf:
        names = set(tf.getnames())
        if "index.json" not in names or "oci-layout" not in names:
            raise CtError("candidate image is not an OCI archive")
        layout = json.loads(tf.extractfile("oci-layout").read())
        if layout.get("imageLayoutVersion") != "1.0.0":
            raise CtError("unsupported OCI image layout version")
        index = json.loads(tf.extractfile("index.json").read())

        def blob(digest):
            raw = tf.extractfile("blobs/sha256/" + digest[7:]).read()
            _check_sha("OCI blob " + digest[:19], digest[7:], raw)
            return raw

        nested_entry = None
        for entry in index.get("manifests", []):
            raw = blob(entry["digest"])
            if entry["digest"] != c["image"]["distribution_digest"]:
                continue
            data = json.loads(raw)
            if any(m.get("platform", {}).get("architecture") == c["linux_archive"]["arch"]
                   and m.get("platform", {}).get("os") == c["linux_archive"]["os"]
                   for m in data.get("manifests", [])):
                nested_entry = data
                break
        if nested_entry is None:
            raise CtError("candidate OCI archive does not contain the pinned distribution index")
        manifest_entry = next(
            m for m in nested_entry["manifests"]
            if m.get("platform", {}).get("architecture") == c["linux_archive"]["arch"]
            and m.get("platform", {}).get("os") == c["linux_archive"]["os"])
        if manifest_entry["digest"] != c["image"]["amd64_manifest_digest"]:
            raise CtError("candidate amd64 manifest digest does not match the ledger")
        manifest_raw = blob(manifest_entry["digest"])
        manifest = json.loads(manifest_raw)
        if manifest["config"]["digest"] != c["image"]["config_digest"]:
            raise CtError("candidate image config digest does not match the ledger")
        config_raw = blob(manifest["config"]["digest"])
        config = json.loads(config_raw)
        if config.get("architecture") != "amd64" or config.get("os") != "linux":
            raise CtError("candidate OCI config is not linux/amd64")
        labels = (config.get("config") or {}).get("Labels") or {}
        if labels.get("org.opencontainers.image.version") != c["product"]["version"]:
            raise CtError("candidate OCI image version label does not match the ledger")
        if labels.get("org.opencontainers.image.revision") != c["product"]["commit"]:
            raise CtError("candidate OCI image revision label does not match the ledger")
        layers = []
        for layer in manifest.get("layers", []):
            if layer.get("mediaType") not in OCI_LAYER_GZIP:
                raise CtError("candidate image uses an unsupported layer media type")
            packed = blob(layer["digest"])
            layers.append((layer, gzip.decompress(packed)))
        diff_ids = config.get("rootfs", {}).get("diff_ids") or []
        if len(diff_ids) != len(layers):
            raise CtError("candidate image layer count does not match the config")
        for diff, (_, plain) in zip(diff_ids, layers):
            _check_sha("candidate layer diff id", diff[7:], plain)
        seen = {}
        for _, plain in layers:
            with tarfile.open(fileobj=io.BytesIO(plain), mode="r:") as layer_tf:
                for member in layer_tf:
                    if member.name in ("app/carbon-panel", "usr/local/bin/carbon-storage"):
                        seen[member.name] = hashlib.sha256(
                            layer_tf.extractfile(member).read()).hexdigest()
        if seen.get("app/carbon-panel") != c["linux_archive"]["binaries"]["carbon-panel"]:
            raise CtError("candidate image carbon-panel differs from the staged Linux archive")
        if seen.get("usr/local/bin/carbon-storage") != c["linux_archive"]["binaries"]["carbon-storage"]:
            raise CtError("candidate image carbon-storage differs from the staged Linux archive")
    return {"manifest": manifest, "config": config, "layers": layers,
            "config_digest": manifest["config"]["digest"]}


def _write_docker_archive(c, oci_path, out_path):
    """Write the normalized Docker archive and return its identity."""
    out_path = Path(out_path)
    parsed = _oci_platform(c, oci_path)
    manifest = parsed["manifest"]
    with tarfile.open(oci_path, mode="r:") as tf:
        config_raw = tf.extractfile("blobs/sha256/" + manifest["config"]["digest"][7:]).read()
    config_hex = manifest["config"]["digest"][7:]
    diff_ids = parsed["config"]["rootfs"]["diff_ids"]
    docker_manifest = [{
        "Config": config_hex + ".json",
        "RepoTags": [c["image"]["repo_tag"]],
        "Layers": [d[7:] + "/layer.tar" for d in diff_ids],
    }]
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with tarfile.open(out_path, "w", format=tarfile.USTAR_FORMAT) as out:
        def add(name, data):
            info = tarfile.TarInfo(name)
            info.size = len(data)
            info.mode = 0o644
            info.uid = 0
            info.gid = 0
            info.uname = ""
            info.gname = ""
            info.mtime = 0
            out.addfile(info, io.BytesIO(data))

        add("manifest.json", json.dumps(docker_manifest, separators=(",", ":")).encode())
        add(config_hex + ".json", config_raw)
        for diff, (_, plain) in zip(diff_ids, parsed["layers"]):
            add(diff[7:] + "/layer.tar", plain)
    return {"archive": str(out_path), "sha256": sha256_file(out_path),
            "size": out_path.stat().st_size, "image_id": parsed["config_digest"]}


def oci_to_docker_archive(c, oci_path, out_path):
    """Convert the pinned OCI image to a deterministic single-platform Docker archive.

    The conversion is pure Python and uses only bytes already inside the verified
    OCI archive. ``docker load`` accepts the result in the guest; no registry or
    build daemon is required. The outer tar metadata is normalized so the exact
    archive digest is reproducible and pinned in the candidate ledger.
    """
    result = _write_docker_archive(c, oci_path, out_path)
    if result["sha256"] != c["image"]["docker_archive_sha256"]:
        raise CtError("derived candidate Docker archive does not match the pinned digest")
    if result["size"] != c["image"]["docker_archive_size"]:
        raise CtError("derived candidate Docker archive size does not match the ledger")
    return result


def derive_docker_archive(c, oci_path, out_path):
    """Derive the archive without enforcing the ledger digest (fixture helper)."""
    provisional = copy.deepcopy(c)
    provisional["image"]["docker_archive_sha256"] = "0" * 64
    provisional["image"]["docker_archive_size"] = 1
    return _write_docker_archive(provisional, oci_path, out_path)


def verify_candidate_inputs(c, linux_archive=None, oci_archive=None,
                            stage_receipt=None, checksums=None, release_manifest=None):
    """Fail closed unless every supplied candidate input matches the ledger."""
    c = validate_candidate(c)
    if not any((linux_archive, oci_archive, stage_receipt, checksums, release_manifest)):
        raise CtError("no candidate inputs supplied")
    result = {"status": "PASS", "candidate": True,
              "product_version": c["product"]["version"],
              "artifact_version": c["artifact_version"],
              "commit": c["product"]["commit"],
              "stage_run": str(c["product"]["stage_run"])}
    if linux_archive:
        result["linux_archive"] = _load_linux_archive(c, linux_archive)
    if checksums:
        _load_checksums(c, checksums)
        result["checksums"] = "PASS"
    if release_manifest:
        result["release_manifest"] = _load_release_manifest(c, release_manifest)
    if stage_receipt:
        result["stage_receipt"] = _load_stage_receipt(c, stage_receipt)
    if oci_archive:
        parsed = _oci_platform(c, oci_archive)
        result["image"] = {
            "distribution_digest": c["image"]["distribution_digest"],
            "config_digest": parsed["config_digest"],
            "docker_archive_sha256": c["image"]["docker_archive_sha256"],
        }
    return result

def _inspect_oci_digests(c, oci_path):
    """Read OCI archive and return pinned digests anchored by stage distribution digest."""
    path = Path(oci_path)
    if not path.is_file():
        raise CtError("candidate OCI archive is missing: " + str(path))
    with tarfile.open(path, mode="r:") as tf:
        names = set(tf.getnames())
        if "index.json" not in names or "oci-layout" not in names:
            raise CtError("candidate image is not an OCI archive")
        layout = json.loads(tf.extractfile("oci-layout").read())
        if layout.get("imageLayoutVersion") != "1.0.0":
            raise CtError("unsupported OCI image layout version")
        index = json.loads(tf.extractfile("index.json").read())
        def blob(digest):
            raw = tf.extractfile("blobs/sha256/" + digest[7:]).read()
            _check_sha("OCI blob " + digest[:19], digest[7:], raw)
            return raw
        nested = None
        for entry in index.get("manifests", []):
            raw = blob(entry["digest"])
            if entry["digest"] != c["image"]["distribution_digest"]:
                continue
            data = json.loads(raw)
            if any(m.get("platform", {}).get("architecture") == c["linux_archive"]["arch"]
                   and m.get("platform", {}).get("os") == c["linux_archive"]["os"]
                   for m in data.get("manifests", [])):
                nested = data
                break
        if nested is None:
            raise CtError("candidate OCI archive does not contain the pinned distribution index")
        manifest_entry = next(
            m for m in nested["manifests"]
            if m.get("platform", {}).get("architecture") == c["linux_archive"]["arch"]
            and m.get("platform", {}).get("os") == c["linux_archive"]["os"])
        manifest_raw = blob(manifest_entry["digest"])
        manifest = json.loads(manifest_raw)
        config_raw = blob(manifest["config"]["digest"])
        config = json.loads(config_raw)
    return {
        "distribution_digest": c["image"]["distribution_digest"],
        "amd64_manifest_digest": manifest_entry["digest"],
        "config_digest": manifest["config"]["digest"],
        "config": config,
        "manifest": manifest,
    }


def derive_candidate_ledger(product_version, stage_run, linux_archive, oci_archive,
                            stage_receipt, checksums, release_manifest,
                            candidate_n=1, artifact_version=None):
    """Derive a candidate ledger from verified staged release inputs.

    Computes every hash from actual bytes and cross-checks stage receipt,
    checksums, release manifest, Linux archive and OCI image contents using
    the same verification loaders as verify-candidate. Never invents hashes.
    """
    if PRODUCT_VERSION.fullmatch(product_version or "") is None:
        raise CtError("product version must be X.Y.Z")
    if not re.fullmatch(r"[1-9][0-9]*", str(stage_run or "")):
        raise CtError("stage run must be a numeric workflow run id")
    stage_run = str(stage_run)
    candidate_n = int(candidate_n)
    if candidate_n < 1:
        raise CtError("candidate_n must be >= 1")
    artifact_version = artifact_version or "controller-ct-v%s-candidate.%s" % (
        product_version, candidate_n)
    if CANDIDATE_VERSION.fullmatch(artifact_version) is None:
        raise CtError("candidate artifact version must use controller-ct-vX.Y.Z-candidate.N")

    receipt_data = Path(stage_receipt).read_bytes()
    receipt = json.loads(receipt_data)
    for field in ("run", "repo", "workflow_sha", "tag", "commit", "digest"):
        if not str(receipt.get(field, "")).strip():
            raise CtError("stage receipt missing %s" % field)
    if receipt.get("run") != stage_run:
        raise CtError("stage receipt run does not match --stage-run")
    if receipt.get("tag") != "carbonpanel-v%s" % product_version:
        raise CtError("stage receipt tag does not match the product version")
    if receipt.get("commit") != receipt.get("workflow_sha"):
        raise CtError("stage receipt commit/workflow_sha disagree")
    if FULL_SHA.fullmatch(str(receipt.get("commit", ""))) is None:
        raise CtError("stage receipt commit must be a full 40-hex SHA")
    digest = str(receipt.get("digest", ""))
    if not digest.startswith("sha256:") or SHA256.fullmatch(digest[7:]) is None:
        raise CtError("stage receipt digest must be a sha256 digest")

    manifest_data = Path(release_manifest).read_bytes()
    manifest = json.loads(manifest_data)
    if manifest.get("version") != "v" + product_version:
        raise CtError("release manifest version does not match the product version")
    if manifest.get("commit") != receipt["commit"]:
        raise CtError("release manifest commit does not match the stage receipt")
    if manifest.get("git_tag") != receipt["tag"] or manifest.get("semver") != product_version:
        raise CtError("release manifest tag/semver does not match the stage receipt")

    checksums_data = Path(checksums).read_bytes()
    entries = {}
    for line in checksums_data.decode("utf-8").splitlines():
        parts = line.split()
        if len(parts) >= 2:
            entries[parts[-1].lstrip("*")] = parts[0]
    linux_name = "carbon-panel_v%s_linux_amd64.tar.gz" % product_version
    if linux_name not in entries:
        raise CtError("checksums.txt is missing " + linux_name)
    if "release-manifest.json" not in entries:
        raise CtError("checksums.txt is missing release-manifest.json")
    if entries["release-manifest.json"] != _sha256_bytes(manifest_data):
        raise CtError("checksums.txt disagrees with release-manifest.json bytes")
    if entries[linux_name] != sha256_file(linux_archive):
        raise CtError("checksums.txt disagrees with Linux archive bytes")
    names = {item.get("name"): item for item in manifest.get("artifacts", []) if isinstance(item, dict)}
    item = names.get(linux_name)
    if not item or item.get("sha256") != entries[linux_name]:
        raise CtError("release manifest does not bind the Linux archive")

    linux_bytes = Path(linux_archive).read_bytes()
    linux_sha = _sha256_bytes(linux_bytes)
    binaries = {}
    build_info = None
    with tarfile.open(fileobj=io.BytesIO(linux_bytes), mode="r:gz") as tf:
        names_in = set(tf.getnames())
        if "BUILD-INFO.json" not in names_in:
            raise CtError("candidate Linux archive has no BUILD-INFO.json")
        build_info = json.loads(tf.extractfile("BUILD-INFO.json").read())
        for name in ("carbon-panel", "carbon-storage"):
            if name not in names_in:
                raise CtError("candidate Linux archive is missing " + name)
            binaries[name] = hashlib.sha256(tf.extractfile(name).read()).hexdigest()
    if str(build_info.get("version", "")).lstrip("v") != product_version:
        raise CtError("Linux archive version does not match the product version")
    if build_info.get("semver") != product_version or build_info.get("git_tag") != receipt["tag"]:
        raise CtError("Linux archive semver/tag does not match the stage receipt")
    if build_info.get("commit") != receipt["commit"]:
        raise CtError("Linux archive commit does not match the stage receipt")
    if build_info.get("os") != "linux" or build_info.get("arch") != "amd64":
        raise CtError("candidate Linux archive is not linux/amd64")

    candidate = {
        "schema": CANDIDATE_SCHEMA,
        "candidate": True,
        "artifact_version": artifact_version,
        "product": {
            "version": product_version,
            "tag": receipt["tag"],
            "commit": receipt["commit"],
            "stage_run": stage_run,
            "stage_tag": receipt["tag"],
            "stage_digest": digest,
            "stage_receipt_sha256": _sha256_bytes(receipt_data),
            "release_manifest_sha256": _sha256_bytes(manifest_data),
            "checksums_sha256": _sha256_bytes(checksums_data),
        },
        "linux_archive": {
            "name": linux_name,
            "sha256": linux_sha,
            "os": "linux",
            "arch": "amd64",
            "binaries": binaries,
        },
        "image": {
            "oci_archive": "image.oci.tar",
            "distribution_digest": digest,
            "amd64_manifest_digest": None,
            "config_digest": None,
            "docker_archive_sha256": "0" * 64,
            "docker_archive_size": 1,
            "repo_tag": "carbonpanel-candidate:%s" % product_version,
        },
    }
    oci = _inspect_oci_digests(candidate, oci_archive)
    candidate["image"]["amd64_manifest_digest"] = oci["amd64_manifest_digest"]
    candidate["image"]["config_digest"] = oci["config_digest"]

    with tempfile.TemporaryDirectory() as td:
        derived = derive_docker_archive(candidate, oci_archive, Path(td) / "image.docker.tar")
    candidate["image"]["docker_archive_sha256"] = derived["sha256"]
    candidate["image"]["docker_archive_size"] = derived["size"]

    validate_candidate(candidate)
    verify_candidate_inputs(
        candidate, linux_archive=linux_archive, oci_archive=oci_archive,
        stage_receipt=stage_receipt, checksums=checksums, release_manifest=release_manifest)
    with tempfile.TemporaryDirectory() as td:
        oci_to_docker_archive(candidate, oci_archive, Path(td) / "image.docker.tar")
    return candidate



# --- zstd via libzstd (no installs, no external tool dependency) -------------
_zstd = None


def _zlib():
    global _zstd
    if _zstd is None:
        errors = []
        for name in (os.environ.get("CARBONPANEL_ZSTD_LIB"), "libzstd.so.1", "libzstd.dll"):
            if not name:
                continue
            try:
                lib = ctypes.CDLL(name)
                break
            except OSError as exc:
                errors.append("%s: %s" % (name, exc))
        else:
            raise CtError("libzstd is unavailable (" + "; ".join(errors) + ")")
        lib.ZSTD_compressBound.argtypes = [ctypes.c_size_t]
        lib.ZSTD_compressBound.restype = ctypes.c_size_t
        lib.ZSTD_compress.argtypes = [ctypes.c_void_p, ctypes.c_size_t, ctypes.c_void_p, ctypes.c_size_t, ctypes.c_int]
        lib.ZSTD_compress.restype = ctypes.c_size_t
        lib.ZSTD_isError.argtypes = [ctypes.c_size_t]
        lib.ZSTD_isError.restype = ctypes.c_uint
        lib.ZSTD_getFrameContentSize.argtypes = [ctypes.c_void_p, ctypes.c_size_t]
        lib.ZSTD_getFrameContentSize.restype = ctypes.c_ulonglong
        lib.ZSTD_decompress.argtypes = [ctypes.c_void_p, ctypes.c_size_t, ctypes.c_void_p, ctypes.c_size_t]
        lib.ZSTD_decompress.restype = ctypes.c_size_t
        _zstd = lib
    return _zstd


def zstd_compress(data, level=3):
    lib = _zlib()
    bound = lib.ZSTD_compressBound(len(data))
    out = ctypes.create_string_buffer(bound)
    src = ctypes.create_string_buffer(data, len(data))
    n = lib.ZSTD_compress(out, bound, src, len(data), level)
    if lib.ZSTD_isError(n):
        raise CtError("zstd compression failed")
    return out.raw[:n]


def zstd_decompress(data, max_bytes=4 * 1024**3):
    lib = _zlib()
    src = ctypes.create_string_buffer(data, len(data))
    size = lib.ZSTD_getFrameContentSize(src, len(data))
    if size in (0xFFFFFFFFFFFFFFFF, 0xFFFFFFFFFFFFFFFE) or size > max_bytes:
        raise CtError("zstd frame size missing or too large")
    out = ctypes.create_string_buffer(size)
    n = lib.ZSTD_decompress(out, size, src, len(data))
    if lib.ZSTD_isError(n):
        raise CtError("zstd decompression failed")
    return out.raw[:n]


class _InBuffer(ctypes.Structure):
    _fields_ = [("src", ctypes.c_void_p), ("size", ctypes.c_size_t), ("pos", ctypes.c_size_t)]


class _OutBuffer(ctypes.Structure):
    _fields_ = [("dst", ctypes.c_void_p), ("size", ctypes.c_size_t), ("pos", ctypes.c_size_t)]


def _stream_lib():
    lib = _zlib()
    lib.ZSTD_createCStream.restype = ctypes.c_void_p
    lib.ZSTD_CStreamInSize.restype = ctypes.c_size_t
    lib.ZSTD_CStreamOutSize.restype = ctypes.c_size_t
    lib.ZSTD_initCStream.argtypes = [ctypes.c_void_p, ctypes.c_int]
    lib.ZSTD_initCStream.restype = ctypes.c_size_t
    lib.ZSTD_compressStream.argtypes = [ctypes.c_void_p, ctypes.POINTER(_OutBuffer), ctypes.POINTER(_InBuffer)]
    lib.ZSTD_compressStream.restype = ctypes.c_size_t
    lib.ZSTD_endStream.argtypes = [ctypes.c_void_p, ctypes.POINTER(_OutBuffer)]
    lib.ZSTD_endStream.restype = ctypes.c_size_t
    lib.ZSTD_freeCStream.argtypes = [ctypes.c_void_p]
    lib.ZSTD_freeCStream.restype = ctypes.c_size_t
    lib.ZSTD_createDStream.restype = ctypes.c_void_p
    lib.ZSTD_DStreamInSize.restype = ctypes.c_size_t
    lib.ZSTD_DStreamOutSize.restype = ctypes.c_size_t
    lib.ZSTD_initDStream.argtypes = [ctypes.c_void_p]
    lib.ZSTD_initDStream.restype = ctypes.c_size_t
    lib.ZSTD_decompressStream.argtypes = [ctypes.c_void_p, ctypes.POINTER(_OutBuffer), ctypes.POINTER(_InBuffer)]
    lib.ZSTD_decompressStream.restype = ctypes.c_size_t
    lib.ZSTD_freeDStream.argtypes = [ctypes.c_void_p]
    lib.ZSTD_freeDStream.restype = ctypes.c_size_t
    return lib


def _check_zstd(lib, value):
    if lib.ZSTD_isError(value):
        raise CtError("zstd stream error: " + lib.ZSTD_getErrorName(value).decode(errors="replace"))


def zstd_compress_file(src, dst, level=3):
    """Stream a file through libzstd (standard zstd frames), bounded memory."""
    lib = _stream_lib()
    cstream = lib.ZSTD_createCStream()
    if not cstream:
        raise CtError("cannot create zstd stream")
    in_size = lib.ZSTD_CStreamInSize()
    out_size = lib.ZSTD_CStreamOutSize()
    try:
        _check_zstd(lib, lib.ZSTD_initCStream(cstream, level))
        with Path(src).open("rb") as fi, Path(dst).open("wb") as fo:
            while True:
                chunk = fi.read(in_size)
                if not chunk:
                    break
                buf = ctypes.create_string_buffer(chunk, len(chunk))
                ib = _InBuffer(ctypes.cast(buf, ctypes.c_void_p), len(chunk), 0)
                while ib.pos < ib.size:
                    out = ctypes.create_string_buffer(out_size)
                    ob = _OutBuffer(ctypes.cast(out, ctypes.c_void_p), out_size, 0)
                    _check_zstd(lib, lib.ZSTD_compressStream(cstream, ctypes.byref(ob), ctypes.byref(ib)))
                    if ob.pos:
                        fo.write(out.raw[:ob.pos])
            while True:
                out = ctypes.create_string_buffer(out_size)
                ob = _OutBuffer(ctypes.cast(out, ctypes.c_void_p), out_size, 0)
                remaining = lib.ZSTD_endStream(cstream, ctypes.byref(ob))
                _check_zstd(lib, remaining)
                if ob.pos:
                    fo.write(out.raw[:ob.pos])
                if remaining == 0:
                    break
    finally:
        lib.ZSTD_freeCStream(cstream)


def write_tar_zst(root, out_path, level=3):
    """Produce a Proxmox-importable ./etc ./usr ./sbin rootfs tar.zst.

    GNU tar preserves numeric ownership, modes, symlinks, hard links, xattrs
    and ACLs; the tar stream is compressed with libzstd. No Python re-encoding
    of metadata and no top-level wrapper directory.
    """
    out_path = Path(out_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        tar_path = Path(tmp) / "rootfs.tar"
        tar_for_tool = _posix(tar_path) if os.name == "nt" else str(tar_path)
        root_for_tool = _posix(root) if os.name == "nt" else str(root)
        cmd = [
            TAR, "--numeric-owner", "--acls", "--xattrs", "--format=posix",
            "--sort=name",
            "--exclude=./dev/*", "--exclude=./proc/*", "--exclude=./sys/*", "--exclude=./run/*",
            "--exclude=./work", "--exclude=./prepare.sh", "--exclude=./run-prepare.sh",
            "-cf", tar_for_tool, "-C", root_for_tool, ".",
        ]
        subprocess.run(cmd, check=True)
        zstd_compress_file(tar_path, out_path, level=level)
    return out_path


def zstd_decompress_file(src, dst):
    lib = _stream_lib()
    dstream = lib.ZSTD_createDStream()
    if not dstream:
        raise CtError("cannot create zstd stream")
    in_size = lib.ZSTD_DStreamInSize()
    out_size = lib.ZSTD_DStreamOutSize()
    try:
        _check_zstd(lib, lib.ZSTD_initDStream(dstream))
        with Path(src).open("rb") as fi, Path(dst).open("wb") as fo:
            while True:
                chunk = fi.read(in_size)
                if not chunk:
                    break
                buf = ctypes.create_string_buffer(chunk, len(chunk))
                ib = _InBuffer(ctypes.cast(buf, ctypes.c_void_p), len(chunk), 0)
                while ib.pos < ib.size:
                    out = ctypes.create_string_buffer(out_size)
                    ob = _OutBuffer(ctypes.cast(out, ctypes.c_void_p), out_size, 0)
                    _check_zstd(lib, lib.ZSTD_decompressStream(dstream, ctypes.byref(ob), ctypes.byref(ib)))
                    if ob.pos:
                        fo.write(out.raw[:ob.pos])
    finally:
        lib.ZSTD_freeDStream(dstream)


def archive_members(archive_path, checksum_path=None, read_content=True, wanted=None):
    """Stream-check the archive checksum, then read only small metadata files.
    Ownership metadata is returned for every member without extracting files."""
    archive = Path(archive_path)
    if checksum_path:
        expected = Path(checksum_path).read_text(encoding="utf-8").split()[0]
        if not SHA256.fullmatch(expected) or expected != sha256_file(archive):
            raise CtError("archive checksum mismatch")
    with tempfile.TemporaryDirectory() as tmp:
        tar_path = Path(tmp) / "archive.tar"
        zstd_decompress_file(archive, tar_path)
        out, ownership, members_seen, symlinks, links = {}, {}, [], set(), {}
        wanted = set(REQUIRED) | set(wanted or ())
        with tarfile.open(tar_path, mode="r|", format=tarfile.PAX_FORMAT) as tf:
            for member in tf:
                check_member_name(member.name)
                if member.issym():
                    check_link_target(member, is_symlink=True)
                    symlinks.add(member.name)
                    links[member.name] = member.linkname
                elif member.islnk():
                    check_link_target(member, is_symlink=False)
                    links[member.name] = member.linkname
                ownership[member.name] = (member.uid, member.gid, member.mode, member.uname, member.gname)
                members_seen.append(member.name)
                if member.isdir() or member.issym() or member.islnk():
                    continue
                if not member.isfile():
                    raise CtError("unsupported archive member: " + member.name)
                if read_content and member.name in wanted:
                    f = tf.extractfile(member)
                    out[member.name] = f.read() if f else b""
        check_symlink_ancestors(members_seen, symlinks)
        return out, ownership, members_seen, links


def check_link_target(member, is_symlink):
    """Validate a link while preserving normal Debian link conventions.

    Absolute symlink targets are guest-root-relative (/usr/sbin/... and
    /dev/null are legitimate). Hardlink targets are archive-root-relative and
    must never be absolute or traverse out of the root.
    """
    target = member.linkname
    if is_symlink:
        if target.startswith("/"):
            resolved = posixpath.normpath(target.lstrip("/"))
        else:
            resolved = posixpath.normpath(
                posixpath.join(posixpath.dirname(member.name), target))
    else:
        if target.startswith("/"):
            raise CtError("absolute hardlink target: " + member.name)
        resolved = posixpath.normpath(target)
    if resolved in ("", ".", "..") or resolved.startswith("../"):
        raise CtError("link escapes archive root: %s -> %s" % (member.name, target))
    return resolved


def check_symlink_ancestors(members, symlinks):
    for name in members:
        parts = name.split("/")
        for i in range(1, len(parts)):
            if "/".join(parts[:i]) in symlinks:
                raise CtError("archive member under symlink ancestor: " + name)


def check_member_name(name):
    """Single exact-pattern validator shared by every archive check."""
    if name.startswith("/") or ".." in name.split("/"):
        raise CtError("unsafe archive path: " + name)
    if name.startswith("rootfs/"):
        raise CtError("rootfs wrapper is not importable: " + name)
    base = posixpath.basename(name.lower())
    if base == ".env" or (base.startswith(".env.") and len(base) > len(".env.")):
        raise CtError("forbidden path in CT archive: " + name)
    if (name in FORBIDDEN_SOCKETS or name in FORBIDDEN_PATHS
            or base in FORBIDDEN_BASENAMES or SSH_HOST_KEY.fullmatch(base)):
        raise CtError("forbidden path in CT archive: " + name)


def check_socket_path(name):
    """Compatibility wrapper; exact socket paths are covered by check_member_name."""
    check_member_name(name)


def check_no_forbidden(members):
    for name in members:
        check_member_name(name)


def verify_unit(unit_text):
    for required in (
        "Type=oneshot",
        "Requires=docker.service",
        "After=network-online.target docker.service",
        "Wants=network-online.target",
        "Restart=on-failure",
        "TimeoutStartSec=900",
    ):
        if required not in unit_text:
            raise CtError("first-boot unit missing: " + required)
    for bad in ("AppArmorProfile=unconfined", "Privileged=true", "PrivateDevices=false"):
        if bad in unit_text:
            raise CtError("first-boot unit contains unsafe setting: " + bad)


def _verify_package_receipt(members, m, require_real):
    receipt = json.loads(members[RECEIPT])
    packages = json.loads(PACKAGES.read_text(encoding="utf-8"))
    if require_real:
        if receipt.get("fixture") is not False or receipt.get("publishable") is not True:
            raise CtError("write path requires a non-fixture, publishable receipt")
    if not receipt.get("fixture"):
        if receipt.get("base_suite") != m["base"]["suite"]:
            raise CtError("receipt base suite does not match the pinned Debian base")
        if SHA256.fullmatch(str(receipt.get("base_release_sha256", ""))) is None:
            raise CtError("signed Debian InRelease digest missing from receipt")
    if not receipt.get("signed_repo_required"):
        raise CtError("Docker packages were not sourced from a signed repo")
    if receipt.get("key_fingerprint") != packages["key_fingerprint"]:
        raise CtError("Docker key fingerprint mismatch in receipt")
    expected = set(packages["packages"])
    if set(receipt.get("packages", [])) != expected:
        raise CtError("Docker package set mismatch in receipt")
    if not receipt.get("fixture"):
        for field in ("package_sha256", "package_versions"):
            details = receipt.get(field) or {}
            if set(details) != expected or any(not str(v).strip() for v in details.values()):
                raise CtError("real receipt has incomplete " + field)
        if any(SHA256.fullmatch(str(v)) is None
               for v in receipt["package_sha256"].values()):
            raise CtError("real receipt needs exact per-package SHA-256 values")
    return receipt


def _verify_candidate_archive(members, seen, metadata, candidate, require_real):
    if require_real:
        raise CtError("candidate CT archives are rehearsal-only and can never be published")
    if candidate is not None:
        candidate = validate_candidate(candidate)
    embedded = json.loads(members[CANDIDATE_SPEC])
    validate_candidate(embedded)
    if candidate is not None and embedded != candidate:
        raise CtError("embedded candidate ledger does not match the checked-in ledger")
    c = embedded
    version = metadata.get("version", "")
    if version != c["artifact_version"] or CANDIDATE_VERSION.fullmatch(version) is None:
        raise CtError("candidate archive version does not match its ledger")
    if metadata.get("candidate") is not True or metadata.get("publishable") is not False:
        raise CtError("candidate archive must be explicitly non-publishable")
    if metadata.get("controller_image") != c["image"]["config_digest"]:
        raise CtError("candidate archive image pin is not the ledger image id")
    if members[IMAGE_PIN].decode().strip() != c["image"]["config_digest"]:
        raise CtError("candidate controller-image.txt is not the pinned local image id")
    if metadata.get("candidate_product_version") != c["product"]["version"]:
        raise CtError("candidate product version mismatch in archive metadata")
    if metadata.get("candidate_commit") != c["product"]["commit"]:
        raise CtError("candidate commit mismatch in archive metadata")
    if metadata.get("candidate_stage_run") != str(c["product"]["stage_run"]):
        raise CtError("candidate stage run mismatch in archive metadata")
    if metadata.get("candidate_linux_archive_sha256") != c["linux_archive"]["sha256"]:
        raise CtError("candidate Linux archive pin mismatch in archive metadata")
    if metadata.get("candidate_image_distribution_digest") != c["image"]["distribution_digest"]:
        raise CtError("candidate image digest mismatch in archive metadata")
    if CANDIDATE_IMAGE_ARCHIVE not in seen or CANDIDATE_IMAGE_SHA not in seen:
        raise CtError("candidate archive is missing the embedded controller image")
    expected = members[CANDIDATE_IMAGE_SHA].decode().split()[0]
    if expected != c["image"]["docker_archive_sha256"]:
        raise CtError("candidate image sidecar does not match the ledger")
    image_bytes = members[CANDIDATE_IMAGE_ARCHIVE]
    _check_sha("candidate embedded Docker archive", expected, image_bytes)
    with tarfile.open(fileobj=io.BytesIO(image_bytes), mode="r:") as tf:
        names = set(tf.getnames())
        if "manifest.json" not in names:
            raise CtError("candidate embedded Docker archive has no manifest.json")
        docker_manifest = json.loads(tf.extractfile("manifest.json").read())
        if len(docker_manifest) != 1:
            raise CtError("candidate embedded Docker archive must contain one image")
        item = docker_manifest[0]
        if item.get("RepoTags") != [c["image"]["repo_tag"]]:
            raise CtError("candidate embedded Docker archive repo tag mismatch")
        config_name = c["image"]["config_digest"][7:] + ".json"
        if item.get("Config") != config_name or config_name not in names:
            raise CtError("candidate embedded Docker archive config mismatch")
        config_raw = tf.extractfile(config_name).read()
        _check_sha("candidate embedded image config",
                   c["image"]["config_digest"][7:], config_raw)
        config = json.loads(config_raw)
        labels = (config.get("config") or {}).get("Labels") or {}
        if labels.get("org.opencontainers.image.version") != c["product"]["version"]:
            raise CtError("candidate embedded image version label mismatch")
        if labels.get("org.opencontainers.image.revision") != c["product"]["commit"]:
            raise CtError("candidate embedded image revision label mismatch")
    _verify_package_receipt(members, load_manifest(), False)
    return {"candidate": True, "product_version": c["product"]["version"],
            "commit": c["product"]["commit"], "stage_run": str(c["product"]["stage_run"]),
            "image": c["image"]["config_digest"]}


def verify_archive(archive_path, checksum_path, manifest=None,
                   require_real=False, candidate=None):
    m = manifest or load_manifest()
    members, ownership, seen, links = archive_members(
        archive_path, checksum_path,
        wanted=(CANDIDATE_SPEC, CANDIDATE_IMAGE_ARCHIVE, CANDIDATE_IMAGE_SHA))
    # Proxmox imports the tar root as the container rootfs: ./etc ./usr ./sbin.
    for root in ("./etc/", "./usr/", "./var/"):
        if not any(name.startswith(root) for name in seen):
            raise CtError("archive root shape is not a system rootfs: " + root)
    for name in REQUIRED:
        if name not in members:
            raise CtError("missing archive member: " + name)
    if "./etc/os-release" not in seen:
        raise CtError("guest /etc/os-release is missing")
    os_release = members["./usr/lib/os-release"].decode(errors="replace")
    if "debian" not in os_release.lower() or "13" not in os_release or "trixie" not in os_release.lower():
        raise CtError("guest OS is not the pinned Debian 13 trixie rootfs")
    if not any("/usr/share/doc/" in name and "copyright" in name for name in seen):
        raise CtError("upstream package copyright metadata was removed")
    if not any(n in ("./lib/systemd/systemd", "./usr/lib/systemd/systemd") for n in seen):
        raise CtError("guest init (systemd) is missing")
    if not any(n.endswith("/dockerd") for n in seen):
        raise CtError("guest dockerd is missing")
    if not any("docker-compose" in n for n in seen):
        raise CtError("guest Compose v2 plugin is missing")
    metadata = json.loads(members[METADATA])
    if metadata.get("schema") != "carbonpanel.proxmox-controller-ct.archive/v1":
        raise CtError("unexpected archive metadata schema")
    if metadata.get("version_domain") != "controller-ct-v":
        raise CtError("archive version domain mismatch")
    verify_unit(members[UNIT].decode())
    if WANTS_LINK not in links:
        raise CtError("firstboot unit is not enabled (multi-user.target.wants symlink missing)")
    if links[WANTS_LINK].strip() not in (
        "../carbon-panel-ct-firstboot.service",
        "/etc/systemd/system/carbon-panel-ct-firstboot.service",
    ):
        raise CtError("unexpected firstboot enable symlink target: " + links[WANTS_LINK])
    is_candidate = bool(metadata.get("candidate")) or CANDIDATE_VERSION.fullmatch(
        str(metadata.get("version", ""))) is not None
    if is_candidate:
        result = _verify_candidate_archive(members, seen, metadata, candidate, require_real)
        result.update({"status": "PASS", "members": len(members),
                       "owned_entries": len(ownership)})
        return result
    if candidate is not None:
        raise CtError("a stable CT archive cannot carry a candidate ledger")
    image = members[IMAGE_PIN].decode().strip()
    if image != m["controller"]["image"]:
        raise CtError("baked controller image is not the verified digest pin")
    receipt = _verify_package_receipt(members, m, require_real)
    return {
        "status": "PASS",
        "members": len(members),
        "owned_entries": len(ownership),
        "image": image,
        "fixture": bool(receipt.get("fixture")),
    }


def build_rootfs(staging, manifest=None, fixture=False, base_archive=None,
                 docker_key=None, package_receipt=None, prepared_rootfs=None,
                 candidate=None, candidate_oci=None):
    """Assemble a rootfs staging tree from verified inputs. No downloads here."""
    m = manifest or load_manifest()
    if candidate is not None:
        candidate = validate_candidate(candidate)
        if candidate["product"]["version"] == m["controller"]["version"]:
            raise CtError("candidate must not reuse the current Stable version")
        if not candidate_oci:
            raise CtError("candidate build requires the verified OCI image archive")
    if prepared_rootfs:
        # Single owned rootfs: never copytree (it follows links and drops
        # ownership/specials). The runner chowns this tree before this step.
        staging = Path(prepared_rootfs)
    else:
        staging = Path(staging)
        if staging.exists():
            shutil.rmtree(staging)
        staging.mkdir(parents=True)
    # ReadWritePaths in the shipped unit must exist in the rootfs.
    (staging / "opt" / "carbon-panel").mkdir(parents=True, exist_ok=True)
    (staging / "var" / "lib" / "carbon-panel-ct").mkdir(parents=True, exist_ok=True)
    (staging / "var" / "log").mkdir(parents=True, exist_ok=True)
    if fixture:
        (staging / "etc" / "systemd" / "system").mkdir(parents=True)
        (staging / "usr" / "local" / "sbin").mkdir(parents=True)
        (staging / "usr" / "local" / "share" / "carbon-panel").mkdir(parents=True)
        (staging / "etc" / "apt" / "keyrings").mkdir(parents=True)
        (staging / "usr" / "bin").mkdir(parents=True, exist_ok=True)
        (staging / "usr" / "lib" / "systemd").mkdir(parents=True, exist_ok=True)
        (staging / "usr" / "libexec" / "docker" / "cli-plugins").mkdir(parents=True, exist_ok=True)
        (staging / "usr" / "lib").mkdir(parents=True, exist_ok=True)
        (staging / "usr" / "lib" / "os-release").write_text(
            'ID=debian\nVERSION_ID="13"\nVERSION_CODENAME=trixie\nPRETTY_NAME="Debian GNU/Linux 13 (trixie)"\n',
            encoding="utf-8")
        if not (staging / "etc" / "os-release").exists():
            (staging / "etc" / "os-release").symlink_to("../usr/lib/os-release")
        (staging / "usr" / "share" / "doc" / "base-files").mkdir(parents=True, exist_ok=True)
        (staging / "usr" / "share" / "doc" / "base-files" / "copyright").write_text(
            "Upstream copyright metadata retained\n", encoding="utf-8")
        (staging / "etc" / "apt" / "keyrings" / "docker.gpg").write_bytes(b"fixture-key")
        (staging / "usr" / "lib" / "systemd" / "systemd").write_bytes(b"fixture-init")
        (staging / "usr" / "bin" / "dockerd").write_bytes(b"fixture-dockerd")
        (staging / "usr" / "libexec" / "docker" / "cli-plugins" / "docker-compose").write_bytes(b"fixture-compose")
        man7 = staging / "usr" / "share" / "man" / "man7"
        man7.mkdir(parents=True, exist_ok=True)
        (man7 / "systemd.environment-generator.7.gz").write_bytes(b"fixture-manpage")
        # Normal Debian rootfs links must survive packaging: relative,
        # guest-root-absolute (/usr/sbin/...), and systemd enable links.
        (staging / "bin").symlink_to("usr/bin")
        (staging / "usr" / "sbin").mkdir(parents=True, exist_ok=True)
        (staging / "usr" / "sbin" / "arptables").symlink_to("/usr/sbin/xtables-nft-multi")
        wants = staging / "etc" / "systemd" / "system" / "multi-user.target.wants"
        wants.mkdir(parents=True, exist_ok=True)
        (wants / "carbon-panel-ct-firstboot.service").symlink_to(
            "../carbon-panel-ct-firstboot.service")
        receipt = {
            "schema": "carbonpanel.proxmox-controller-ct.docker-receipt/v1",
            "signed_repo_required": True,
            "key_fingerprint": m["runtime"]["apt_key_fingerprint"],
            "packages": json.loads(PACKAGES.read_text(encoding="utf-8"))["packages"],
            "fixture": True,
            "publishable": False,
        }
    else:
        if prepared_rootfs:
            if not Path(prepared_rootfs).is_dir():
                raise CtError("prepared rootfs directory is missing")
        else:
            if not base_archive or sha256_file(base_archive) != m["base"]["sha256"]:
                raise CtError("base rootfs archive missing or hash mismatch")
            subprocess.run([TAR, "-xJf", str(base_archive), "-C", str(staging)], check=True)
        if not docker_key or not docker_key.is_file():
            raise CtError("verified Docker signing key is required")
        if not package_receipt:
            raise CtError("signed package receipt is required")
        receipt = json.loads(Path(package_receipt).read_text(encoding="utf-8"))
        if receipt.get("fixture") or receipt.get("publishable") is False:
            raise CtError("fixture receipt cannot build a publishable CT")
        # Remove build-only and host-derived state; Proxmox repopulates /dev
        # and guest networking regenerates resolv.conf and host keys.
        for rel in ("work", "prepare.sh", "run-prepare.sh", "etc/resolv.conf",
                    "etc/machine-id", "var/lib/dbus/machine-id", "var/lib/apt/lists",
                    "var/cache/apt/archives"):
            p = staging / rel
            if p.is_symlink() or p.is_file():
                p.unlink(missing_ok=True)
            elif p.is_dir():
                shutil.rmtree(p, ignore_errors=True)
        for host_key in (staging / "etc" / "ssh").glob("ssh_host_*"):
            host_key.unlink(missing_ok=True)
        dev = staging / "dev"
        if dev.is_dir():
            for node in dev.iterdir():
                if node.is_char_device() or node.is_block_device():
                    node.unlink(missing_ok=True)
        (staging / "etc" / "apt" / "keyrings").mkdir(parents=True, exist_ok=True)
        shutil.copy2(docker_key, staging / "etc" / "apt" / "keyrings" / "docker.gpg")
    (staging / "etc" / "systemd" / "system").mkdir(parents=True, exist_ok=True)
    (staging / "usr" / "local" / "sbin").mkdir(parents=True, exist_ok=True)
    (staging / "usr" / "local" / "share" / "carbon-panel").mkdir(parents=True, exist_ok=True)
    shutil.copy2(FIRSTBOOT / "carbon-panel-ct-firstboot.sh", staging / "usr" / "local" / "sbin" / "carbon-panel-ct-firstboot")
    (staging / "usr" / "local" / "sbin" / "carbon-panel-ct-firstboot").chmod(0o755)
    shutil.copy2(ROOT / "scripts" / "proxmox" / "install-carbon-panel.sh",
                 staging / "usr" / "local" / "share" / "carbon-panel" / "install-carbon-panel.sh")
    share = staging / "usr" / "local" / "share" / "carbon-panel"
    if candidate is not None:
        converted = oci_to_docker_archive(candidate, candidate_oci,
                                          share / "controller-image.docker.tar")
        (share / "controller-image.docker.tar.sha256").write_text(
            "%s  controller-image.docker.tar\n" % converted["sha256"], encoding="utf-8")
        (share / "controller-image.txt").write_text(
            converted["image_id"] + "\n", encoding="utf-8")
        (share / "candidate.json").write_text(
            json.dumps(candidate, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    else:
        (share / "controller-image.txt").write_text(
            m["controller"]["image"] + "\n", encoding="utf-8")
    shutil.copy2(FIRSTBOOT / "carbon-panel-ct-firstboot.service",
                 staging / "etc" / "systemd" / "system" / "carbon-panel-ct-firstboot.service")
    receipt_path = staging.parent / "docker-package-receipt.json"
    receipt_path.write_text(json.dumps(receipt, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    return {"staging": str(staging), "fixture": fixture, "receipt": str(receipt_path),
            "candidate": candidate is not None}


def make_archive(staging, out_path, version, manifest=None, candidate=None):
    m = manifest or load_manifest()
    staging = Path(staging)
    if candidate is not None:
        candidate = validate_candidate(candidate)
        if version != candidate["artifact_version"]:
            raise CtError("candidate archive version must match the candidate ledger")
        spec_path = staging / "usr" / "local" / "share" / "carbon-panel" / "candidate.json"
        if not spec_path.is_file() or json.loads(spec_path.read_text(encoding="utf-8")) != candidate:
            raise CtError("rootfs does not carry the checked-in candidate ledger")
        metadata = {
            "schema": "carbonpanel.proxmox-controller-ct.archive/v1",
            "version_domain": "controller-ct-v",
            "version": version,
            "artifact_family": m["artifact_family"],
            "controller_image": candidate["image"]["config_digest"],
            "candidate": True,
            "publishable": False,
            "candidate_product_version": candidate["product"]["version"],
            "candidate_commit": candidate["product"]["commit"],
            "candidate_stage_run": str(candidate["product"]["stage_run"]),
            "candidate_linux_archive_sha256": candidate["linux_archive"]["sha256"],
            "candidate_image_distribution_digest": candidate["image"]["distribution_digest"],
        }
    else:
        if not VERSION.fullmatch(version):
            raise CtError("version must use the controller-ct-vMAJOR.MINOR.PATCH domain")
        metadata = {
            "schema": "carbonpanel.proxmox-controller-ct.archive/v1",
            "version_domain": "controller-ct-v",
            "version": version,
            "artifact_family": m["artifact_family"],
            "controller_image": m["controller"]["image"],
        }
    out_path = Path(out_path)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    receipt_dir = Path(staging).parent
    receipt_path = receipt_dir / "docker-package-receipt.json"
    if not receipt_path.is_file():
        raise CtError("build receipt is missing; run build first")
    # Build metadata lives inside the rootfs, never as a top-level wrapper.
    meta_dir = Path(staging) / "usr" / "share" / "carbon-panel"
    meta_dir.mkdir(parents=True, exist_ok=True)
    (meta_dir / "metadata.json").write_text(
        json.dumps(metadata, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    shutil.copy2(receipt_path, meta_dir / "docker-package-receipt.json")
    write_tar_zst(staging, out_path)
    checksum = Path(str(out_path) + ".sha256")
    checksum.write_text("%s  %s\n" % (sha256_file(out_path), out_path.name), encoding="utf-8")
    return {"archive": str(out_path), "checksum": str(checksum),
            "sha256": sha256_file(out_path),
            "candidate": candidate is not None}


def _bash_binary():
    explicit = os.environ.get("CARBONPANEL_BASH")
    if explicit and Path(explicit).is_file():
        return explicit
    if os.name != "nt":
        return "/bin/bash"
    for candidate in (shutil.which("bash"), r"C:\Program Files\Git\bin\bash.exe"):
        if candidate and Path(candidate).is_file() and "system32" not in candidate.lower():
            return candidate
    raise CtError("no usable bash for the first-boot fixture")


def _posix(path):
    p = Path(path).resolve().as_posix()
    if os.name == "nt" and re.match(r"^[A-Za-z]:/", p):
        return "/" + p[0].lower() + p[2:]
    return p


def _fixture_path(*dirs):
    entries = [_posix(d) for d in dirs]
    if os.name == "nt":
        entries.extend(_posix(p) for p in os.environ.get("PATH", "").split(os.pathsep) if p)
        return ":".join(entries)
    return os.pathsep.join(entries + [os.environ.get("PATH", "")])


def run_firstboot_fixture(firstboot_source, installer_source, image):
    """Inert first-boot contract test with stub docker/installer in temp dirs."""
    bash = _bash_binary()
    with tempfile.TemporaryDirectory() as td:
        root = Path(td)
        share = root / "share"
        state = root / "state"
        install = root / "install"
        share.mkdir(); state.mkdir(); install.mkdir()
        script = (firstboot_source).read_text(encoding="utf-8")
        script = (script.replace("/usr/local/share/carbon-panel", _posix(share))
                        .replace("/opt/carbon-panel", _posix(install))
                        .replace("/var/lib/carbon-panel-ct", _posix(state)))
        dest = root / "firstboot.sh"
        dest.write_text(script, encoding="utf-8")
        dest.chmod(0o755)
        (share / "controller-image.txt").write_text(image + "\n", encoding="utf-8")
        # Stateful stub mirrors the real installer: compose + marker are written
        # before pull; a failed pull leaves the marker, and the next invocation
        # resumes pull + up before clearing it.
        service_state = root / "service.state"
        (share / "install-carbon-panel.sh").write_text(
            '#!/usr/bin/env bash\n'
            'set -euo pipefail\n'
            'dir="$3"; image="$5"\n'
            'mkdir -p "$dir/data" "$dir/backups" "$dir/tmp"\n'
            'if [ -f "$dir/.carbon-panel-install-owned" ]; then\n'
            '  echo "pull carbon-panel" >>"$DOCKER_STUB_LOG"\n'
            '  echo "up -d carbon-panel" >>"$DOCKER_STUB_LOG"\n'
            '  rm -f "$dir/.carbon-panel-install-owned"\n'
            '  touch "$SERVICE_STATE"\n'
            '  exit 0\n'
            'fi\n'
            'if [ -f "$SERVICE_STATE" ]; then exit 0; fi\n'
            'printf "image: %s\\n" "$image" > "$dir/compose.yml"\n'
            'touch "$dir/.carbon-panel-install-owned"\n'
            'echo "pull carbon-panel" >>"$DOCKER_STUB_LOG"\n'
            'exit 1\n', encoding="utf-8")
        (share / "install-carbon-panel.sh").chmod(0o755)
        bindir = root / "bin"
        bindir.mkdir()
        docker = bindir / "docker"
        docker.write_text(
            '#!/usr/bin/env bash\n'
            'if [ "${1:-}" = "info" ]; then exit 0; fi\n'
            'if [ "${1:-}" = "context" ]; then\n'
            '  if [ "${2:-}" = "show" ]; then printf "default\\n"; exit 0; fi\n'
            '  if [ "${2:-}" = "inspect" ]; then printf "unix:///var/run/docker.sock\\n"; exit 0; fi\n'
            'fi\n'
            'if [ "${1:-}" = "compose" ] && [ "${2:-}" = "version" ]; then exit 0; fi\n'
            'if [ "${1:-}" = "compose" ] && [ "${2:-}" = "ps" ]; then\n'
            '  [ -f "$SERVICE_STATE" ] && printf "cid\\n"\n'
            '  exit 0\n'
            'fi\n'
            'echo "$@" >>"$DOCKER_STUB_LOG"\nexit 0\n', encoding="utf-8")
        docker.chmod(0o755)
        log = root / "docker.log"
        env = dict(os.environ, PATH=_fixture_path(bindir),
                   DOCKER_STUB_LOG=_posix(log), SERVICE_STATE=_posix(service_state))
        # First invocation: compose + marker are created, pull fails. The unit
        # must NOT mark success or hide the incomplete install.
        first = subprocess.run([bash, str(dest)], env=env, capture_output=True, text=True)
        if first.returncode == 0:
            raise CtError("failed pull was reported as success")
        if not (install / "compose.yml").is_file() or not (install / ".carbon-panel-install-owned").is_file():
            raise CtError("failed pull did not leave resume state")
        if (state / "firstboot.done").exists():
            raise CtError("failed pull wrote the success marker")
        # Retry: installer resumes pull + up and clears its marker.
        second = subprocess.run([bash, str(dest)], env=env, capture_output=True, text=True)
        if second.returncode != 0:
            raise CtError("retry after failed pull failed")
        if not (state / "firstboot.done").is_file() or (install / ".carbon-panel-install-owned").exists():
            raise CtError("retry did not finish cleanly")
        if image not in (install / "compose.yml").read_text(encoding="utf-8"):
            raise CtError("compose does not carry the digest-pinned image")
        ops = log.read_text(encoding="utf-8")
        if "pull carbon-panel" not in ops or "up -d carbon-panel" not in ops:
            raise CtError("retry did not pull and start the service")
        before = (install / "compose.yml").read_bytes()
        (install / "data").mkdir(exist_ok=True)
        (install / "data" / "keep.txt").write_text("operator-data", encoding="utf-8")
        log.write_text("", encoding="utf-8")
        # Sticky success: no further operations, no state replacement.
        third = subprocess.run([bash, str(dest)], env=env, capture_output=True, text=True)
        if third.returncode != 0:
            raise CtError("sticky rerun failed")
        if (install / "compose.yml").read_bytes() != before:
            raise CtError("sticky rerun replaced compose")
        if (install / "data" / "keep.txt").read_text(encoding="utf-8") != "operator-data":
            raise CtError("sticky rerun changed operator data")
        if log.read_text(encoding="utf-8").strip():
            raise CtError("sticky rerun performed docker operations")
        # refusal: no docker CLI
        bad_env = dict(env, PATH="/nonexistent")
        refused = subprocess.run([bash, str(dest)], env=bad_env, capture_output=True, text=True)
        if refused.returncode == 0:
            raise CtError("missing docker CLI was accepted")
        # refusal: moving image tag
        (share / "controller-image.txt").write_text("atharvnaphade/carbonpanel:stable\n", encoding="utf-8")
        (state / "firstboot.done").unlink(missing_ok=True)
        shutil.rmtree(install)
        install.mkdir()
        refused_tag = subprocess.run([bash, str(dest)], env=env, capture_output=True, text=True)
        if refused_tag.returncode == 0:
            raise CtError("moving image tag was accepted")
        return {"status": "PASS", "checks": ["failed-pull", "retry", "sticky-success", "no-docker-refusal", "moving-tag-refusal"]}


def run_candidate_firstboot_fixture(firstboot_source, installer_source, candidate,
                                    image_archive_bytes):
    """Inert candidate first-boot: embedded image load, local install, refusals."""
    bash = _bash_binary()
    with tempfile.TemporaryDirectory() as td:
        root = Path(td)
        share, state, install = root / "share", root / "state", root / "install"
        share.mkdir(); state.mkdir(); install.mkdir()
        script = (firstboot_source).read_text(encoding="utf-8")
        script = (script.replace("/usr/local/share/carbon-panel", _posix(share))
                        .replace("/opt/carbon-panel", _posix(install))
                        .replace("/var/lib/carbon-panel-ct", _posix(state)))
        dest = root / "firstboot.sh"
        dest.write_text(script, encoding="utf-8")
        dest.chmod(0o755)
        (share / "candidate.json").write_text(json.dumps(candidate), encoding="utf-8")
        image_id = candidate["image"]["config_digest"]
        (share / "controller-image.txt").write_text(image_id + "\n", encoding="utf-8")
        (share / "controller-image.docker.tar").write_bytes(image_archive_bytes)
        digest = _sha256_bytes(image_archive_bytes)
        (share / "controller-image.docker.tar.sha256").write_text(
            "%s  controller-image.docker.tar\n" % digest, encoding="utf-8")
        (share / "install-carbon-panel.sh").write_text(
            '#!/usr/bin/env bash\n'
            'set -euo pipefail\n'
            'dir="$3"; image="$5"\n'
            'mkdir -p "$dir/data" "$dir/backups" "$dir/tmp"\n'
            'printf "image: %s\\n" "$image" > "$dir/compose.yml"\n'
            'touch "$dir/.carbon-panel-install-owned"\n'
            'echo "install $*" >>"$INSTALL_STUB_LOG"\n'
            'if [ "${FAIL_INSTALL:-0}" = "1" ]; then exit 1; fi\n'
            'rm -f "$dir/.carbon-panel-install-owned"\n'
            'touch "$SERVICE_STATE"\n', encoding="utf-8")
        (share / "install-carbon-panel.sh").chmod(0o755)
        bindir = root / "bin"; bindir.mkdir()
        docker = bindir / "docker"
        docker.write_text(
            '#!/usr/bin/env bash\n'
            'set -euo pipefail\n'
            'echo "$*" >>"$DOCKER_STUB_LOG"\n'
            'if [ "${1:-}" = "info" ]; then exit 0; fi\n'
            'if [ "${1:-}" = "context" ]; then\n'
            '  if [ "${2:-}" = "show" ]; then printf "default\\n"; exit 0; fi\n'
            '  if [ "${2:-}" = "inspect" ]; then printf "unix:///var/run/docker.sock\\n"; exit 0; fi\n'
            'fi\n'
            'if [ "${1:-}" = "compose" ] && [ "${2:-}" = "version" ]; then exit 0; fi\n'
            'if [ "${1:-}" = "load" ]; then\n'
            '  [ "${FAIL_LOAD:-0}" = "1" ] && exit 1\n'
            '  touch "$LOADED"\n'
            '  exit 0\n'
            'fi\n'
            'if [ "${1:-}" = "image" ] && [ "${2:-}" = "inspect" ]; then\n'
            '  [ -f "$LOADED" ] && [ "${3:-}" = "$IMAGE_ID" ] && exit 0\n'
            '  exit 1\n'
            'fi\n'
            'if [ "${1:-}" = "compose" ] && [ "${2:-}" = "pull" ]; then\n'
            '  echo "UNEXPECTED PULL" >>"$DOCKER_STUB_LOG"\n'
            '  exit 1\n'
            'fi\n'
            'exit 0\n', encoding="utf-8")
        docker.chmod(0o755)
        dlog, ilog, loaded = root / "docker.log", root / "install.log", root / "loaded"
        env = dict(os.environ, PATH=_fixture_path(bindir), DOCKER_STUB_LOG=_posix(dlog),
                   INSTALL_STUB_LOG=_posix(ilog), SERVICE_STATE=_posix(root / "service.state"),
                   LOADED=_posix(loaded), IMAGE_ID=image_id)
        first = subprocess.run([bash, str(dest)], env=env, capture_output=True, text=True)
        if first.returncode != 0:
            raise CtError("candidate first boot failed: " + first.stderr)
        if not (state / "firstboot.done").is_file():
            raise CtError("candidate first boot did not write the success marker")
        ops = dlog.read_text(encoding="utf-8")
        installs = ilog.read_text(encoding="utf-8")
        if "load -i" not in ops or "image inspect" not in ops:
            raise CtError("candidate first boot did not load and verify the image")
        if "--local-image" not in installs or image_id not in installs:
            raise CtError("candidate first boot did not delegate a local install")
        if "UNEXPECTED PULL" in ops:
            raise CtError("candidate first boot attempted a registry pull")
        if image_id not in (install / "compose.yml").read_text(encoding="utf-8"):
            raise CtError("candidate compose does not pin the local image ID")
        # Sticky success: no further docker operations or state replacement.
        dlog.write_text("", encoding="utf-8")
        ilog.write_text("", encoding="utf-8")
        before = (install / "compose.yml").read_bytes()
        sticky = subprocess.run([bash, str(dest)], env=env, capture_output=True, text=True)
        if sticky.returncode != 0 or dlog.read_text(encoding="utf-8").strip():
            raise CtError("candidate sticky rerun performed docker operations")
        if (install / "compose.yml").read_bytes() != before:
            raise CtError("candidate sticky rerun replaced compose")
        # Failed load must not write the success marker.
        (state / "firstboot.done").unlink(missing_ok=True)
        loaded.unlink(missing_ok=True)
        shutil.rmtree(install); install.mkdir()
        bad = subprocess.run([bash, str(dest)],
                             env=dict(env, FAIL_LOAD="1"), capture_output=True, text=True)
        if bad.returncode == 0 or (state / "firstboot.done").exists():
            raise CtError("candidate failed image load was reported as success")
        # Tampered embedded image is refused before load.
        (share / "controller-image.docker.tar").write_bytes(b"tampered")
        bad_sum = subprocess.run([bash, str(dest)], env=env, capture_output=True, text=True)
        if bad_sum.returncode == 0 or (state / "firstboot.done").exists():
            raise CtError("candidate tampered image was accepted")
        return {"status": "PASS", "checks": [
            "embedded-load", "local-install", "no-pull", "sticky-success",
            "failed-load-refusal", "checksum-refusal"]}


def publication_gate(event, ref, trusted_sha, version, artifact_sha256, identity,
                     publish, main_sha=None, ci_success=None):
    reasons = []
    if event != "workflow_dispatch":
        reasons.append("only explicit workflow_dispatch can publish")
    if ref != "refs/heads/main":
        reasons.append("publication ref must be refs/heads/main")
    if re.fullmatch(r"[0-9a-f]{40}", trusted_sha or "") is None:
        reasons.append("trusted_sha must be a full 40-hex commit")
    if main_sha is not None and main_sha != trusted_sha:
        reasons.append("trusted_sha is not current main")
    if ci_success is not True:
        reasons.append("exact-commit main CI is not verified successful")
    if VERSION.fullmatch(version or "") is None:
        if CANDIDATE_VERSION.fullmatch(version or ""):
            reasons.append("candidate CT archives are rehearsal-only and never published")
        else:
            reasons.append("version must be in the controller-ct-v domain")
    if SHA256.fullmatch(artifact_sha256 or "") is None:
        reasons.append("artifact_sha256 must be a full 64-hex digest")
    identity = identity or ""
    for token in (version or "", (trusted_sha or "")[:12], (artifact_sha256 or "")[:12], "oss-runtime"):
        if token not in identity:
            reasons.append("identity assertion is not bound to " + (token[:12] or "a required field"))
    allowed = not reasons and publish is True
    return {
        "allowed": allowed,
        "reason": "" if allowed else ("publication opt-in false" if not reasons else "; ".join(reasons)),
        "stage_only": not reasons and publish is not True,
    }


def build_parser():
    p = argparse.ArgumentParser(description=__doc__)
    sub = p.add_subparsers(dest="command", required=True)
    sub.add_parser("verify-manifest", help="check manifest against checked-in trusted sources")
    vc = sub.add_parser("verify-candidate", help="verify a checked-in candidate ledger and its staged inputs")
    vc.add_argument("--candidate", required=True)
    vc.add_argument("--linux-archive")
    vc.add_argument("--oci-archive")
    vc.add_argument("--stage-receipt")
    vc.add_argument("--checksums")
    vc.add_argument("--release-manifest")

    dc = sub.add_parser("derive-candidate", help="derive a candidate ledger from verified staged inputs (no invented hashes)")
    dc.add_argument("--product-version", required=True)
    dc.add_argument("--stage-run", required=True)
    dc.add_argument("--linux-archive", required=True)
    dc.add_argument("--oci-archive", required=True)
    dc.add_argument("--stage-receipt", required=True)
    dc.add_argument("--checksums", required=True)
    dc.add_argument("--release-manifest", required=True)
    dc.add_argument("--candidate-n", type=int, default=1)
    dc.add_argument("--artifact-version")
    dc.add_argument("--out", help="write the derived ledger JSON to this path")
    b = sub.add_parser("build", help="assemble rootfs staging from verified inputs")
    b.add_argument("--staging", required=True)
    b.add_argument("--fixture", action="store_true")
    b.add_argument("--base-archive")
    b.add_argument("--docker-key")
    b.add_argument("--package-receipt")
    b.add_argument("--prepared-rootfs", help="already-prepared rootfs tree from the owned build runner")
    b.add_argument("--candidate", help="checked-in candidate ledger (build-only, never publishable)")
    b.add_argument("--image-archive", help="verified OCI image archive for the candidate")
    a = sub.add_parser("make-archive", help="package staging as checksum-bound tar.zst")
    a.add_argument("--staging", required=True)
    a.add_argument("--out", required=True)
    a.add_argument("--version", required=True)
    a.add_argument("--candidate")
    v = sub.add_parser("verify-archive", help="verify layout, pinning and safety gates")
    v.add_argument("--archive", required=True)
    v.add_argument("--checksum", required=True)
    v.add_argument("--require-real", action="store_true", help="refuse fixture receipts (write/publication path)")
    v.add_argument("--candidate")
    f = sub.add_parser("check-firstboot", help="inert first-boot success/refusal/idempotence fixture")
    g = sub.add_parser("publish-gate", help="guarded publication decision (never publishes)")
    g.add_argument("--event", required=True)
    g.add_argument("--ref", required=True)
    g.add_argument("--trusted-sha", required=True)
    g.add_argument("--version", required=True)
    g.add_argument("--artifact-sha256", required=True)
    g.add_argument("--identity", default="")
    g.add_argument("--publish", action="store_true")
    g.add_argument("--main-sha")
    g.add_argument("--ci-success", action="store_true")
    return p


def main(argv=None):
    args = build_parser().parse_args(argv)
    try:
        m = load_manifest()
        if args.command == "verify-manifest":
            print(json.dumps(verify_manifest_against_repo(m), sort_keys=True))
        elif args.command == "verify-candidate":
            c = load_candidate(args.candidate)
            print(json.dumps(verify_candidate_inputs(
                c, linux_archive=args.linux_archive, oci_archive=args.oci_archive,
                stage_receipt=args.stage_receipt, checksums=args.checksums,
                release_manifest=args.release_manifest), sort_keys=True))
        elif args.command == "derive-candidate":
            c = derive_candidate_ledger(
                args.product_version, args.stage_run,
                linux_archive=args.linux_archive, oci_archive=args.oci_archive,
                stage_receipt=args.stage_receipt, checksums=args.checksums,
                release_manifest=args.release_manifest,
                candidate_n=args.candidate_n, artifact_version=args.artifact_version)
            rendered = json.dumps(c, indent=2, sort_keys=False) + "\n"
            if args.out:
                Path(args.out).write_text(rendered, encoding="utf-8", newline="\n")
            print(rendered, end="")
        elif args.command == "build":
            print(json.dumps(build_rootfs(args.staging, m, fixture=args.fixture,
                                          base_archive=Path(args.base_archive) if args.base_archive else None,
                                          docker_key=Path(args.docker_key) if args.docker_key else None,
                                          package_receipt=args.package_receipt,
                                          prepared_rootfs=args.prepared_rootfs,
                                          candidate=load_candidate(args.candidate) if args.candidate else None,
                                          candidate_oci=Path(args.image_archive) if args.image_archive else None),
                              sort_keys=True, default=str))
        elif args.command == "make-archive":
            print(json.dumps(make_archive(args.staging, args.out, args.version, m,
                                          candidate=load_candidate(args.candidate) if args.candidate else None),
                              sort_keys=True))
        elif args.command == "verify-archive":
            print(json.dumps(verify_archive(args.archive, args.checksum, m,
                                            require_real=args.require_real,
                                            candidate=load_candidate(args.candidate) if args.candidate else None),
                              sort_keys=True))
        elif args.command == "check-firstboot":
            print(json.dumps(run_firstboot_fixture(
                FIRSTBOOT / "carbon-panel-ct-firstboot.sh",
                ROOT / "scripts" / "proxmox" / "install-carbon-panel.sh",
                m["controller"]["image"]), sort_keys=True))
        elif args.command == "publish-gate":
            print(json.dumps(publication_gate(
                args.event, args.ref, args.trusted_sha, args.version,
                args.artifact_sha256, args.identity, args.publish,
                main_sha=args.main_sha, ci_success=args.ci_success), sort_keys=True))
    except (CtError, ValueError, KeyError, OSError) as exc:
        print("error: " + str(exc), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
