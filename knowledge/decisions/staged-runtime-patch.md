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
  item in the server's batch, mapped to `servers/update`. Absent proto fields mean
  not supplied; explicit empty `loader_version` clears a pin. A changed
  `mod_loader` without `loader_version` clears the old family's pin; an unchanged
  loader preserves it ([loader pin rule](loader-pin-family-change.md)). Name-only
  patches never recreate; version, loader, pin, image and memory are engine fields.
- Memory is an engine field with capacity admission; see [Scheduled memory changes](staged-memory-scheduling.md).
- The first window is next restart only. Timed, idle, cron and legacy cron
  batches are refused, never retargeted; a staged or applied engine row refuses
  an AT_TIME/IDLE retarget or cron join with the same reviewed batch id and
  revision fence config uses.
- `base_payload` captures touched live values and `previous_payload` pre-apply
  values; a memory patch stores exact nullable `ServerConfig` mirrors (or an
  absent row) in `config_mirror_payload` for compensation. Publication compares
  the base; rollback restores still-staged fields and apply writes only the diff (a `mod_loader` change recomputes `TPSCommand`).
- Runtime rows share discard, empty-batch close, next-restart finish and uncertain-publication recovery with config and content. An applied engine row in the still-open batch is the crash-window marker: Start, Restart, boot and scheduled lifecycle paths recreate before starting the old container, and one successful replacement consumes it (`consumed`); unrelated staged items stay open. A name-only applied row recreates nothing and stays discardable. Discard refuses an unconsumed marker until replacement. Known limits: uncertain-publication recovery can close the batch with the row left `applied`, and an interrupted whole-batch discard with an applied row stays locked for review.
- Reading, rescheduling or discarding runtime items requires `servers/update` in
  addition to the batch endpoint's `server_config` grant.

# Consequences

Immediate `UpdateServer` recreates only changed restart-bound values when the
stored and observed container are stopped; active engine fields and memory schedule.

# Read next
- [Staged server updates](../invariants/staged-updates.md)
- [Server configuration batch-read fencing](server-configuration-batch-read-fencing.md)
