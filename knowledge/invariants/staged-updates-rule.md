---
type: Invariant
title: "Staged server updates — Rule"
description: "A server has one open update batch. Staging adds to that batch. It must not"
status: stable
owners: [oss-runtime]
code_refs: [internal/db/staged_config.go, internal/db/staged_content.go, internal/rpc/services/stage_content.go, internal/staging, internal/rpc/services/update_batch.go, internal/scheduler/scheduler.go, web/carbon-panel/src/lib/components/server-configuration.svelte, web/carbon-panel/src/lib/components/server-tasks.svelte]
verified: { by: agent:opencode, at: 2026-12-02 }
sources:
  - title: Parent concept
    resource: staged-updates.md
---
# Rule

A server has one open update batch. Staging adds to that batch. It must not call
Docker, change server status, write the live `ServerConfig` row, or write the mods/datapacks/world.

One batch may hold at most one staged content row per normalized live target
after expansion (case, separator and trailing-separator aliases name the same
file). A modpack row stores the literal target `modpack` but expands to its pack
files, so a modpack and a separate file or reviewed-mod row cannot share a batch;
admission refuses that mix and publication expands the full pending set and
refuses overlap before recording APPLYING. A second edit to one module in the
same batch is refused with an actionable conflict: discard the earlier module
item before staging another. Every such refusal rolls back the new row, because
a single live post-image cannot verify two recorded entries during recovery.

File bytes for a staged install or replace go through node storage under
`.carbon-panel/staged/<id>/` inside the server data root. A delete removes
nothing; discard deletes those staged bytes. A remote node whose storage is
unreachable refuses the stage and gets no controller-local copy.

Binary staging and publication use bounded streams. Before any live file
mutation, old contents and a versioned SHA-256 manifest are committed under
`.carbon-panel/undo/<batch-id>/` on the owning node. Rollback verifies these
copies before promoting them; a failed rollback or interruption retains recovery,
blocks a fresh apply and never lets publication overwrite its own manifest. Only
a successful rollback or finalized publication cleans that batch's undo
directory. Staging and direct commit also refuse targets inside the undo
subtree, including case and separator aliases. See
[storage recovery](../../docs/storage-streaming.md).

Modpack expansion skips and refuses controller state: the clone cache and its
staged and snapshot siblings, the legacy pending marker inside the cache, and
the live pending marker kept beside the cache (the cache directory name joined
with the marker file name). A pack therefore cannot publish over the scheduler's
pending-update state.

Client-only mod jars and archives that are not datapacks are rejected before any
staged byte is kept. A completed upload session for a staged datapack refused
with `Aborted` or `FailedPrecondition` stays retryable; other datapack staging
failures clean it up.

A background publish or scheduled restart decides every staged module recreate on the exact content it commits, before writing live files,
config or module rows. A host-extension module without a matching persisted approval is refused, audited and left staged with its batch
open; the check only reads. StartServer and RestartServer instead require the caller's named-profile grant and check no persisted marker,
authorizing every staged module recreate before publication writes live rows; see [Staged server updates — Publication](staged-updates-publication.md). File and module-row rollback run detached; config revert and staged-row status bookkeeping use the request context.

The server configuration screen reads that open batch. An admin chooses next
restart (or a UTC/idle window), can discard one item or all, and Apply now restarts.
