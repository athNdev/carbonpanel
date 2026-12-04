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

- `ServerService.StageServerRuntimeUpdate` records a `ServerRuntimePatch` in the
  server's existing `ServerUpdateBatch`. It is a separate typed item
  (`staged_runtime_changes`), not a `ServerConfig` payload key, and is mapped to
  `servers/update` so a config-only grant cannot stage or expose runtime intent.
- Patch fields are proto3 optional. Absent means not supplied; explicit empty
  `loader_version` clears a pin. Name-only patches update the display name and
  never request a container recreate. Minecraft version, mod loader, loader pin
  and Docker image are engine fields and use the normal replacement path.
- The first window is next restart only. Timed, idle, cron and legacy batches are
  refused instead of retargeted. Batch id/revision are the reviewed fence config
  uses; repeated values merge into one runtime item.
- Each item stores its touched live values in `base_payload` and its pre-apply
  values in `previous_payload`. Publication compares the base before any live
  file, config or module write; rollback restores only fields still at the staged
  value and refuses an unrelated concurrent edit.
- Runtime rows share discard, empty-batch close, item deletion, next-restart
  finish and uncertain-publication recovery with config and content. A name-only
  batch closes after the lifecycle operation without forcing a recreate;
  `NextRestartUndo.RuntimeRecreate()` separates engine changes from display
  metadata.

# Consequences

A runtime change schedules without touching the container; timed/idle publication
is refused. The OSS-511 Overview adapter calls this RPC with optional-field
presence and the reviewed batch identity; other windows are refused and the draft
kept. OSS-509 still owns no-op recreation; integration keeps unchanged-value no-op
and changed stop-only admission together.

# Read next

- [Staged server updates](../invariants/staged-updates.md)
- [Server configuration batch-read fencing](server-configuration-batch-read-fencing.md)
