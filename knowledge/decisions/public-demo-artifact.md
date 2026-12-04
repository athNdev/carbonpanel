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
  - docs/public-demo-artifact.md
sources:
  - title: Public demo artifact contract
    resource: ../../docs/public-demo-artifact.md
  - title: ADR 0059
    resource: ../../docs/adr/0059-public-demo-nightly-artifact.md
---

# Decision

- The demo build profile is exactly `public-demo`, selected only by
  `CARBONPANEL_PUBLIC_DEMO=1`. The ordinary build remains the default and excludes
  demo seeds; do not infer the profile from a hostname, query or storage value.
- Packaging checks out a full 40-hex trusted-main commit, verifies exact-commit
  push CI and builds with an empty base and SPA fallback. It records the public
  Nightly commit, digest, state, receipt and `matches_source`.
- The manifest `asset_sha256` covers every compiled file except the manifest,
  with path, size and per-file hash. A deterministic ZIP sidecar pins archive,
  manifest and artifact hashes. Validation recomputes them and refuses tampering,
  traversal, symlinks, absolute paths, a non-empty base, a wrong profile/opt-in or
  missing `index.html`/`version.json`.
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

- [Channel promotion gates](channel-promotion.md)
- [Split Nightly recovery](nightly-recovery.md)
- [Release](../workflows/release.md)
