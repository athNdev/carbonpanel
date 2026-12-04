---
type: Decision
title: Typed runtime patches in the one staged batch
description: Server-owned runtime fields use a typed, next-restart-only staged item with the same batch, revision, base-value compare and recovery path as config.
status: stable
owners: [oss-runtime]
code_refs:
  - internal/db/staged_runtime.go
  - internal/db/models.go
  - internal/staging/apply.go
  - internal/staging/recovery.go
  - internal/staging/discard.go
  - internal/rpc/services/server.go
  - internal/rpc/services/update_batch.go
  - internal/rbac/mapping.go
  - proto/carbonpanel/v1/server.proto
sources:
  - title: Staged server updates
    resource: ../invariants/staged-updates.md
  - title: Server configuration batch-read fencing
    resource: server-configuration-batch-read-fencing.md
  - title: OSS-510 typed runtime admission
    resource: https://carbonpanel.atlassian.net/browse/OSS-510
---

# Choice
- `ServerService.StageServerRuntimeUpdate` records a typed `ServerRuntimePatch`
  item (`staged_runtime_changes`) in the server's existing batch, mapped to
  `servers/update`. Absent proto fields mean not supplied; an explicit empty
  `loader_version` clears a pin. Name-only patches update display metadata and
  never recreate; version, loader, pin and image are engine fields.
- The first window is next restart only. Timed, idle, cron and legacy cron
  batches are refused instead of retargeted, and a staged runtime row refuses a
  later AT_TIME/IDLE retarget or cron config join. The batch id and revision are
  the same reviewed fence config uses; repeated values merge into one item.
- `base_payload` captures touched live values and `previous_payload` captures
  pre-apply values. Publication compares the base before any live write and
  rollback restores only fields still at the staged value. Apply writes only the
  staged diff, so only a staged `mod_loader` change recomputes `TPSCommand`.
  Staging a field back to its base drops it; an empty item is deleted.
- Runtime rows share discard, empty-batch close, next-restart finish and
  uncertain-publication recovery with config and content. A name-only batch
  closes after the lifecycle operation without a recreate. An applied engine row
  in the still-open batch is the crash-window marker: Start, Restart, boot and
  scheduled lifecycle paths recreate before starting the old container, and the
  batch closes only after that recreate. A name-only applied row does not.
- Reading or discarding runtime items requires `servers/update` on the owning
  server in addition to the shared batch endpoint's `server_config` grant.
  Config-only batches keep the existing permission.

# Consequences

A runtime change can be scheduled on a running server without touching its
container. Immediate `UpdateServer` recreates only when both stored and
node-observed container state are stopped; that covers engine fields plus port,
max players, memory, additional ports and container option changes. Name and
description stay immediate. OSS-509 still owns general no-op recreation.
# Read next
- [Staged server updates](../invariants/staged-updates.md)
- [Server configuration batch-read fencing](server-configuration-batch-read-fencing.md)
