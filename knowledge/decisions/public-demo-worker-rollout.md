---
type: Decision
title: Protected public demo Worker rollout
description: Promote a specific successful Nightly demo package through a protected Worker rollout.
status: stable
owners: [oss-runtime]
code_refs: [.github/workflows/public-demo-worker-rollout.yml, scripts/public_demo_worker_rollout.py, scripts/test_public_demo_worker_rollout.py]
sources:
  - title: Public demo artifact and rollout
    resource: ../../docs/public-demo-artifact.md
  - title: Public demo Nightly artifact ADR
    resource: ../../docs/adr/0059-public-demo-nightly-artifact.md
---

# Decision

The rollout workflow is opt-in. Its read-only job binds the exact successful
main package attempt and browser gate to immutable artifacts. A separate
job uses explicit protected-environment approval and a scoped Workers token.
A rollout rerun cannot reuse an earlier approval. The job rechecks candidate,
rollback bytes and live Nightly before uploading, then checks Nightly again
before activating. Worker-only serialization and the adapter's deployment
ownership check keep unrelated releases outside the transaction.

The owner designates an acknowledged checkpoint after observing the new
public version. Legacy bootstrap requires separate qualification. A stale
candidate or checkpoint must not move traffic.
