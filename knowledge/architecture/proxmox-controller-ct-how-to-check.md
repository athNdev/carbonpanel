---
type: Architecture
title: "Proxmox controller CT — How to check"
description: "Verification entry points for the controller CT artifact"
status: stable
owners: [oss-runtime]
code_refs: [scripts/test_proxmox_controller_ct.py, .github/workflows/proxmox-controller-ct.yml]
sources:
  - title: Parent concept
    resource: proxmox-controller-ct.md
---
# Check

- `python3 -m unittest scripts.test_proxmox_controller_ct -v` covers archive
  root shape, ownership/modes/links, guest evidence, failed-pull retry,
  sticky success, refusals, pin drift and the publication gate. It also checks
  that the README links to the same CT archive as the maintained Proxmox guide.
- `proxmox_controller_ct.py verify-manifest` cross-checks the controller
  version/digest against `docs/version-index.json` Stable (legacy path) or an
  explicit versioned approved pin under `packaging/proxmox-controller-ct/approved-pins/`
  when the legacy index has not yet advanced, and validates the Debian base
  profile against the manifest.
- The PR workflow builds the real signed rootfs and uploads the verified
  artifact; the publish job re-verifies its digest with `--require-real` and the
  publish gate requires live current canonical Stable version/commit/immutable
  platform digest proof matching the approved pin, plus the public Stable marker
  and product release record, before attaching assets.
- Attachment targets the existing public Stable product release by immutable
  release-id API URL from `gh release view --json` (never `/releases/tags`).
  `ct_release_draft_gate.py` proves the target is public/non-prerelease for the
  exact product tag+commit, plans uploads (fail closed on incompatible existing
  CT assets; resume only identical missing assets), and verifies all three CT
  asset bytes/digests and preserved non-CT product assets after upload.
- A successful fixture run is not a live `pct` import/boot proof. No such
  runner exists in this lane; record the limitation rather than claiming one.
