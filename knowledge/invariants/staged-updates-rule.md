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

Publishing a due batch is journaled and first takes the server's exclusive
data-path publication claim. An export or direct write already owning that path
leaves the batch staged; both are refused while publication runs. Module
mutations stay admitted because publication may recreate a module. Future
timestamps and unfinished idle stretches stay staged across an incidental
restart; idle needs the freeze/deep-sleep provider and stores its start time on
the batch, and a player joining clears it. Deep sleep commits onto the stopped
server without starting the JVM, a running server is saved and restarted once,
and a frozen server gets a real stop/start and stays running. A failed publish
restores previous files and config and leaves the batch open; failed
publications keep rows staged and reconcile rolled-back configs, and retries
only finish bookkeeping. A live config field that moved after staging stops the
publish before any write. The background publish and scheduled restart decide
each staged module recreate on the content they commit, before writing live
files, config or module rows. A host-extension module without a matching
persisted approval is refused, audited and left staged; StartServer and
RestartServer instead require the caller's named-profile grant and do not check
a persisted marker. File and module-row rollback run detached; config revert and
staged-row status bookkeeping use the request context.

A modpack task can join that batch. The fetched tree is copied into staging and
the live pack stays as it is until the window, which commits the pack with any
staged config, mods, and datapacks. A module config or container-spec change can
join the same batch; its live row stays until the window, which recreates the
module container when the spec changed and does not start a deep-sleeping server.

The server configuration screen reads that open batch. An admin chooses next
restart (or a UTC/idle window), can discard one item or all, and Apply now restarts.
