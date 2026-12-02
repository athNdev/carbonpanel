---
type: Invariant
title: Staged server updates
description: Staging a config, mod, datapack, file, modpack, or module edit records the open batch and does not restart the server or write the live tree.
status: stable
owners: [oss-runtime]
code_refs: [internal/db/staged_config.go, internal/db/staged_content.go, internal/rpc/services/stage_content.go, internal/staging, internal/staging/publish.go, internal/staging/recovery.go, internal/staging/discard.go, internal/operation, internal/docker/cleanup.go, internal/rpc/services/update_batch.go, internal/scheduler/scheduler.go, internal/scheduler/staged_config.go, web/carbon-panel/src/lib/components/server-configuration.svelte, web/carbon-panel/src/lib/components/server-tasks.svelte]
sources:
  - title: Staged update research
    resource: ../../docs/research/staged-update-application.md
verified: { by: agent:opencode, at: 2026-12-02 }
review_after: 2027-01-28
---

# Parts

- [Staged server updates — Rule](staged-updates-rule.md) — A server has one open update batch. Staging adds to that batch. It must not
- [Staged server updates — Publication](staged-updates-publication.md) — A due staged batch publishes through the journal; recovery and retry semantics preserve live data.

# Discard outcome

Discard holds the shared data-write and per-server operation leases. It replaces its batch rows (content and config discarded, batch closed)
before deleting any staged byte, so a crash leaves only unreferenced bytes, never a staged delete row that a later apply would publish.
Kind `discard-update-batch` records the target; startup reconciliation finishes it, sealed/published or applied-row batches are refused, and journal contention is reported as aborted.

# Publisher outcome

A due batch publisher returns a typed definite or uncertain outcome. A rejected publish or a proven
pre-acceptance failure compensates files, config, module rows and the undo snapshot exactly as
before, keeps rows staged and leaves the batch open. Once any module container in the batch has been
recreated, a later definite failure is treated as uncertain: the batch-wide undo would restore an
earlier row under a runtime that already runs it, so the batch is retained. An uncertain outcome
(for example a Docker timeout after the replacement may already have been accepted) keeps the open
batch, undo snapshot and active journal lock, records the uncertainty marker, and runs no
compensation or second publish. Recovery observes the canonical container identity before either
path: the durably recorded replacement completes the batch without another container mutation, the
original journal baseline compensates the retained snapshot and leaves the batch retryable, and an
unobservable, changed or absent identity (including a replacement that was never recorded) keeps the
lock for review. A module row whose staged change needs no container recreate is safe to restore
with the other compensated state; only a staged module recreate can have replaced a runtime whose
identity is not recorded on the server row, so that case still retains the batch for review. A retry
restores a field still at the staged value, skips one already at its recorded base, and refuses any
other value. Startup recovery runs once, then a bounded scheduler retry (three attempts, thirty seconds
apart, before the sweep) re-observes a batch retained because the daemon was unreachable. The retry
never publishes: a still-unknown identity leaves the batch, snapshot and review lock exactly as they
were. Startup container reconciliation leaves the recorded identity of a server with an active
staged publication unadopted so recovery makes that comparison first.

A due sweep that meets a batch retained by its own active server-operation lock
treats it as an intentional hold: no apply error, no republish and no second
compensation. Recovery still owns the decision. A next-restart commit from start,
restart or the scheduler takes that same claim too.

A typed publish error whose outcome is not the definite one is reported as
uncertain, so an unrecognised outcome never compensates under a possible
replacement; a plain untyped publisher error keeps the legacy definite
behavior.
