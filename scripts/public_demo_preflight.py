# SPDX-License-Identifier: MPL-2.0
"""Read-only public-demo workflow plumbing. A missing rollback checkpoint is a hold."""

import argparse
import json
from pathlib import Path
import re
import subprocess
import sys
import zipfile

from scripts import public_demo_artifact as artifact


def publication(pages):
    """Resolve the published SHA from the CD run's own verified-receipt artifact name."""
    matches = []
    for page in pages:
        for item in page["artifacts"]:
            name = re.fullmatch(r"channel-receipt-([0-9a-f]{40})", item["name"])
            if name and item["expired"] is False:
                matches.append((name[1], item["id"]))
    if not matches:
        return {"published": "false"}
    artifact.require(len({sha for sha, _ in matches}) == 1,
                     "CD run has receipt artifacts for different source commits")
    sha, identifier = max(matches)
    artifact.require(type(identifier) is int and identifier > 0, "invalid CD receipt artifact ID")
    return {"published": "true", "source_commit": sha, "artifact_id": identifier}


def unique(root, name):
    paths = [path for path in root.rglob(name) if path.is_file()]
    artifact.require(len(paths) == 1, f"expected exactly one {name} in {root.name}")
    return paths[0]


def checkpoint(identifier, repository, repository_id):
    if not identifier:
        return {"hold": "No deployed rollback checkpoint is designated."}
    artifact.require(re.fullmatch("[1-9][0-9]*", identifier), "invalid checkpoint artifact ID")
    response = subprocess.run(["gh", "api", "--include", f"repos/{repository}/actions/artifacts/{identifier}"],
                              capture_output=True, text=True, check=False)
    header, separator, body = response.stdout.partition("\n\n")
    status = re.match(r"^HTTP/\S+ (\d{3})\b", header)
    if status and status[1] == "404":
        return {"hold": "Designated deployed rollback checkpoint is unavailable."}
    artifact.require(response.returncode == 0 and status and status[1] == "200" and separator,
                     "could not resolve designated checkpoint through GitHub")
    item = json.loads(body)
    run = item["workflow_run"]
    name = re.fullmatch(r"public-demo-last-good-([0-9a-f]{40})", item["name"])
    artifact.require(str(item["id"]) == identifier and str(run["head_repository_id"]) == repository_id
                     and run["head_branch"] == "main" and name, "checkpoint is not a designated main deployment bundle")
    if item["expired"] is True:
        return {"hold": "Designated deployed rollback checkpoint has expired."}
    artifact.require(item["expired"] is False and type(run["id"]) is int and run["id"] > 0,
                     "invalid retained checkpoint run metadata")
    return {"id": identifier, "run_id": run["id"], "source": name[1]}


def preflight(args):
    root = args.candidate
    sha = args.source_commit
    artifact.require(artifact.SHA.fullmatch(sha), "invalid candidate source")
    archive = unique(root, f"public-demo-{sha}.zip")
    sidecar = unique(root, artifact.ARCHIVE_RECEIPT_NAME)
    manifest = unique(root, artifact.MANIFEST_NAME)
    nightly = unique(root, "nightly-receipt.json")
    candidate = artifact.validate_archive_files(archive, sidecar)
    artifact.require(candidate["source_commit"] == sha and candidate["manifest_sha256"] == artifact.sha256_file(manifest),
                     "candidate package and extracted manifest disagree")
    captured = artifact.normalize_nightly(artifact.read_json(nightly))
    artifact.require(captured == artifact.normalize_nightly(candidate["nightly_receipt"]),
                     "downloaded Nightly receipt differs from the packaged receipt")
    retained = args.retained
    previous_manifest = unique(retained, artifact.MANIFEST_NAME) if retained else None
    if retained:
        record = unique(retained, "promotion-record.json")
        proof = artifact.read_json(record)
        artifact.require(proof.get("schema") == "carbon-panel-public-demo-cf-promotion/v1",
                         "checkpoint must contain the acknowledged Workers promotion record")
        previous_sha = artifact.read_last_good(previous_manifest)["source_commit"]
        artifact.require(previous_sha == args.retained_source, "checkpoint artifact name disagrees with its source")
        previous_archive = unique(retained, f"public-demo-{previous_sha}.zip")
        previous_sidecar = unique(retained, artifact.ARCHIVE_RECEIPT_NAME)
        last_good, verified = artifact.verify_retained_rollback(previous_manifest, previous_archive, previous_sidecar)
        artifact.check_retained_receipt(proof, last_good, verified["sha256"])
    check = artifact.recheck(argparse.Namespace(
        manifest=manifest, artifact=manifest.parent, nightly_receipt=args.live_index, nightly_url=None,
        last_good_manifest=previous_manifest, checked_at=None, require_eligible=False,
        output=args.output.parent / "preflight-recheck.json"))
    if not retained:
        return "hold", args.hold_reason or "No retained deployment checkpoint has been designated."
    if previous_sha == sha:
        return "hold", "The retained deployment already serves this source commit."
    if not check["eligible"]:
        return "hold", check["reason"]
    # The old recheck supports candidate-only packaging. A promotion requires all
    # three live Nightly identity fields to match the qualified receipt.
    if any(captured[key] != check["live_nightly"][key] for key in ("commit", "digest", "receipt")):
        return "hold", "The qualified receipt differs from the current live Nightly identity."
    artifact.verify_promotion(argparse.Namespace(
        archive=archive, receipt=sidecar, source_commit=sha, nightly_receipt=nightly,
        last_good_manifest=previous_manifest, last_good_archive=previous_archive,
        last_good_archive_receipt=previous_sidecar, last_good_receipt=record,
        verified_at=None, output=args.output.parent / "promotion-verification.json"))
    return "promote", "Qualified Nightly and retained deployed rollback bytes verified."


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    select = commands.add_parser("select-publication")
    select.add_argument("--listing", type=Path, required=True)
    lookup = commands.add_parser("checkpoint")
    lookup.add_argument("--id", required=True)
    lookup.add_argument("--repository", required=True)
    lookup.add_argument("--repository-id", required=True)
    run = commands.add_parser("decide")
    run.add_argument("--candidate", type=Path, required=True)
    run.add_argument("--source-commit", required=True)
    run.add_argument("--live-index", type=Path, required=True)
    run.add_argument("--retained", type=Path)
    run.add_argument("--retained-source")
    run.add_argument("--hold-reason")
    run.add_argument("--output", type=Path, required=True)
    args = parser.parse_args(argv)
    if args.command in ("select-publication", "checkpoint"):
        fields = (publication(artifact.read_json(args.listing)) if args.command == "select-publication"
                  else checkpoint(args.id, args.repository, args.repository_id))
        for key, value in fields.items():
            print(f"{key}={value}")
        return 0
    try:
        action, reason = preflight(args)
    except (artifact.ArtifactError, OSError, ValueError, TypeError, KeyError, AttributeError, zipfile.BadZipFile) as error:
        action, reason = "error", str(error)
    artifact.write_json(args.output, {"schema": "carbon-panel-public-demo-preflight/v1",
                        "source_commit": args.source_commit, "action": action, "reason": reason})
    return int(action == "error")


if __name__ == "__main__":
    sys.exit(main())
