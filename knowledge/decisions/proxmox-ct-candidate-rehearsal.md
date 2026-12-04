---
type: Decision
title: Candidate controller CTs are build-only and ledger-pinned
description: A pre-release controller CT rehearsal uses a separate candidate ledger and local image loading rather than moving the Stable pin.
status: stable
owners: [oss-runtime]
code_refs:
  - packaging/proxmox-controller-ct/candidates/2.2.0.json
  - scripts/proxmox_controller_ct.py
  - packaging/proxmox-controller-ct/firstboot/carbon-panel-ct-firstboot.sh
  - .github/workflows/proxmox-controller-ct-candidate.yml
sources:
  - title: Proxmox controller CT
    resource: ../architecture/proxmox-controller-ct.md
  - title: ADR 0033 release tag and publication policy
    resource: ../../docs/adr/0033-release-tag-and-publication-policy.md
---

# Decision

- Candidate CTs are opt-in, build-only rehearsals. A checked-in ledger pins the
  product commit, build-only stage run, staged Linux archive and OCI image; the
  Stable manifest and `docs/version-index.json` are untouched.
- The CT embeds a deterministic Docker archive derived from the verified staged
  OCI bytes. Build verification requires the controller binaries to be
  byte-identical to the staged Linux archive.
- First boot loads that archive into the guest-local Docker daemon and delegates
  to `install-carbon-panel.sh --local-image`; it never pulls a registry tag.
- Candidate versions use `controller-ct-vX.Y.Z-candidate.N`. The publication
  gate refuses them, and the rehearsal workflow has no write permission or
  publish job.
- Fixture and archive evidence is not a live Proxmox `pct` import, boot or
  upgrade. Those remain owner qualification steps.

# Alternatives

- Moving the Stable pin before publication would make the CT advertise bytes
  that are not public and can break `verify_manifest_against_repo`.
- Pulling an unpublished candidate tag from a registry would require a
  credential and a mutable external object; local image bytes keep the build
  reproducible and fail closed.

# Read next

- [Proxmox controller CT rule](../architecture/proxmox-controller-ct-rule.md)
- [Release staging artifact contract](release-staging-artifact-contract.md)
