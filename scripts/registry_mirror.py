"""Mirror approved Panel manifests without building or writing a legacy tag."""

import argparse
import json
import re
import subprocess
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from release import RegistryError, observe_reference, valid_digest

DOCKER_SOURCE = "docker.io/atharvnaphade/carbonpanel"
DOCKER_TARGET = "docker.io/carbonmine/carbon-panel"
GHCR_SOURCE = "ghcr.io/athndev/carbonpanel"
GHCR_TARGET = "ghcr.io/carbon-mine/carbonpanel"
CHANNELS = ("stable", "nightly", "latest")
VERSION_INDEX = "https://carbonpanel.dev/version-index.json"
TAG_PATTERN = re.compile(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}")
VERSION_PATTERN = re.compile(r"\d+\.\d+\.\d+(?:-(?:alpha|beta|rc)\.\d+)?")


def fetch_json(url, headers=None):
    request = Request(url, headers={"User-Agent": "carbonpanel-registry-mirror", **(headers or {})})
    with urlopen(request, timeout=30) as response:
        if response.headers.get("Link"):
            raise RegistryError("Unexpected pagination in registry response")
        return json.load(response)


def source_tags(source):
    if source == DOCKER_SOURCE:
        repo = source.removeprefix("docker.io/")
        response = fetch_json(f"https://hub.docker.com/v2/repositories/{repo}/tags/?page_size=100")
        tags = [entry["name"] for entry in response["results"]]
        if response["next"] or len(tags) != response["count"]:
            raise RegistryError("Expected the complete Docker Hub inventory")
    elif source == GHCR_SOURCE:
        repo = source.removeprefix("ghcr.io/")
        params = urlencode({"service": "ghcr.io", "scope": f"repository:{repo}:pull"})
        token = fetch_json(f"https://ghcr.io/token?{params}")["token"]
        tags = fetch_json(f"https://ghcr.io/v2/{repo}/tags/list?n=100",
                          {"Authorization": f"Bearer {token}"})["tags"]
    else:
        raise RegistryError("Unexpected source registry")
    if not tags or len(set(tags)) != len(tags) or any(not TAG_PATTERN.fullmatch(tag) for tag in tags):
        raise RegistryError("Invalid source tag inventory")
    return tags


def lookup(reference):
    state, details = observe_reference(reference, strict=True)
    if state == "unknown":
        raise RegistryError(f"Could not verify {reference}")
    return details["digest"] if state == "present" else None


def plan_copies(source, target, tags, version_index, backfill, observe=lookup):
    expected = {
        name: version_index["channels"][name]["image"]["digest"]
        for name in ("stable", "nightly")
    }
    if not all(map(valid_digest, expected.values())):
        raise RegistryError("The live version index has an invalid channel digest")
    expected["latest"] = expected["stable"]
    selected = set(tags) if backfill else {
        tag for tag in tags if tag in CHANNELS or VERSION_PATTERN.fullmatch(tag)
    }
    if not set(CHANNELS).issubset(selected):
        raise RegistryError("The source inventory is missing a channel alias")

    result = []
    for tag in sorted(selected, key=lambda value: (value in CHANNELS, value)):
        digest = observe(f"{source}:{tag}")
        if not valid_digest(digest):
            raise RegistryError(f"Missing source tag {source}:{tag}")
        if tag in expected and digest != expected[tag]:
            raise RegistryError(f"{source}:{tag} disagrees with the live channel receipt")
        current = observe(f"{target}:{tag}")
        if current and current != digest and (tag not in CHANNELS or target == GHCR_TARGET):
            raise RegistryError(f"Refusing to replace existing tag {target}:{tag}")
        result.append((tag, digest, current != digest))
    return result


def mirror(source, target, pending, observe=lookup, run=subprocess.run):
    for tag, digest, copy in pending:
        if copy:
            if tag in CHANNELS and observe(f"{source}:{tag}") != digest:
                raise RegistryError(f"{source}:{tag} changed during the mirror")
            run(["docker", "buildx", "imagetools", "create", "--prefer-index=false",
                 "--tag", f"{target}:{tag}", f"{source}@{digest}"], check=True)
        if observe(f"{target}:{tag}") != digest:
            raise RegistryError(f"Digest verification failed for {target}:{tag}")
        print(f"Verified {target}:{tag} {digest}", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--registry", choices=("docker", "ghcr"), required=True)
    parser.add_argument("--backfill", action="store_true")
    args = parser.parse_args()
    if args.registry == "ghcr" and not args.backfill:
        parser.error("GHCR mirroring is a historical backfill")
    source, target = ((DOCKER_SOURCE, DOCKER_TARGET) if args.registry == "docker"
                      else (GHCR_SOURCE, GHCR_TARGET))
    plan = plan_copies(source, target, source_tags(source), fetch_json(VERSION_INDEX), args.backfill)
    mirror(source, target, plan)


if __name__ == "__main__":
    try:
        main()
    except (RegistryError, OSError, ValueError, KeyError, subprocess.CalledProcessError) as error:
        raise SystemExit(str(error)) from error
