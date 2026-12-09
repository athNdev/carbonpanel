---
type: Decision
title: Read-only public demo artifact
description: Exact-main, host-neutral demo packaging with an immutable manifest, live Nightly recheck and retained last-good rollback.
status: stable
owners: [oss-runtime]
code_refs:
  - .github/workflows/public-demo-artifact.yml
  - scripts/public_demo_artifact.py
  - scripts/test_public_demo_artifact.py
  - scripts/web-demo-build.sh
  - scripts/demo-gate/write-manifest.mjs
  - docs/public-demo-artifact.md
sources:
  - title: Public demo artifact contract
    resource: ../../docs/public-demo-artifact.md
  - title: ADR 0059
    resource: ../../docs/adr/0059-public-demo-nightly-artifact.md
---

# Decision

- The publication build is selected only by `CARBONPANEL_BUILD_PROFILE=demo`
  through `scripts/web-demo-build.sh`, which writes `web/carbon-panel/demo-build`
  and refuses a tree without `demo.json`/`demo-manifest.json`. The ordinary build
  refuses the demo profile and embeds only `web/carbon-panel/build`.
- `demo-manifest.json` is the browser-gate identity: schema
  `carbon-panel-demo-gate/v1`, source commit, build profile and the gate digest
  over sorted `path NUL bytes NUL` records. Packaging verifies it before and
  after adding `public-demo-manifest.json`; a missing, stale or mismatched
  stamp fails closed.
- Packaging checks out a full 40-hex trusted-main commit, verifies exact-commit
  push CI and builds with an empty base/SPA fallback. It records concrete CI
  evidence (run id, matching SHA, `push`, main ref, `completed`, `success`) that
  read validation rejects when absent or not green, plus the Nightly receipt.
- The publication manifest `asset_sha256` covers every compiled file except the
  manifest, with path, size and per-file hash. A deterministic ZIP sidecar pins
  archive, manifest and artifact hashes. Validation recomputes them and refuses
  tampering, traversal, symlinks, absolute paths, a non-empty base, a wrong
  profile/build selection/gate identity or missing `index.html`, `version.json`,
  `demo.json` or `demo-manifest.json`.
- A build newer than the live Nightly is only a candidate. Promotion requires a
  fresh recheck that the candidate source is still the latest eligible public
  Nightly; a newer Nightly makes it stale and a Nightly behind main holds it.
- Retain the prior qualified manifest, archive and receipt. The candidate must
  descend from that last-good commit. On a failed preview or verification restore
  the retained bytes and revalidate; never rebuild a historical SHA to claim byte
  identity.
- The lane is read-only and independent of `pages-deploy`, Stable scheduling,
  `/docs/candidate/<sha>/` and every Pages writer. It uploads only a
  `public-demo-<full-sha>` workflow staging artifact. It performs no deploy,
  registry alias, release, DNS or credential creation.

# Read next

- [Public demo build profile](public-demo-build-profile.md)
- [Public demo browser gate](public-demo-browser-gate.md)
- [Channel promotion gates](channel-promotion.md)
- [Split Nightly recovery](nightly-recovery.md)
- [Release](../workflows/release.md)
