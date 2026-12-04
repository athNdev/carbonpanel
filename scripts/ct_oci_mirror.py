#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""OSS-415: bounded OCI mirror for the already-verified controller CT artifact.

The CT template is distributed as a generic OCI artifact under DEDICATED
packages. It never shares a repository, tag or alias with the Carbon Panel
product image. The exact same three files that the draft release attaches are
the only layers:

  * carbonpanel-controller-ct.tar.zst
  * carbonpanel-controller-ct.tar.zst.sha256
  * package-receipt.json

Only one immutable version tag is used in each package:
``controller-ct-vMAJOR.MINOR.PATCH``. There is no ``latest``, ``stable`` or
product-tag write. Every command is a local dry run unless ``--execute`` is
explicitly passed; even then the only registry write is ``oras push`` for a
missing tag. Existing tags are accepted only when the live manifest has the
same config, layer digests, annotations and source binding. The exact Docker
Hub version-tag state is read through the job's authenticated ORAS path, so an
authenticated 404 (absent or private repository) is publishable while a
present different digest still refuses. The public GitHub Packages API cannot
prove tag absence (private or token-invisible packages also 404), so GHCR tags
are confirmed through the same authenticated ORAS descriptor before deciding.
Anything unknown refuses before a write.
"""
from __future__ import annotations

import argparse
import datetime
import hashlib
import json
import re
import subprocess
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
LANE = ROOT / "packaging" / "proxmox-controller-ct"
MANIFEST = LANE / "manifest.json"
PACKAGES = LANE / "docker-packages.json"

ARCHIVE = "carbonpanel-controller-ct.tar.zst"
CHECKSUM = ARCHIVE + ".sha256"
RECEIPT = "package-receipt.json"
# ORAS 1.4 refuses a --config path outside --output, so the pulled config blob
# stays inside the output directory and verify_pulled ignores exactly that one
# file while still hashing every layer.
PULL_CONFIG = "config.json"
FAMILY = "carbonpanel-controller-ct"
SOURCE_REPOSITORY = "https://github.com/athNdev/carbonpanel"
WORKFLOW = ".github/workflows/proxmox-controller-ct.yml"

VERSION = re.compile(r"^controller-ct-v\d+\.\d+\.\d+$")
SHA256 = re.compile(r"^[0-9a-f]{64}$")
COMMIT = re.compile(r"^[0-9a-f]{40}$")
DIGEST = re.compile(r"^sha256:[0-9a-f]{64}$")
RFC3339 = re.compile(
    r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$")
PRODUCT_IMAGE = re.compile(r"(^|/)carbonpanel(?::|$)")
MOVING_TAG = frozenset({"latest", "stable", "nightly", "main", "master"})

ARTIFACT_TYPE = "application/vnd.carbonpanel.controller-ct.v1"
CONFIG_MEDIA_TYPE = "application/vnd.carbonpanel.controller-ct.config.v1+json"
LAYER_TYPES = {
    ARCHIVE: "application/vnd.carbonpanel.controller-ct.rootfs.v1.tar+zstd",
    CHECKSUM: "text/plain",
    RECEIPT: "application/vnd.carbonpanel.controller-ct.package-receipt.v1+json",
}

# Dedicated packages only. The normal panel repositories are deliberately not
# names in this table, so no product tag can be selected by a plan.
TARGETS = (
    ("ghcr", "ghcr.io", "athndev/carbonpanel-controller-ct"),
    ("dockerhub", "docker.io", "atharvnaphade/carbonpanel-controller-ct"),
)


class MirrorError(RuntimeError):
    pass


def sha256_file(path) -> str:
    digest = hashlib.sha256()
    with Path(path).open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _sha(value, label):
    if SHA256.fullmatch(str(value or "")) is None:
        raise MirrorError(label + " must be a full lowercase 64-hex SHA-256")
    return str(value)


def _digest(value, label):
    if DIGEST.fullmatch(str(value or "")) is None:
        raise MirrorError(label + " must be a sha256:<64-hex> digest")
    return str(value)


def load_manifest():
    manifest = json.loads(MANIFEST.read_text(encoding="utf-8"))
    if manifest.get("schema") != "carbonpanel.proxmox-controller-ct.manifest/v1":
        raise MirrorError("unexpected controller CT manifest schema")
    if manifest.get("artifact_family") != FAMILY:
        raise MirrorError("unexpected controller CT artifact family")
    if manifest.get("version_domain") != "controller-ct-v":
        raise MirrorError("controller CT must use the independent version domain")
    image = manifest.get("controller", {}).get("image", "")
    if "@sha256:" not in image or ":latest" in image:
        raise MirrorError("controller image must be pinned by digest, never a moving tag")
    _sha(image.split("@sha256:", 1)[1], "controller image digest")
    if manifest.get("base", {}).get("suite") != "trixie":
        raise MirrorError("controller CT base must remain Debian 13 trixie")
    return manifest


def _validate_receipt(path, manifest):
    receipt = json.loads(Path(path).read_text(encoding="utf-8"))
    if receipt.get("schema") != "carbonpanel.proxmox-controller-ct.docker-receipt/v1":
        raise MirrorError("unexpected package receipt schema")
    if receipt.get("fixture") is not False:
        raise MirrorError("fixture package receipt cannot be mirrored")
    if receipt.get("publishable") is not True:
        raise MirrorError("package receipt is not publishable")
    if receipt.get("signed_repo_required") is not True:
        raise MirrorError("package receipt is not bound to a signed repository")
    if receipt.get("base_suite") != manifest["base"]["suite"]:
        raise MirrorError("package receipt base suite does not match the manifest")
    if receipt.get("key_fingerprint") != manifest["runtime"]["apt_key_fingerprint"]:
        raise MirrorError("package receipt Docker key fingerprint does not match the manifest")
    _sha(receipt.get("base_release_sha256"), "receipt base_release_sha256")
    expected = set(json.loads(PACKAGES.read_text(encoding="utf-8"))["packages"])
    if set(receipt.get("packages") or []) != expected:
        raise MirrorError("package receipt package set does not match the manifest")
    digests = receipt.get("package_sha256") or {}
    if set(digests) != expected:
        raise MirrorError("package receipt per-package digests are incomplete")
    for name, value in digests.items():
        _sha(value, "receipt package_sha256[" + name + "]")
    return receipt


def _checksum_digest(archive, checksum):
    parts = Path(checksum).read_text(encoding="utf-8").split()
    if len(parts) != 2:
        raise MirrorError("checksum file must contain exactly '<sha256>  <filename>'")
    digest, name = parts
    _sha(digest, "archive checksum")
    if Path(name).name != Path(archive).name:
        raise MirrorError("checksum filename does not match the archive")
    actual = sha256_file(archive)
    if digest != actual:
        raise MirrorError("archive checksum does not match the exact archive bytes")
    return digest


def _layer_record(path, media_type):
    path = Path(path)
    if not path.is_file():
        raise MirrorError("required OCI layer is missing: " + str(path))
    return {
        "title": path.name,
        "path": str(path.resolve()),
        "media_type": media_type,
        "sha256": sha256_file(path),
        "size": path.stat().st_size,
    }


def _targets(version):
    return [
        {
            "name": name,
            "registry": registry,
            "repository": registry + "/" + repository,
            "tag": version,
            "reference": registry + "/" + repository + ":" + version,
        }
        for name, registry, repository in TARGETS
    ]


def validate_target_reference(reference, version):
    """Only the two dedicated CT packages and the exact immutable tag are legal."""
    if VERSION.fullmatch(version or "") is None:
        raise MirrorError("version must use the controller-ct-vMAJOR.MINOR.PATCH domain")
    if reference in MOVING_TAG or reference.rsplit(":", 1)[-1] in MOVING_TAG:
        raise MirrorError("moving tag is forbidden for the CT OCI mirror")
    if "@" in reference:
        raise MirrorError("target must be a tag reference, not a digest reference")
    for _, registry, repository in TARGETS:
        expected = registry + "/" + repository + ":" + version
        if reference == expected:
            if PRODUCT_IMAGE.search(registry + "/" + repository):
                raise MirrorError("CT mirror may not use a product image repository")
            return reference
    raise MirrorError("reference is not a dedicated CT OCI package at the immutable version tag")


def _created(value):
    """Require a deterministic RFC3339 timestamp so pushes are reproducible."""
    if not isinstance(value, str) or RFC3339.fullmatch(value.strip()) is None:
        raise MirrorError("created timestamp must be a full RFC3339 date-time")
    try:
        datetime.datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError as error:
        raise MirrorError("created timestamp must be RFC3339") from error
    return value


def _annotations(version, source_sha, manifest, archive_sha, receipt_sha, created):
    return {
        "org.opencontainers.image.title": "Carbon Panel controller CT",
        "org.opencontainers.image.description":
            "Debian 13 unprivileged amd64 Proxmox system CT rootfs for the Carbon Panel controller.",
        "org.opencontainers.image.version": version,
        "org.opencontainers.image.revision": source_sha,
        "org.opencontainers.image.created": created,
        "org.opencontainers.image.source": SOURCE_REPOSITORY,
        "org.opencontainers.image.licenses": "MPL-2.0",
        "com.carbonpanel.artifact.family": FAMILY,
        "com.carbonpanel.version.domain": "controller-ct-v",
        "com.carbonpanel.controller.image": manifest["controller"]["image"],
        "com.carbonpanel.ct.archive.sha256": archive_sha,
        "com.carbonpanel.ct.receipt.sha256": receipt_sha,
    }


def build_plan(layers_dir, out_dir, version, source_sha, created,
               source_ref="refs/heads/main"):
    """Validate the three exact inputs and write a deterministic ORAS plan.

    No network call and no registry write occurs here.
    """
    if VERSION.fullmatch(version or "") is None:
        raise MirrorError("version must use the controller-ct-vMAJOR.MINOR.PATCH domain")
    if COMMIT.fullmatch(source_sha or "") is None:
        raise MirrorError("source SHA must be a full 40-hex commit")
    if source_ref != "refs/heads/main":
        raise MirrorError("CT OCI mirror publication is restricted to refs/heads/main")
    created = _created(created)
    layers_dir = Path(layers_dir)
    out_dir = Path(out_dir)
    manifest = load_manifest()

    archive = layers_dir / ARCHIVE
    checksum = layers_dir / CHECKSUM
    receipt_path = layers_dir / RECEIPT
    for required in (archive, checksum, receipt_path):
        if not required.is_file():
            raise MirrorError("the exact verified CT artifact is incomplete: " + required.name)
    archive_sha = _checksum_digest(archive, checksum)
    receipt = _validate_receipt(receipt_path, manifest)
    receipt_sha = sha256_file(receipt_path)

    layers = [
        _layer_record(archive, LAYER_TYPES[ARCHIVE]),
        _layer_record(checksum, LAYER_TYPES[CHECKSUM]),
        _layer_record(receipt_path, LAYER_TYPES[RECEIPT]),
    ]
    targets = _targets(version)
    for target in targets:
        validate_target_reference(target["reference"], version)

    config = {
        "schema": "carbonpanel.proxmox-controller-ct.oci/v1",
        "artifact_family": FAMILY,
        "version_domain": "controller-ct-v",
        "version": version,
        "source": {
            "repository": SOURCE_REPOSITORY,
            "commit": source_sha,
            "ref": source_ref,
            "workflow": WORKFLOW,
        },
        "created": created,
        "controller_image": manifest["controller"]["image"],
        "base_suite": manifest["base"]["suite"],
        "archive_sha256": archive_sha,
        "receipt_sha256": receipt_sha,
        "package_receipt_publishable": receipt["publishable"],
        "layers": [{"title": layer["title"], "sha256": layer["sha256"],
                    "size": layer["size"]} for layer in layers],
    }
    config_bytes = (json.dumps(config, indent=2, sort_keys=True) + "\n").encode("utf-8")

    out_dir.mkdir(parents=True, exist_ok=True)
    config_path = out_dir / "config.json"
    config_path.write_bytes(config_bytes)
    plan = {
        "schema": "carbonpanel.proxmox-controller-ct.oci-plan/v1",
        "version": version,
        "source_sha": source_sha,
        "source_ref": source_ref,
        "layers_dir": str(layers_dir.resolve()),
        "artifact_type": ARTIFACT_TYPE,
        "config": {
            "path": str(config_path.resolve()),
            "media_type": CONFIG_MEDIA_TYPE,
            "sha256": hashlib.sha256(config_bytes).hexdigest(),
            "size": len(config_bytes),
        },
        "layers": layers,
        "annotations": _annotations(version, source_sha, manifest, archive_sha,
                                    receipt_sha, created),
        "targets": targets,
    }
    (out_dir / "plan.json").write_text(
        json.dumps(plan, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    return plan


def load_plan(path):
    plan = json.loads(Path(path).read_text(encoding="utf-8"))
    if plan.get("schema") != "carbonpanel.proxmox-controller-ct.oci-plan/v1":
        raise MirrorError("unexpected plan schema")
    targets = plan.get("targets") or []
    if [target.get("name") for target in targets] != [name for name, _, _ in TARGETS]:
        raise MirrorError("plan must contain exactly the dedicated CT OCI targets")
    for target in targets:
        validate_target_reference(target["reference"], plan.get("version"))
    if not Path(plan.get("layers_dir", "")).is_dir():
        raise MirrorError("plan artifact directory is missing")
    for layer in plan.get("layers") or []:
        source = Path(layer.get("path", ""))
        if not source.is_file() or sha256_file(source) != layer.get("sha256"):
            raise MirrorError("plan layer bytes no longer match the verified artifact: " +
                              str(layer.get("title", "?")))
    config = Path(plan.get("config", {}).get("path", ""))
    if not config.is_file() or sha256_file(config) != plan["config"].get("sha256"):
        raise MirrorError("plan OCI config no longer matches the recorded binding")
    return plan


def _prefix(oras):
    if isinstance(oras, str):
        return [oras]
    return list(oras)


def _run(prefix, args, cwd=None):
    try:
        return subprocess.run(prefix + args, capture_output=True, text=True,
                              check=False, cwd=cwd)
    except OSError as error:
        raise MirrorError("ORAS executable is not available: " + str(error)) from error


def _single_digest(output):
    found = set(re.findall(r"sha256:[0-9a-f]{64}", output or ""))
    if len(found) != 1:
        raise MirrorError("ORAS did not report exactly one manifest digest")
    return found.pop()


def push_argv(plan, target, manifest_out=None):
    config = plan["config"]
    argv = [
        "push",
        "--artifact-type", plan["artifact_type"],
        "--config", config["path"] + ":" + config["media_type"],
    ]
    for key, value in sorted(plan["annotations"].items()):
        argv += ["--annotation", key + "=" + value]
    argv += ["--format", "go-template={{.digest}}"]
    if manifest_out:
        argv += ["--export-manifest", str(manifest_out)]
    argv.append(target["reference"])
    for layer in plan["layers"]:
        # ORAS uses the exact path argument as the layer title. Run from the
        # artifact directory and pass bare filenames so pulls write the three
        # expected relative file names, never an absolute host path.
        argv.append(layer["title"] + ":" + layer["media_type"])
    return argv


def push_target(plan, target_name, oras="oras", manifest_out=None, execute=False):
    target = next((item for item in plan["targets"] if item["name"] == target_name), None)
    if target is None:
        raise MirrorError("unknown OCI target: " + str(target_name))
    argv = push_argv(plan, target, manifest_out)
    if not execute:
        return {"action": "dry-run", "target": target_name,
                "reference": target["reference"], "argv": _prefix(oras) + argv}
    if manifest_out:
        Path(manifest_out).parent.mkdir(parents=True, exist_ok=True)
    result = _run(_prefix(oras), argv, cwd=plan["layers_dir"])
    if result.returncode != 0:
        raise MirrorError("oras push failed for %s: %s" % (
            target["reference"], (result.stderr or result.stdout).strip()))
    return {"action": "pushed", "target": target_name,
            "reference": target["reference"], "digest": _single_digest(result.stdout)}


# Only a registry's unambiguous missing-manifest response is definitive
# absence. Generic 404/"not found" text also occurs for proxy, transport, auth
# and transient failures, so those stay unknown and refuse before any push.
DEFINITIVE_MANIFEST_MISSING = ("manifest unknown", "name unknown",
                               "no such manifest", "unknown manifest")
AMBIGUOUS_MANIFEST_FAILURE = ("unauthorized", "denied", "forbidden",
                              "connection", "timeout", "temporar",
                              "server error", "unavailable", "proxy", "tls",
                              "handshake", "eof", "reset")


def _manifest_absence_is_definitive(text, reference):
    """True only for an unambiguous registry 404 for the exact reference.

    ORAS reports a missing tag as ``Error: <reference>: not found``; that is
    the only generic not-found form accepted. Proxy/transport 404s, auth
    failures and transient errors remain unknown even when they mention a
    404 or "not found".
    """
    lowered = (text or "").lower()
    if any(token in lowered for token in AMBIGUOUS_MANIFEST_FAILURE):
        return False
    if any(token in lowered for token in DEFINITIVE_MANIFEST_MISSING):
        return True
    pattern = (r"(?m)^\s*(?:error:\s*)?" + re.escape(reference.lower()) +
               r":\s*not found\s*$")
    return bool(re.search(pattern, lowered))


def _manifest_descriptor(target, oras, execute):
    args = ["manifest", "fetch", "--descriptor", target["reference"]]
    if not execute:
        return {"state": "dry-run", "argv": _prefix(oras) + args}
    result = _run(_prefix(oras), args)
    text = (result.stdout or "") + "\n" + (result.stderr or "")
    if result.returncode != 0:
        if _manifest_absence_is_definitive(text, target["reference"]):
            return {"state": "absent", "detail": text.strip()}
        return {"state": "unknown", "detail": text.strip()}
    try:
        descriptor = json.loads(result.stdout)
    except ValueError as error:
        raise MirrorError("ORAS descriptor is not JSON: " + str(error)) from error
    digest = _digest(descriptor.get("digest"), "existing manifest digest")
    return {"state": "present", "digest": digest, "descriptor": descriptor}


def _fetch_manifest(target, oras, out_path, execute, digest=None):
    reference = target["reference"]
    if digest is not None:
        reference += "@" + digest
    args = ["manifest", "fetch", "--output", str(out_path), reference]
    if not execute:
        return {"state": "dry-run", "argv": _prefix(oras) + args}
    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    result = _run(_prefix(oras), args)
    if result.returncode != 0:
        return {"state": "unknown",
                "detail": (result.stderr or result.stdout).strip()}
    try:
        return {"state": "present", "manifest": json.loads(Path(out_path).read_text(encoding="utf-8"))}
    except ValueError as error:
        raise MirrorError("ORAS manifest is not JSON: " + str(error)) from error


def verify_manifest(plan, manifest):
    if not isinstance(manifest, dict):
        raise MirrorError("OCI manifest is not a JSON object")
    if manifest.get("schemaVersion") != 2:
        raise MirrorError("OCI manifest schemaVersion must be 2")
    if manifest.get("artifactType") != plan["artifact_type"]:
        raise MirrorError("OCI manifest artifactType is not the CT artifact type")
    config = manifest.get("config") or {}
    if config.get("mediaType") != plan["config"]["media_type"]:
        raise MirrorError("OCI manifest config media type mismatch")
    if config.get("digest") != "sha256:" + plan["config"]["sha256"]:
        raise MirrorError("OCI manifest config digest mismatch")
    if config.get("size") != plan["config"]["size"]:
        raise MirrorError("OCI manifest config size mismatch")
    annotations = manifest.get("annotations") or {}
    for key, value in plan["annotations"].items():
        if annotations.get(key) != value:
            raise MirrorError("OCI manifest annotation mismatch: " + key)
    layers = manifest.get("layers") or []
    if len(layers) != len(plan["layers"]):
        raise MirrorError("OCI manifest layer count mismatch")
    by_digest = {}
    for layer in layers:
        layer_digest = layer.get("digest")
        if layer_digest in by_digest:
            raise MirrorError("duplicate OCI layer digest")
        by_digest[layer_digest] = layer
    if len(by_digest) != len(plan["layers"]):
        raise MirrorError("OCI manifest does not contain three distinct layers")
    for expected in plan["layers"]:
        layer = by_digest.get("sha256:" + expected["sha256"])
        if layer is None:
            raise MirrorError("OCI manifest layer digest mismatch: " + expected["title"])
        if layer.get("size") != expected["size"]:
            raise MirrorError("OCI manifest layer size mismatch: " + expected["title"])
        if layer.get("mediaType") != expected["media_type"]:
            raise MirrorError("OCI manifest layer media type mismatch: " + expected["title"])
        title = (layer.get("annotations") or {}).get("org.opencontainers.image.title")
        if title != expected["title"]:
            raise MirrorError("OCI manifest layer title mismatch: " + expected["title"])
    return {"status": "PASS", "layers": len(layers),
            "config_sha256": plan["config"]["sha256"]}


def verify_pulled(plan, pulled_dir, config_path):
    """Byte equality for every pulled layer plus the exact OCI config blob.

    ORAS 1.4 writes ``--config`` inside ``--output`` (outside paths are rejected
    as traversal), so the config blob is allowed as the one extra regular file
    and is ignored by the layer name-set check. Every other entry, including
    symlinks and directories, remains a hard failure.
    """
    pulled_dir = Path(pulled_dir)
    config_path = Path(config_path)
    expected = {layer["title"]: layer for layer in plan["layers"]}
    ignored = None
    if config_path.resolve().parent == pulled_dir.resolve():
        if config_path.name in expected:
            raise MirrorError("pulled OCI config collides with an expected layer")
        ignored = config_path.name
    seen = {}
    for entry in pulled_dir.iterdir():
        if entry.is_symlink() or not entry.is_file():
            raise MirrorError("pulled artifact contains an unexpected entry: " + entry.name)
        if entry.name == ignored:
            continue
        if entry.name in seen:
            raise MirrorError("duplicate pulled layer: " + entry.name)
        seen[entry.name] = entry
    if set(seen) != set(expected):
        raise MirrorError("pulled layer name set does not match the plan")
    for name, layer in expected.items():
        if seen[name].stat().st_size != layer["size"]:
            raise MirrorError("pulled layer size mismatch: " + name)
        if sha256_file(seen[name]) != layer["sha256"]:
            raise MirrorError("pulled layer bytes differ from the verified artifact: " + name)
    if sha256_file(config_path) != plan["config"]["sha256"]:
        raise MirrorError("pulled OCI config differs from the plan binding")
    if Path(config_path).stat().st_size != plan["config"]["size"]:
        raise MirrorError("pulled OCI config size differs from the plan binding")
    return {"status": "PASS", "layers": len(expected),
            "archive_sha256": next(layer["sha256"] for layer in plan["layers"]
                                   if layer["title"] == ARCHIVE)}


def pull_config_path(out_dir):
    """The config blob path ORAS may write without a path-traversal refusal."""
    return Path(out_dir) / PULL_CONFIG


def _pull_argv(plan, target, digest, out_dir, anonymous_auth=None):
    out_dir = Path(out_dir)
    args = ["pull", "--no-tty", "--output", str(out_dir),
            "--config", str(pull_config_path(out_dir))]
    if anonymous_auth:
        args += ["--registry-config", str(anonymous_auth)]
    args.append(target["reference"] + "@" + digest)
    return args


def verify_remote(plan, target_name, digest, oras="oras", work_dir=None, execute=False):
    """Verify live tag -> digest, manifest binding, and two byte-equal pulls."""
    target = next((item for item in plan["targets"] if item["name"] == target_name), None)
    if target is None:
        raise MirrorError("unknown OCI target: " + str(target_name))
    digest = _digest(digest, "published manifest digest")
    work_dir = Path(work_dir or (Path.cwd() / "ct-oci-verify")) / target_name
    work_dir.mkdir(parents=True, exist_ok=True)
    anonymous_auth = work_dir / "anonymous-auth.json"
    anonymous_auth.write_text("{}\n", encoding="utf-8")

    descriptor_args = ["manifest", "fetch", "--descriptor", target["reference"]]
    manifest_fetch = ["manifest", "fetch", "--output", str(work_dir / "manifest.json"),
                      target["reference"] + "@" + digest]
    pulls = {
        "authenticated": _pull_argv(plan, target, digest, work_dir / "authenticated"),
        "anonymous": _pull_argv(plan, target, digest, work_dir / "anonymous",
                                anonymous_auth),
    }
    if not execute:
        return {
            "action": "dry-run",
            "target": target_name,
            "digest": digest,
            "argv": {
                "descriptor": _prefix(oras) + descriptor_args,
                "manifest": _prefix(oras) + manifest_fetch,
                "pulls": {key: _prefix(oras) + value for key, value in pulls.items()},
            },
        }

    observed = _manifest_descriptor(target, oras, True)
    if observed.get("state") != "present":
        raise MirrorError("cannot observe the published CT manifest: " + str(observed))
    if observed["digest"] != digest:
        raise MirrorError("live tag digest differs from the published digest")
    fetched = _fetch_manifest(target, oras, work_dir / "manifest.json", True,
                              observed["digest"])
    if fetched.get("state") != "present":
        raise MirrorError("cannot fetch the published CT manifest by digest")
    verify_manifest(plan, fetched["manifest"])

    for label, args in pulls.items():
        out_dir = work_dir / label
        out_dir.mkdir(parents=True, exist_ok=True)
        result = _run(_prefix(oras), args)
        if result.returncode != 0:
            raise MirrorError("%s pull failed for %s: %s" % (
                label, target["reference"], (result.stderr or result.stdout).strip()))
        verify_pulled(plan, out_dir, pull_config_path(out_dir))
        if label == "anonymous" and anonymous_auth.read_text(encoding="utf-8").strip() != "{}":
            raise MirrorError("anonymous pull config was unexpectedly modified")
    checks = ["tag-digest", "manifest-binding", "authenticated-bytes",
              "anonymous-bytes"]
    if target["registry"] == "docker.io":
        # The anonymous tag probe cannot prove pre-push absence, but after the
        # push it proves the exact tag is publicly visible and pullable.
        state, detail = dockerhub_tag_state(target)
        if state != "present":
            raise MirrorError(
                "published Docker Hub tag is not publicly pullable: " + detail)
        checks.append("anonymous-tag-visibility")
    return {"status": "PASS", "target": target_name, "digest": digest,
            "checks": checks}


def _http_status(text):
    match = re.search(r"(?m)^HTTP/[\d.]+\s+(\d{3})", text or "")
    return int(match.group(1)) if match else None


def _http_body(text):
    return (text or "").split("\n\n", 1)[1] if "\n\n" in (text or "") else ""


def github_package_state(target, gh="gh"):
    """Return absent/present/private/unknown for the dedicated GHCR package."""
    parts = target["repository"].split("/")
    if len(parts) != 3 or parts[0] != "ghcr.io":
        return "unknown", "cannot derive the GHCR owner/package"
    path = "/users/%s/packages/container/%s" % (parts[1], parts[2])
    try:
        result = subprocess.run(
            _prefix(gh) + ["api", path, "--include"],
            capture_output=True, text=True, check=False)
    except OSError as error:
        return "unknown", "cannot read the GitHub Packages API: " + str(error)
    status = _http_status(result.stdout)
    body = _http_body(result.stdout)
    if status == 404 and "Package not found" in body:
        # This endpoint only describes public packages. A private or
        # token-invisible existing package returns the same 404, so this is
        # never proof of absence; the authenticated descriptor decides.
        return "unknown", (
            "GitHub Packages API 404 cannot distinguish an absent package "
            "from a private or token-invisible one")
    if status == 200:
        try:
            visibility = json.loads(body).get("visibility", "")
        except ValueError:
            return "unknown", "GitHub Packages API returned invalid JSON"
        if visibility != "public":
            return "private", "GHCR package visibility is not public"
        return "present", "GHCR package exists and is public"
    return "unknown", "ambiguous GitHub Packages API status " + str(status)


def _dockerhub_repository_visibility(parts, timeout):
    """Anonymous visibility probe; 404 cannot distinguish private from absent."""
    url = "https://hub.docker.com/v2/repositories/%s/%s/" % (parts[1], parts[2])
    request = urllib.request.Request(url, headers={"User-Agent": "carbonpanel-ct-mirror"})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            if response.status != 200:
                return "unknown", "unexpected repository status " + str(response.status)
            payload = json.loads(response.read().decode("utf-8"))
    except urllib.error.HTTPError as error:
        if error.code == 404:
            return "unknown", "repository is not publicly visible (private or absent)"
        return "unknown", "ambiguous repository status " + str(error.code)
    except (urllib.error.URLError, OSError, ValueError) as error:
        return "unknown", "cannot read Docker Hub repository API: " + str(error)
    if payload.get("is_private") is False:
        return "public", "Docker Hub repository is public"
    if payload.get("is_private") is True:
        return "private", "Docker Hub repository is private"
    return "unknown", "Docker Hub repository visibility is not reported"


def dockerhub_tag_state(target, timeout=20):
    """Anonymous public tag visibility; never a pre-push absence proof.

    A private or not-yet-created repository also returns 404 here, so this
    probe is only used after a push to prove the published artifact is
    publicly pullable. Pre-push tag state comes from the authenticated ORAS
    descriptor in :func:`authenticated_tag_state`.
    """
    parts = target["repository"].split("/")
    if len(parts) != 3 or parts[0] != "docker.io":
        return "unknown", "cannot derive the Docker Hub owner/repository"
    url = ("https://hub.docker.com/v2/repositories/%s/%s/tags/%s/" %
           (parts[1], parts[2], target["tag"]))
    request = urllib.request.Request(url, headers={"User-Agent": "carbonpanel-ct-mirror"})
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            if response.status == 200:
                return "present", "Docker Hub tag is visible anonymously"
            return "unknown", "unexpected Docker Hub status " + str(response.status)
    except urllib.error.HTTPError as error:
        if error.code != 404:
            return "unknown", "ambiguous Docker Hub status " + str(error.code)
    except (urllib.error.URLError, OSError) as error:
        return "unknown", "cannot read Docker Hub tag API: " + str(error)
    visibility, detail = _dockerhub_repository_visibility(parts, timeout)
    if visibility == "public":
        return "absent", "definitive 404 for a tag in a public Docker Hub repository"
    return "unknown", ("tag API returned 404 but repository state is %s: %s" %
                       (visibility, detail))


def authenticated_tag_state(target, oras="oras", work_dir=None):
    """Authenticated exact version-tag state for the dedicated Docker Hub package.

    The job already holds Docker Hub credentials for the push, and ORAS reads
    them from the normal Docker config. An authenticated 404 for the exact
    version tag therefore means the tag is genuinely absent (or the repository
    is private/not yet created), which is safe to publish. Authentication or
    transport failures remain ``unknown`` and refuse before any write.
    """
    descriptor = _manifest_descriptor(target, oras, True)
    if descriptor.get("state") != "present":
        if descriptor.get("state") == "absent":
            descriptor["detail"] = (
                "authenticated 404 for the exact version tag (repository absent, "
                "private or tag missing); publishing this tag is safe")
        return descriptor
    out_path = Path(work_dir or ".") / (target["name"] + "-manifest.json")
    fetched = _fetch_manifest(target, oras, out_path, True)
    if fetched.get("state") != "present":
        return fetched
    return {"state": "present", "digest": descriptor["digest"],
            "manifest": fetched["manifest"],
            "detail": "authenticated descriptor for the exact version tag"}


def observe_live(target, oras="oras", gh="gh", work_dir=None):
    if target["registry"] == "ghcr.io":
        state, detail = github_package_state(target, gh)
        if state == "private":
            return {"state": state, "detail": detail}
        # The public Packages API cannot prove tag absence: private or
        # token-invisible packages 404 there too. Always confirm the exact
        # version tag through the job's authenticated ORAS descriptor before
        # any publish decision. A present descriptor is authoritative even
        # when the API could not see the package.
        descriptor = _manifest_descriptor(target, oras, True)
        if descriptor.get("state") != "present":
            descriptor["detail"] = detail + "; " + str(descriptor.get("detail", ""))
            return descriptor
        out_path = Path(work_dir or ".") / (target["name"] + "-manifest.json")
        fetched = _fetch_manifest(target, oras, out_path, True)
        if fetched.get("state") != "present":
            fetched["detail"] = detail + "; " + str(fetched.get("detail", ""))
            return fetched
        return {"state": "present", "digest": descriptor["digest"],
                "manifest": fetched["manifest"], "detail": detail}
    if target["registry"] == "docker.io":
        return authenticated_tag_state(target, oras, work_dir)
    return {"state": "unknown", "detail": "unsupported registry"}


def decide(plan, target, observation):
    state = observation.get("state")
    if state == "absent":
        return {"action": "publish", "digest": "", "reason": observation.get("detail", "")}
    if state == "private":
        return {"action": "refuse", "digest": "",
                "reason": "GHCR package must be made public once in package settings "
                          "before the first anonymous pull can pass"}
    if state != "present":
        return {"action": "refuse", "digest": "",
                "reason": "registry state is unknown: " + str(observation.get("detail", ""))}
    digest = observation.get("digest", "")
    try:
        _digest(digest, "existing manifest digest")
        verify_manifest(plan, observation.get("manifest"))
    except MirrorError as error:
        return {"action": "refuse", "digest": digest,
                "reason": "existing immutable tag does not match this exact artifact: " + str(error)}
    return {"action": "resume", "digest": digest,
            "reason": "existing immutable tag matches the exact artifact"}


def preflight(plan, observations):
    results = []
    for target in plan["targets"]:
        observation = observations[target["name"]]
        decision = decide(plan, target, observation)
        results.append({
            "name": target["name"],
            "reference": target["reference"],
            "action": decision["action"],
            "digest": decision["digest"],
            "reason": decision["reason"],
        })
    resumed = {item["digest"] for item in results if item["action"] == "resume"}
    if len(resumed) > 1:
        for item in results:
            if item["action"] == "resume":
                item["action"] = "refuse"
                item["reason"] = "immutable tags disagree between registries"
    return {"schema": "carbonpanel.proxmox-controller-ct.oci-preflight/v1",
            "targets": results}


def preflight_dry_run(plan, oras="oras", gh="gh"):
    probes = []
    for target in plan["targets"]:
        parts = target["repository"].split("/")
        descriptor = _prefix(oras) + [
            "manifest", "fetch", "--descriptor", target["reference"]]
        if target["registry"] == "ghcr.io":
            probe = _prefix(gh) + [
                "api", "/users/%s/packages/container/%s" % (parts[1], parts[2])]
            post_push = None
        else:
            # Authenticated ORAS is the pre-push absence proof; the anonymous
            # probe runs only after the push.
            probe = descriptor
            post_push = ["GET", "https://hub.docker.com/v2/repositories/%s/%s/tags/%s/" %
                         (parts[1], parts[2], target["tag"])]
        record = {
            "name": target["name"],
            "reference": target["reference"],
            "probe": probe,
            "manifest": descriptor,
        }
        if post_push is not None:
            record["post_push_visibility"] = post_push
        probes.append(record)
    return {"schema": "carbonpanel.proxmox-controller-ct.oci-preflight/v1",
            "action": "dry-run", "targets": probes}


def build_parser():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)

    plan = sub.add_parser("plan", help="validate the exact artifact and write a dry-run ORAS plan")
    plan.add_argument("--layers", required=True)
    plan.add_argument("--version", required=True)
    plan.add_argument("--source-sha", required=True)
    plan.add_argument("--created", required=True,
                      help="deterministic RFC3339 source-commit timestamp")
    plan.add_argument("--source-ref", default="refs/heads/main")
    plan.add_argument("--out", required=True)

    pre = sub.add_parser("preflight", help="read-only registry state decision")
    pre.add_argument("--plan", required=True)
    pre.add_argument("--oras", default="oras")
    pre.add_argument("--gh", default="gh")
    pre.add_argument("--work", default="")
    pre.add_argument("--execute", action="store_true")

    push = sub.add_parser("push", help="dry-run or explicitly push one immutable target")
    push.add_argument("--plan", required=True)
    push.add_argument("--target", required=True)
    push.add_argument("--oras", default="oras")
    push.add_argument("--manifest-out", default="")
    push.add_argument("--execute", action="store_true")

    verify = sub.add_parser("verify-remote", help="verify tag/digest, manifest and byte-equal pulls")
    verify.add_argument("--plan", required=True)
    verify.add_argument("--target", required=True)
    verify.add_argument("--digest", required=True)
    verify.add_argument("--oras", default="oras")
    verify.add_argument("--work", default="")
    verify.add_argument("--execute", action="store_true")

    pulled = sub.add_parser("verify-pulled", help="offline byte equality of a local pull")
    pulled.add_argument("--plan", required=True)
    pulled.add_argument("--dir", required=True)
    pulled.add_argument("--config", required=True)
    return parser


def main(argv=None):
    args = build_parser().parse_args(argv)
    try:
        if args.command == "plan":
            plan = build_plan(args.layers, args.out, args.version, args.source_sha,
                              args.created, args.source_ref)
            print(json.dumps(plan, indent=2, sort_keys=True))
        elif args.command == "preflight":
            plan = load_plan(args.plan)
            if not args.execute:
                print(json.dumps(preflight_dry_run(plan, args.oras, args.gh),
                                 indent=2, sort_keys=True))
                return 0
            observations = {target["name"]: observe_live(
                target, args.oras, args.gh, args.work) for target in plan["targets"]}
            result = preflight(plan, observations)
            print(json.dumps(result, indent=2, sort_keys=True))
            if any(item["action"] not in ("publish", "resume") for item in result["targets"]):
                return 1
        elif args.command == "push":
            plan = load_plan(args.plan)
            result = push_target(plan, args.target, args.oras,
                                 args.manifest_out or None, args.execute)
            print(json.dumps(result, indent=2, sort_keys=True))
        elif args.command == "verify-remote":
            plan = load_plan(args.plan)
            result = verify_remote(plan, args.target, args.digest, args.oras,
                                   args.work or None, args.execute)
            print(json.dumps(result, indent=2, sort_keys=True))
        else:
            plan = load_plan(args.plan)
            print(json.dumps(verify_pulled(plan, args.dir, args.config),
                             indent=2, sort_keys=True))
    except (MirrorError, ValueError, KeyError, OSError) as error:
        print("error: " + str(error), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
