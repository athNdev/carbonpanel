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

File bytes for a staged install or replace go through node storage under
`.carbon-panel/staged/<id>/` inside the server data root. A delete removes
nothing; discard deletes those staged bytes. A remote node whose storage is
unreachable refuses the stage and gets no controller-local copy. Client-only mod
jars and archives that are not datapacks are rejected before any staged byte is kept.

Binary staging and publication use bounded streams. Before any live file
mutation, old contents and a versioned SHA-256 manifest are committed under
`.carbon-panel/undo/<batch-id>/` on the owning node. Rollback verifies those
copies; failure or interruption retains recovery, blocks a fresh apply and never
lets publication overwrite its own manifest. Only a successful rollback or
finalized publication cleans that directory; staging and direct commit also
refuse targets inside it, including case and separator aliases. See [storage
recovery](../../docs/storage-streaming.md).

Publishing a due batch is journaled and first takes the server's exclusive data-path
publication claim. An export or direct write already owning that path leaves the batch
staged; both are refused while publication runs. Module mutations stay admitted because
publication may recreate a module. A future timestamp or an unfinished idle stretch stays
staged across an incidental restart. Idle does not fire unless the same player-count provider
used by freeze and deep sleep is installed, and the time that stretch started is stored on the
batch. A player joining clears it. Deep sleep commits the batch onto the stopped server and does
not start the JVM. A running server is saved and restarted once. A frozen server gets a real
stop and start and is left running. If that publish fails, the previous files and config are
restored and the batch stays open. Failed publications keep rows staged and reconcile rolled-back
batch configs; retries only finish bookkeeping. A live config field that moved after staging stops
the publish before any write. The background publish and scheduled restart decide each staged
module recreate on the content they commit, before writing live files, config or module rows. A
host-extension module without a matching persisted approval is refused, audited and left staged
with its batch open; the decision reads, it does not write. StartServer and RestartServer instead
require the caller's named-profile grant and do not check a persisted marker. File and module-row
rollback run detached; config revert and staged-row status bookkeeping use the request context.

A modpack task can join that batch: its fetched tree is staged and the live pack
waits for the window, committing it with any staged config, mods, and datapacks.
A module config or container-spec change joins too; its live row waits for the
window, which recreates the container when the spec changed and does not start a
deep-sleeping server. A legacy cron row stays alone; it refuses shared content,
config, or timed windows and other changes until applied or discarded.

The server configuration screen reads that open batch. An admin chooses next
restart (or a UTC/idle window), can discard one item or all, and Apply now restarts.
