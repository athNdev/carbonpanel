# SPDX-License-Identifier: MPL-2.0
"""Activate a gated public demo bundle through the protected rollout workflow."""

import argparse
import json
import os
from pathlib import Path
import shutil
import sys
import zipfile
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import Request, build_opener

from scripts import cloudflare_workers_promotion as promotion
from scripts import cloudflare_workers_upload_proof as upload
from scripts import cloudflare_workers_version_upload as versions
from scripts import public_demo_artifact as artifact
from scripts import public_demo_preflight as preflight

DEMO_ORIGIN = preflight.DEMO_ORIGIN
DEMO_WORKER = "carbonpanel-demo-static-host"
NIGHTLY_INDEX = "https://carbonpanel.dev/version-index.json"
API_HOST = urlsplit(promotion.API).netloc


def request(method, url, body, headers):
    """Carry authenticated requests only to the pinned Cloudflare HTTPS endpoint."""
    target = urlsplit(url)
    promotion.require(target.scheme == "https" and target.netloc in (
        API_HOST, urlsplit(DEMO_ORIGIN).netloc, urlsplit(NIGHTLY_INDEX).netloc),
        "rollout request is outside the configured HTTPS origins")
    if target.netloc != API_HOST:
        promotion.require(method == "GET" and body is None and
                          all(key.lower() != "authorization" for key in headers),
                          "public rollout observations cannot carry authorization")
    data = json.dumps(body).encode() if isinstance(body, dict) else body
    http = Request(url, method=method, headers=headers, data=data)
    try:
        with build_opener(preflight.NoRedirect()).open(http, timeout=30) as response:
            return {"status": response.status, "body": response.read().decode("utf-8")}
    except HTTPError as error:
        return {"status": error.code, "body": ""}
    except OSError as error:
        raise promotion.PromotionError("HTTPS rollout request failed") from error


def upload_transport(token):
    def authorized(method, url, body, headers):
        promotion.require(urlsplit(url).netloc == API_HOST, "upload must use the Workers API")
        return request(method, url, body, {"Authorization": "Bearer " + token, **headers})
    return authorized


def live_index():
    response = request("GET", NIGHTLY_INDEX, None, {"Cache-Control": "no-cache"})
    promotion.require(response["status"] == 200, "could not re-read the live Nightly index")
    return json.loads(response["body"])


def qualification_identity(qualification, source):
    decision = promotion.validate_qualification(qualification, source)
    rollback = qualification["rollback"]
    promotion.require(rollback.get("receipt_checked") is True,
                      "qualification does not verify a deployed rollback checkpoint")
    return (decision, qualification["candidate"], qualification["last_good"],
            {key: value for key, value in rollback["archive"].items() if key != "path"})


def matches_live_nightly(document, candidate):
    live = artifact.normalize_nightly(document)
    expected = candidate["nightly_receipt"]
    return (live["state"] == "final" and live["promoted"] is True and
            all(live[key] == expected[key] for key in ("commit", "digest", "receipt")))


def rollout(args, read_live, upload_provider, provider):
    """Requalify the approved bytes, upload a version, then activate only it."""
    source = args.source_commit
    approved_checkpoint = artifact.read_json(preflight.unique(args.evidence, "checkpoint.json"))
    current_checkpoint = artifact.read_json(args.checkpoint_selection)
    if preflight.checkpoint_identity(approved_checkpoint) != preflight.checkpoint_identity(current_checkpoint):
        return {"action": "hold", "source_commit": source,
                "reason": "the served rollback checkpoint changed after packaging; requalify the candidate"}
    upstream = artifact.read_json(preflight.unique(args.evidence, "promotion-verification.json"))
    identity = qualification_identity(upstream, source)
    args.scratch.mkdir(parents=True, exist_ok=True)
    live_index_path = args.scratch / "live-index.json"
    artifact.write_json(live_index_path, read_live())
    action, reason = preflight.preflight(argparse.Namespace(
        candidate=args.candidate, source_commit=source, live_index=live_index_path,
        retained=args.retained, retained_source=args.retained_source, hold_reason=None,
        checkpoint_selection=args.checkpoint_selection, output=args.scratch / "decision.json"))
    if action != "promote":
        return {"action": "hold", "source_commit": source, "reason": reason}

    qualified = artifact.read_json(args.scratch / "promotion-verification.json")
    promotion.require(qualification_identity(qualified, source) == identity,
                      "fresh candidate or retained checkpoint differs from approved preflight")
    previous_record = artifact.read_json(preflight.unique(args.retained, "promotion-record.json"))
    last_good_version = previous_record["deployment"]["version_id"]
    last_good_public_version = qualified["rollback"]["archive"]["demo_version"]
    current = promotion._deployment(provider.active_deployment(), "active", allow_legacy=True)
    promotion.require(current["version_id"] == last_good_version,
                      "active Workers version differs from the retained checkpoint")
    promotion._require_pinned_identity(current, identity[0])
    observed = promotion._identity(provider.public_identity(), "active")
    promotion.require(observed == {"source_commit": args.retained_source,
                                   "version": last_good_public_version},
                      "public demo differs from the retained checkpoint")

    archive = preflight.unique(args.candidate, f"public-demo-{source}.zip")
    receipt = preflight.unique(args.candidate, artifact.ARCHIVE_RECEIPT_NAME)
    manifest = preflight.unique(args.candidate, artifact.MANIFEST_NAME)
    # Prepare the next immutable checkpoint before modifying the host. Until an
    # acknowledged activation adds its record, these files are staging only.
    args.checkpoint.mkdir(parents=True, exist_ok=False)
    archived, sidecar, packaged = (args.checkpoint / file.name for file in (archive, receipt, manifest))
    for file, target in zip((archive, receipt, manifest), (archived, sidecar, packaged)):
        shutil.copyfile(file, target)
    version_id = upload.upload_qualified_version(qualified, source, archived, sidecar, packaged, upload_provider)
    artifact.write_json(args.scratch / "uploaded-version.json", {
        "source_commit": source, "version_id": version_id, "archive_sha256": identity[0]["archive_sha256"],
    })
    if not matches_live_nightly(read_live(), qualified["candidate"]):
        return {"action": "hold", "source_commit": source,
                "reason": "live Nightly changed after upload and before activation"}
    result = promotion.promote(
        qualified, version_id, provider, source, expected_previous_version=last_good_version,
        expected_previous_public_version=last_good_public_version,
        expected_demo_version=artifact.read_manifest(packaged)["demo_stamp"]["version"])
    artifact.write_json(args.checkpoint / "promotion-record.json", result)
    return {"action": "promote", "source_commit": source, "version_id": version_id}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source-commit", required=True)
    parser.add_argument("--retained-source", required=True)
    parser.add_argument("--host-commit", required=True)
    parser.add_argument("--checkpoint-selection", type=Path, required=True)
    for name in ("candidate", "evidence", "retained", "repository", "scratch", "checkpoint"):
        parser.add_argument("--" + name, type=Path, required=True)
    args = parser.parse_args(argv)
    args.scratch.mkdir(parents=True, exist_ok=True)
    token = os.environ.get("PUBLIC_DEMO_WORKERS_TOKEN", "")
    account = os.environ.get("PUBLIC_DEMO_WORKERS_ACCOUNT_ID", "")
    try:
        promotion.require(token.strip(), "protected public-demo Workers token is required")
        provider = promotion.CloudflareWorkersProvider(account, DEMO_WORKER, DEMO_ORIGIN, token, request)
        uploader = versions.VersionUploadProvider(account, DEMO_WORKER, upload_transport(token),
                                                  repository=args.repository, host_commit=args.host_commit)
        result = rollout(args, live_index, uploader, provider)
    except (artifact.ArtifactError, OSError, ValueError, TypeError, KeyError, AttributeError,
            zipfile.BadZipFile) as error:
        reason = str(error).replace(token, "[redacted]") if token else str(error)
        result = {"action": "error", "source_commit": args.source_commit, "reason": reason}
    artifact.write_json(args.scratch / "rollout.json", result)
    print(json.dumps(result, sort_keys=True))
    return int(result["action"] == "error")


if __name__ == "__main__":
    sys.exit(main())
