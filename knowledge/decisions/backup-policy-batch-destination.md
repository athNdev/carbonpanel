---
type: Decision
title: Backup policy batch destination
description: The merged typed runtime batch cannot carry a Backup policy edit, so retention and archive policy stay on the immediate task editor until a task-config destination exists.
status: stable
owners: [oss-runtime]
code_refs:
  - internal/db/models.go
  - internal/db/staged_runtime.go
  - internal/db/staged_config.go
  - internal/db/staged_content.go
  - internal/staging/apply.go
  - internal/scheduler/backup.go
  - internal/rpc/services/update_batch.go
  - internal/rpc/services/task.go
sources:
  - title: OSS-507 policy and schedule adapters
    resource: ../../docs/plans/oss507-policy-schedule-adapters.md
  - title: Policy and schedule adapter boundaries
    resource: policy-schedule-adapter-boundaries.md
---
# Choice

Backup retention, archive paths, compression, excludes and `stop_for_backup`
remain in `ScheduledTask.Config` (`BackupTaskConfig`) and are edited immediately
through the existing task editor. They do not join the one open update batch.

# Blocker

PR #839 added a typed *Server runtime* patch row, not a generic item registry.
`ValidateRuntimePatch` accepts only `name`, `mc_version`, `mod_loader`,
`loader_version` and `docker_image`; the base comes from `RuntimePatchFromServer`
and apply writes the `Server` row plus its `ServerConfig` mirrors. A Backup
policy is neither a `Server` column nor a `ServerConfig` key. The
`StagedConfigChange` path is also `ServerConfig`-only, and
`StagedContentChange` admits only content kinds. The batch read, discard, apply
and undo paths enumerate config, content and runtime rows.

A policy item would also need `tasks/update` authorization, `task:<id>` fencing
against the due claim and retention prune, and a task-config apply/revert
snapshot. None exists. Adding them is a schema/journal change; forcing
`retention_days` through the runtime or `ServerConfig` whitelist would be a
half-apply. The seam is guarded by
`internal/db/backup_policy_boundary_test.go`.

# Consequences

A future Backup adapter starts by adding a typed task-config destination with a
base snapshot, item revision, domain grant and inverse. Until then the Backups
tab keeps manual actions immediate and the task editor owns the policy.
