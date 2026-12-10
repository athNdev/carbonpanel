#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""Offline promotion adapter for the Cloudflare Workers Static Assets demo.

``scripts/public_demo_artifact.py`` decides *whether* a packaged tree may be
promoted. This module is the host seam that decides *how* the swap is
rehearsed: it pins the Workers version that is serving traffic, proves the
public demo identity still names that version, activates the qualified version,
and proves the public identity changed to the candidate. Any disagreement rolls
the active deployment back to the pinned version and re-verifies that identity.

The provider is a port. ``CloudflareWorkersProvider`` speaks the documented
Workers versions/deployments API through an injected transport, so the seam is
fully testable offline; the account, token and public origin are host inputs
that are never read or mutated by the tests. Version identity comes from the
``carbonpanel/source-commit`` Workers annotation written when the candidate is
uploaded, so a deployment can be tied back to the exact 40-hex commit without
trusting a mutable public page alone.
"""

import argparse
import json
import os
from pathlib import Path
import re
import sys
import urllib.error
import urllib.request
from datetime import datetime, timezone

SCHEMA = "carbon-panel-public-demo-cf-promotion/v1"
PROFILE = "public-demo"
API = "https://api.cloudflare.com/client/v4"
SOURCE_ANNOTATION = "carbonpanel/source-commit"
SHA = re.compile(r"[0-9a-f]{40}")
DIGEST = re.compile(r"sha256:[0-9a-f]{64}")
ACCOUNT = re.compile(r"[0-9a-f]{32}")


class PromotionError(Exception):
    """A qualification, deployment or rollback that does not satisfy the seam."""


def require(condition, message):
    if not condition:
        raise PromotionError(message)


def utc_now():
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def write_json(path, value):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(json.dumps(value, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    os.replace(temporary, path)


def read_json(path):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8-sig"))
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        raise PromotionError(f"cannot read JSON from {path}: {error}") from error


def validate_qualification(qualification, source_commit):
    """Return the normalized decision or refuse a stale/mismatched one.

    Byte verification belongs to ``verify_promotion``. This adapter re-checks
    the identity fields it is about to act on: the decision must be eligible,
    for this exact commit, freshly qualified by that commit's Nightly receipt,
    and carrying a different retained last-good commit to roll back to.
    """
    require(isinstance(qualification, dict), "qualification must be a JSON object")
    require(isinstance(source_commit, str) and SHA.fullmatch(source_commit),
            "source commit must be a full 40-hex SHA")
    require(qualification.get("eligible") is True,
            "qualification is not eligible; refusing to activate a deployment")
    require(qualification.get("action") == "promote",
            f"qualification action is {qualification.get('action')!r}, not 'promote'")

    candidate = qualification.get("candidate")
    require(isinstance(candidate, dict), "qualification has no candidate")
    require(candidate.get("source_commit") == source_commit,
            f"qualification candidate is {candidate.get('source_commit')}, not {source_commit}")
    require(isinstance(candidate.get("archive_sha256"), str) and
            DIGEST.fullmatch(candidate["archive_sha256"]),
            "qualification candidate archive digest must be a sha256 digest")
    require(isinstance(candidate.get("manifest_sha256"), str) and
            DIGEST.fullmatch(candidate["manifest_sha256"]),
            "qualification candidate manifest digest must be a sha256 digest")

    nightly = candidate.get("nightly_receipt")
    require(isinstance(nightly, dict), "qualification has no packaged Nightly receipt")
    require(nightly.get("commit") == source_commit,
            f"qualification is stale: Nightly receipt names {nightly.get('commit')}, not {source_commit}")
    require(isinstance(nightly.get("receipt"), str) and nightly["receipt"].strip(),
            "qualification has no qualified Nightly receipt id")

    rollback = qualification.get("rollback")
    require(isinstance(rollback, dict), "qualification has no rollback identity")
    require(rollback.get("strategy") == "restore-retained-last-good",
            f"qualification rollback strategy is {rollback.get('strategy')!r}")
    last_good = rollback.get("last_good")
    require(isinstance(last_good, dict), "qualification has no retained last-good identity")
    previous_commit = last_good.get("source_commit")
    require(isinstance(previous_commit, str) and SHA.fullmatch(previous_commit),
            "retained last-good commit must be a full 40-hex SHA")
    require(previous_commit != source_commit,
            "retained last-good commit must differ from the candidate")
    require(isinstance(qualification.get("last_good"), dict) and
            qualification["last_good"].get("source_commit") == previous_commit,
            "qualification top-level last-good disagrees with its rollback identity")
    archive = rollback.get("archive")
    require(isinstance(archive, dict) and isinstance(archive.get("sha256"), str) and
            DIGEST.fullmatch(archive["sha256"]),
            "qualification retained last-good archive digest must be a sha256 digest")

    return {
        "source_commit": source_commit,
        "archive_sha256": candidate["archive_sha256"],
        "manifest_sha256": candidate["manifest_sha256"],
        "nightly_receipt": nightly["receipt"],
        "previous_commit": previous_commit,
    }


def _deployment(value, label):
    require(isinstance(value, dict), f"{label} deployment is not an object")
    version_id = value.get("version_id")
    require(isinstance(version_id, str) and version_id.strip() == version_id and version_id,
            f"{label} deployment has no version id")
    commit = value.get("source_commit")
    require(isinstance(commit, str) and SHA.fullmatch(commit),
            f"{label} deployment version is not annotated with a 40-hex source commit")
    return {"version_id": version_id, "source_commit": commit}


def _identity(value, label):
    require(isinstance(value, dict), f"{label} public identity is not an object")
    require(value.get("profile") == PROFILE,
            f"{label} public profile is {value.get('profile')!r}, not {PROFILE}")
    commit = value.get("source_commit")
    require(isinstance(commit, str) and SHA.fullmatch(commit),
            f"{label} public identity has no 40-hex source commit")
    version = value.get("version")
    require(isinstance(version, str) and version.strip() == version and version,
            f"{label} public identity has no version")
    return {"source_commit": commit, "version": version}


def restore(provider, pinned):
    """Re-activate a pinned version and prove the public identity came back."""
    pinned = _deployment(pinned, "pinned")
    provider.activate(pinned["version_id"])
    deployment = _deployment(provider.active_deployment(), "restored")
    require(deployment["version_id"] == pinned["version_id"],
            f"restored deployment is {deployment['version_id']}, not {pinned['version_id']}")
    require(deployment["source_commit"] == pinned["source_commit"],
            "restored deployment source disagrees with the pinned version")
    identity = _identity(provider.public_identity(), "restored")
    require(identity["source_commit"] == pinned["source_commit"],
            f"public demo after rollback serves {identity['source_commit']}, "
            f"not {pinned['source_commit']}")
    return {
        "version_id": deployment["version_id"],
        "source_commit": deployment["source_commit"],
        "version": identity["version"],
        "verified": True,
    }


def promote(qualification, version_id, provider, source_commit, recorded_at=None):
    """Pin the active version, activate the candidate, and prove both swaps.

    The active deployment must already serve the qualification's retained
    last-good commit. That is the staleness gate: if another promotion happened
    after the qualification was written, the pin no longer describes the tree
    the rollback was verified against, so nothing is activated.
    """
    decision = validate_qualification(qualification, source_commit)
    require(isinstance(version_id, str) and version_id.strip() == version_id and version_id,
            "candidate Workers version id is required")

    pinned = _deployment(provider.active_deployment(), "active")
    require(version_id != pinned["version_id"],
            "candidate Workers version is already active; nothing to promote")
    require(pinned["source_commit"] == decision["previous_commit"],
            f"active deployment serves {pinned['source_commit']}, not the qualified "
            f"last-good {decision['previous_commit']}; refusing a stale qualification")
    before = _identity(provider.public_identity(), "active")
    require(before["source_commit"] == pinned["source_commit"],
            f"public demo serves {before['source_commit']}, not the active "
            f"deployment {pinned['source_commit']}; refusing to pin")

    attempted = False
    try:
        attempted = True
        provider.activate(version_id)
        deployed = _deployment(provider.active_deployment(), "activated")
        require(deployed["version_id"] == version_id,
                f"activation left {deployed['version_id']} serving, not {version_id}")
        require(deployed["source_commit"] == source_commit,
                f"activated version is annotated {deployed['source_commit']}, not {source_commit}")
        after = _identity(provider.public_identity(), "activated")
        require(after["source_commit"] == source_commit,
                f"public demo serves {after['source_commit']}, not {source_commit}")
    except Exception as error:
        if not attempted:
            raise
        try:
            rolled_back = restore(provider, pinned)
        except Exception as rollback_error:
            raise PromotionError(
                f"{error}; rollback to {pinned['version_id']} also failed: {rollback_error}"
            ) from error
        raise PromotionError(
            f"{error}; rolled back to {pinned['version_id']} "
            f"({rolled_back['source_commit']})"
        ) from error

    return {
        "schema": SCHEMA,
        "recorded_at": recorded_at or utc_now(),
        "action": "promote",
        "profile": PROFILE,
        "source_commit": source_commit,
        "candidate": {
            "version_id": version_id,
            "archive_sha256": decision["archive_sha256"],
            "manifest_sha256": decision["manifest_sha256"],
            "nightly_receipt": decision["nightly_receipt"],
        },
        "previous": {
            "version_id": pinned["version_id"],
            "source_commit": pinned["source_commit"],
            "version": before["version"],
        },
        "deployment": {
            "version_id": deployed["version_id"],
            "source_commit": deployed["source_commit"],
        },
        "public": {
            "source_commit": after["source_commit"],
            "version": after["version"],
        },
        "rollback": {
            "strategy": "pinned-workers-version",
            "version_id": pinned["version_id"],
            "identity_verified": True,
        },
    }


def _http(method, url, body, headers):
    data = None if body is None else json.dumps(body).encode("utf-8")
    request = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return {"status": response.status, "body": response.read().decode("utf-8")}
    except urllib.error.HTTPError as error:
        return {"status": error.code, "body": error.read().decode("utf-8", "replace")}
    except OSError as error:
        raise PromotionError(f"{method} {url} failed: {error}") from error


class CloudflareWorkersProvider:
    """Workers versions/deployments binding with an injected HTTP transport.

    No request is made at import time or while validating a qualification; the
    constructor only records the host inputs. A transport receives
    ``(method, url, body, headers)`` and returns ``{"status", "body"}``.
    """

    def __init__(self, account_id, script_name, origin, token, transport=None):
        require(isinstance(account_id, str) and ACCOUNT.fullmatch(account_id),
                "Cloudflare account id must be 32 lowercase hex characters")
        require(isinstance(script_name, str) and script_name.strip() == script_name and script_name,
                "Workers script name is required")
        require(isinstance(origin, str) and origin.startswith("https://"),
                "public demo origin must be an https URL")
        require(isinstance(token, str) and token.strip(), "Cloudflare API token is required")
        self.script_url = f"{API}/accounts/{account_id}/workers/scripts/{script_name}"
        self.origin = origin.rstrip("/")
        self.token = token
        self.transport = transport or _http

    def _api(self, method, path, body=None):
        response = self.transport(
            method, self.script_url + path, body,
            {"Authorization": f"Bearer {self.token}", "Content-Type": "application/json"})
        status = response.get("status")
        require(status in (200, 201),
                f"Workers API {method} {path} returned HTTP {status}")
        text = response.get("body") or ""
        try:
            payload = json.loads(text) if text else {}
        except json.JSONDecodeError as error:
            raise PromotionError(f"Workers API {method} {path} returned invalid JSON: {error}") from error
        require(payload.get("success") is True,
                f"Workers API {method} {path} failed: {payload.get('errors')}")
        return payload.get("result")

    def _public_json(self, path):
        response = self.transport(
            "GET", self.origin + path, None,
            {"User-Agent": "carbonpanel-public-demo-promotion"})
        require(response.get("status") == 200,
                f"public {path} returned HTTP {response.get('status')}")
        try:
            return json.loads(response.get("body") or "")
        except json.JSONDecodeError as error:
            raise PromotionError(f"public {path} returned invalid JSON: {error}") from error

    def _version_commit(self, version_id):
        version = self._api("GET", f"/versions/{version_id}")
        require(isinstance(version, dict), f"Workers version {version_id} is not an object")
        annotations = version.get("annotations")
        require(isinstance(annotations, dict),
                f"Workers version {version_id} has no annotations")
        commit = annotations.get(SOURCE_ANNOTATION)
        require(isinstance(commit, str) and SHA.fullmatch(commit),
                f"Workers version {version_id} has no {SOURCE_ANNOTATION} annotation")
        return commit

    def active_deployment(self):
        # Cloudflare lists deployments newest first, so per_page=1 is the active one.
        result = self._api("GET", "/deployments?per_page=1")
        deployments = result.get("deployments") if isinstance(result, dict) else result
        require(isinstance(deployments, list) and deployments,
                "Workers script has no active deployment to pin")
        require(isinstance(deployments[0], dict), "active deployment is not an object")
        versions = deployments[0].get("versions") or []
        require(len(versions) == 1,
                "active deployment does not serve exactly one version")
        entry = versions[0]
        version_id = entry.get("version_id")
        require(isinstance(version_id, str) and version_id.strip(),
                "active deployment has no version id")
        require(entry.get("percentage") in (None, 100),
                f"active deployment gives version {version_id} only {entry.get('percentage')}% of traffic")
        return {"version_id": version_id, "source_commit": self._version_commit(version_id)}

    def activate(self, version_id):
        self._api("POST", "/deployments",
                  {"versions": [{"version_id": version_id, "percentage": 100}]})

    def public_identity(self):
        demo = self._public_json("/demo.json")
        version = self._public_json("/version.json")
        require(isinstance(demo, dict) and isinstance(version, dict),
                "public identity documents must be JSON objects")
        require(demo.get("profile") == PROFILE,
                f"public demo.json profile is {demo.get('profile')!r}, not {PROFILE}")
        commit = demo.get("sourceRevision")
        require(isinstance(commit, str) and SHA.fullmatch(commit),
                "public demo.json sourceRevision must be a full 40-hex SHA")
        stamp_version = demo.get("version")
        require(isinstance(stamp_version, str) and stamp_version.strip() == stamp_version and stamp_version,
                "public demo.json version must be a non-empty string")
        require(version.get("version") == stamp_version,
                "public demo.json and version.json disagree")
        return {"profile": PROFILE, "source_commit": commit, "version": stamp_version}


def promote_command(args):
    token = os.environ.get(args.token_env, "")
    require(token, f"{args.token_env} is not set; the live Cloudflare binding needs a host token")
    provider = CloudflareWorkersProvider(
        args.account_id, args.script_name, args.origin, token)
    result = promote(read_json(args.qualification), args.version_id, provider,
                     args.source_commit, args.recorded_at)
    if args.output:
        write_json(args.output, result)
    print(json.dumps(result, indent=2, sort_keys=True))
    return result


def build_parser():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)

    promote_parser = commands.add_parser(
        "promote", help="Pin, activate and positively verify one qualified Workers version")
    promote_parser.add_argument("--qualification", required=True,
                                help="verify-promotion output for the candidate")
    promote_parser.add_argument("--source-commit", required=True,
                                help="Exact 40-hex candidate commit")
    promote_parser.add_argument("--version-id", required=True,
                                help="Uploaded Workers version id annotated with the candidate commit")
    promote_parser.add_argument("--account-id", required=True)
    promote_parser.add_argument("--script-name", required=True)
    promote_parser.add_argument("--origin", required=True,
                                help="Public https origin serving demo.json and version.json")
    promote_parser.add_argument("--token-env", default="CLOUDFLARE_API_TOKEN")
    promote_parser.add_argument("--recorded-at")
    promote_parser.add_argument("--output")
    promote_parser.set_defaults(function=promote_command)
    return parser


def main(argv=None):
    args = build_parser().parse_args(argv)
    try:
        args.function(args)
    except PromotionError as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
