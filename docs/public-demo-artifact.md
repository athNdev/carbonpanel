# Public demo artifact packaging

This lane packages the browser-only Carbon Panel demo as a read-only,
host-neutral static artifact from an exact trusted-main commit. It is deliberately
separate from Stable, docs, Nightly and Pages publication. It does not deploy,
write a registry alias, create a GitHub release, use a deployment credential, or
assume a DNS name or public path.

The decision and its consequences are in
[ADR 0059](adr/0059-public-demo-nightly-artifact.md). The build-variant handoff
with OSS-517 is the profile name `public-demo` and the opt-in
`CARBONPANEL_PUBLIC_DEMO=1`.

## Build contract

| Input | Contract |
| --- | --- |
| Build profile | Exactly `public-demo`. |
| Opt-in | Exactly `CARBONPANEL_PUBLIC_DEMO=1`; absence means the ordinary Panel build and excludes demo seeds. |
| Base path | Empty (`paths.base` remains `""`). The artifact is served at the root of a selected static HTTPS origin. |
| Routing | SvelteKit `index.html` SPA fallback. The host, not the build, owns the navigation rewrite. |
| Source | Full 40-hex commit from `refs/heads/main` with a completed successful push CI run for that exact SHA. |
| Host | No hostname, origin, DNS record or deployment credential is committed. |

The workflow sets `CARBONPANEL_PUBLIC_DEMO=1` only for its own build step. OSS-517
must select the demo runtime, seed and transport from that compile-time opt-in;
the ordinary build path must remain the default. A demo profile stamp
(`public-demo-profile.json` with `{"profile":"public-demo"}`) is optional while
OSS-517 is landing and can be made mandatory with
`--require-profile-stamp` once the variant emits it.

## Exact source and Nightly receipt

Packaging verifies the exact-commit main CI with
`python3 scripts/release.py verify-main-ci` and checks out the pinned revision;
a moving branch tip is never trusted. It then reads the public
`https://carbonpanel.dev/version-index.json` Nightly channel read-only and records
both the publish-time truth and whether that Nightly commit is the artifact
source:

- The artifact may be built from a newer main commit than the currently public
  Nightly. That is a **candidate**, not a promotable artifact.
- The manifest records the live Nightly commit, digest, promotion state and
  receipt, plus `matches_source`.
- Promotion requires a fresh recheck of the live Nightly. The candidate source
  must still be the live Nightly commit with the expected digest identity.
  A newer Nightly makes the candidate stale; a Nightly behind main is held until
  the verified Nightly publication catches up.

At the 2026-12-04 baseline the public Nightly (`173c8964…`, digest
`sha256:e017d91f…`) was behind main and its Pages rollback artifact had expired.
That is an existing Pages/Nightly-recovery problem, not something this lane
repairs. Packaging from main therefore produces a valid candidate with
`matches_source: false` and `promotion_eligible: false` until the public Nightly
receipt advances. The existing `/docs/candidate/<sha>/` staging route and every
`pages-deploy` writer remain owned by the CD/docs lanes and are not changed here.

## Immutable manifest and archive

The artifact root contains:

- the compiled SPA, including `index.html` and `version.json`;
- `public-demo-manifest.json` — source, profile, opt-in, Nightly receipt,
  distribution/staging identity, and the complete file list;
- `public-demo-profile.json` — optional OSS-517 profile stamp.

`artifact.asset_sha256` hashes a canonical, path-sorted JSON listing of every
file **except** the manifest itself, so the manifest can carry the digest without
changing it. The deterministic ZIP is an exact copy of the artifact root. Its
sidecar receipt (`public-demo-archive.json`) pins the archive SHA-256, size,
manifest SHA-256, artifact tree SHA-256 and source commit.

A mismatch in any file path, size or hash invalidates the artifact. Paths must be
POSIX-relative with no `..`, absolute paths or symlinks. The manifest also
requires:

- `build_profile == "public-demo"` and `CARBONPANEL_PUBLIC_DEMO=1`;
- source ref `refs/heads/main` and exact successful push CI;
- a full Nightly commit and `sha256:` digest;
- an empty base path, `spa-fallback` routing and `host_neutral: true`;
- a non-empty `index.html` and a non-empty `version.json`;
- the distribution/staging artifact name `public-demo-<full-sha>`.

## Latest eligible recheck and last-good rollback

Before any future promotion, run the recheck against the live Nightly. It writes a
decision but performs no deployment:

```sh
python3 scripts/public_demo_artifact.py recheck \
  --manifest public-demo-manifest.json \
  --artifact . \
  --nightly-url https://carbonpanel.dev/version-index.json \
  --last-good-manifest previous/public-demo-manifest.json \
  --require-eligible \
  --output recheck.json
```

The promotion decision is a **hold** unless the live Nightly still names the
candidate source. The last-good demo artifact is retained as its manifest,
archive and archive receipt, keyed by source commit and archive SHA-256. The
candidate must descend from that retained last-good commit. On a failed preview,
header check, route check or later verification, restore the retained last-good
archive, re-run `validate`/`validate-archive` and re-run the live recheck. Never
rebuild a historical SHA and present it as proof of the bytes that were
previously served.

The workflow keeps 90 days of staging artifacts. That is a retention aid, not a
promotion: a host deployment must still prove its own last-good artifact and
recheck the public receipt immediately before switching. If the retained archive
has expired, a deterministic rebuild from the exact SHA with fresh CI evidence
may produce a candidate, but it is not a rollback source.

## Workflow and commands

`.github/workflows/public-demo-artifact.yml` runs after a successful push CI on
`main`, or on an explicit dispatch with a full SHA. It has read-only
`contents`/`actions` permissions, does not join `pages-deploy`, and only uploads
a workflow artifact.

```sh
CARBONPANEL_PUBLIC_DEMO=1 APP_VERSION=public-demo-local bash scripts/web-build.sh
python3 scripts/public_demo_artifact.py nightly-receipt \
  --url https://carbonpanel.dev/version-index.json --output nightly.json
python3 scripts/public_demo_artifact.py package \
  --site web/carbon-panel/build --output .public-demo/artifact \
  --source-commit <full-sha> --ci-verified true --nightly-receipt nightly.json
python3 scripts/public_demo_artifact.py validate \
  --artifact .public-demo/artifact --expect-source-commit <full-sha>
python3 scripts/public_demo_artifact.py archive \
  --artifact .public-demo/artifact --output .public-demo/public-demo.zip \
  --receipt .public-demo/public-demo-archive.json
python3 scripts/public_demo_artifact.py validate-archive \
  --archive .public-demo/public-demo.zip --receipt .public-demo/public-demo-archive.json
```

The focused tests are:

```sh
python3 -m unittest scripts.test_public_demo_artifact -v
```
