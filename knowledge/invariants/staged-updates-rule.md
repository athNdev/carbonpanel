---
type: Invariant
title: "Staged server updates — Rule"
description: "A server has one open update batch. Staging adds to that batch. It must not"
status: stable
owners: [oss-runtime]
code_refs: [internal/db/staged_config.go, internal/db/staged_content.go, internal/rpc/services/stage_content.go, internal/rpc/services/mod.go, internal/rpc/services/datapack.go, internal/staging, internal/rpc/services/update_batch.go, internal/scheduler/scheduler.go, web/carbon-panel/src/lib/components/server-configuration.svelte, web/carbon-panel/src/lib/components/server-tasks.svelte]
verified: { by: agent:opencode, at: 2026-12-03 }
sources:
  - title: Parent concept
    resource: staged-updates.md
---
# Rule

A server has one open update batch. Staging adds to that batch. It must not call
Docker, change server status, write the live `ServerConfig` row, or write the mods/datapacks/world.

One batch holds at most one staged content row per normalized live target after expansion (case, separator and
trailing-separator aliases name one file). A modpack row expands to its pack files, so it cannot share a batch with a
separate file or reviewed-mod row; admission and publication refuse that mix and overlap. A second edit to one module is
refused until the earlier item is discarded; refusals roll back the new row, since one live post-image cannot verify
two recorded entries during recovery.

File bytes for a staged install or replace go through node storage under `.carbon-panel/staged/<id>/` in the server data root.
A delete removes nothing; discard deletes those bytes. A remote node with unreachable storage refuses the stage and gets no copy.
Uploaded mod, plugin and datapack bytes stream from the completed session into the staged writer; an over-limit, failed or
canceled stage removes the partial and the session, except a completed upload session for a staged datapack refused with
`Aborted` or `FailedPrecondition` stays retryable. Client-only mod jars and archives that are not datapacks are rejected
before any staged byte is kept.

Binary staging and publication use bounded streams. Before any live file mutation, old contents and a versioned
SHA-256 manifest are committed under `.carbon-panel/undo/<batch-id>/` on the owning node, and rollback verifies
them before promoting. A failed rollback or interruption retains recovery, blocks a fresh apply and never lets
publication overwrite its own manifest; only a successful rollback or finalized publication cleans the undo
directory, and staging and direct commit refuse targets inside it, including case and separator aliases. See [storage recovery](../../docs/storage-streaming.md).

Modpack expansion skips and refuses controller state: the clone cache and its staged and snapshot siblings, the legacy
pending marker inside the cache, and the live pending marker beside it, so a pack cannot publish over the scheduler's pending-update state.

Publishing a due batch is journaled and first takes the server's exclusive data-path publication
claim. A next-restart commit from start, restart or scheduled restart/deep-sleep holds that claim for
its whole commit, so an export or direct write already owning the path refuses it and the batch stays
staged; module mutations stay admitted because publication may recreate a module. Future timestamps
and unfinished idle stretches stay staged over an incidental restart; idle needs the freeze/deep-sleep
provider, stores its start time on the batch and a joining player clears it. Deep sleep commits onto
the stopped server without a JVM start; a running server is saved and restarted once, a frozen server
stops and starts for real. A failed publish restores prior files and config with rows staged and
retries reconcile rolled-back configs; a live field moved after staging stops it before any write.

A modpack task can join that batch; the live pack and staged config, mods, and datapacks commit at the window.
A module config or container-spec change can join it too, recreating the container at the window without starting a deep-sleeping server.
A legacy cron row stays alone; it refuses shared content, config, timed windows and other changes until applied or discarded.

A background publish or scheduled restart decides every staged module recreate on the exact content it commits,
before writing live files, config or module rows; the decision only reads. A host-extension module without a
matching persisted approval is refused, audited and left staged with its batch open. StartServer and RestartServer
instead require the caller's named-profile grant and check no persisted marker; file and module-row rollback run
detached, while config revert and staged-row bookkeeping use the request context. See [Staged server updates — Publication](staged-updates-publication.md).

The server configuration screen reads that open batch; an admin chooses next restart (or a UTC/idle window), can discard one item or all, and Apply now restarts.
