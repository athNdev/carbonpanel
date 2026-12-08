<!--
SPDX-License-Identifier: MPL-2.0
This Source Code Form is subject to the terms of the Mozilla Public
License, v. 2.0. If a copy of the MPL was not distributed with this
file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

# OSS-506 content and world schedule adapters

**Base:** `48cb01ded6c4bad2b9700876b7698eebfabea818`, current main after the
shared scheduled-batch store, the typed install/replace content seam and the
single-open-batch apply/undo path. **Scope:** the content surfaces named by
OSS-506: Mods, Datapacks, Modules and Files, plus the truthful-window refusal
for World. No command, lifecycle, backup, player, routing, migration or
destructive operation is moved onto the scheduled batch by this slice.

This is a port of reviewed candidate `33f4f1bd7a4a85dcf6cf12535484f1a4f2f629a6`
(base `3a0cedddd`) with its review notes folded in: batch conflicts map to
`FailedPrecondition`, the shared eligibility/loading/in-flight bar wiring is
reused, the expected batch id/revision fence and per-target dedupe are kept, and
the World binder's stale window assumption is corrected rather than copied.

## Existing typed staging

`AddStagedContent` joins the server's one open batch and retains its historical
replace/refresh behaviour: staging the same live target twice (for example a
scheduled modpack update) adds a new row instead of failing. A reviewed screen
uses the fenced seam instead:

- `AddStagedContentExpectingRevision` refuses a replacement batch, a stale
  revision, a batch that appeared after the caller read none, and a second
  staged row for the same kind and live target in the reviewing batch.
- `stageContentReaderExpectingRevision` writes install/replace bytes under
  `.carbon-panel/staged/<id>/`, then admits the row through the fence. A refusal
  removes those staged bytes and keeps the live tree untouched.
- `stageContentError` maps `ErrUpdateBatchConflict` and `ErrNoOpenUpdateBatch`
  to `connect.CodeFailedPrecondition`, matching the Configuration path.

The table records what exists, independent of whether the UI exposes it.

| Surface | Typed staged path | Current UI | Class after this slice |
| --- | --- | --- | --- |
| Mods | `ImportUploadedMod` still uses the unfenced content seam. `InstallMods` writes the live tree; `UpdateMod` and `DeleteMod` are live. | Uploads stage; browse install, toggle and delete stay live. | Transfer, staged for uploads. Browse install, toggle and delete are not this slice. |
| Datapacks | `InstallDatapack.stage` and `UploadDatapack.stage` use the fenced seam with `StagedKindDatapack`. `DeleteDatapack` has no stage field. | Previously always sent `stage=false`. | Transfer, staged choice for indexed install and archive upload. Delete stays live and destructive. |
| Modules | `UpdateModule.stage` records a module row and recreates the container at the window. A batch conflict is now `FailedPrecondition` instead of `Internal`. | Stage exists for update; lifecycle stays live. | Inventory and conflict mapping only; no server content copy. |
| Files | `UpdateFile.stage` and `DeleteFile.stage` record replace/delete rows. Rename, move, copy, folder, archive and extract are live. | The Files tab sends live writes. | Out of scope; delete is destructive and is not inferred from a generic form. |
| World | `BindWorld` accepts `now`, `next_restart` and `idle`, but the binder publishes immediately and has no durable deferral. | The World UI offered all three. | Not a shared-batch item. Scheduled windows are now refused and the UI offers only the immediate stop-based swap. |
| Modpack tree | A staged modpack task records `StagedKindModpack`; the live pack is unchanged until the window. A second unfenced stage refreshes the pack. | Existing task/studio path. | Existing typed path; unchanged. |

## Datapack production slice

The backend already had the typed operation, staged byte location, batch
identity and rollback machinery. The missing production step was the Datapacks
tab, which never sent the existing `stage` flag.

- The tab offers one explicit choice per write: **Install now** keeps the live
  path; **Stage in the scheduled batch** sends `stage=true` on the same
  `InstallDatapack` or `UploadDatapack` request. The label names the batch, not
  a fixed window, because an existing timed or idle window is preserved.
- It does not fetch, validate, copy or replay an install itself. Provider
  resolution, archive validation, wrapper repair, staging and admission stay in
  the typed RPC.
- A staged write joins the server's open batch. If a batch is already open, the
  existing window is kept; the datapack does not retarget it. If no batch is
  open, the existing next-restart default applies.
- The shared `ScheduledChanges` card above the tabs is the review surface. The
  tab reads the shared scheduled-batch store for loading, read-error and
  legacy-cron eligibility, then refreshes that same store after a stage and
  names the card in its success message. No second review dialog or private
  batch model was added.
- A staged request carries the batch id and revision the operator reviewed. The
  backend refuses an unreviewed batch that appeared after that read, a replaced
  batch, a stale revision, or a repeated stage for the same target. A refusal is
  `FailedPrecondition`, and the tab refreshes the shared read before retrying.
- Staging refuses a legacy independently scheduled cron batch with the existing
  batch-conflict reason. The tab leaves that refusal to the typed RPC and does
  not silently create another batch.
- `Install now` stays the default and keeps the previous live path. Only the
  staged choice depends on batch state; the direct path is not status-gated.
- Archive upload remains a bounded transfer. A failed, canceled or over-limit
  stage removes the staged partial, temp file and upload session.

## World truthful-window refusal

`worldlib.Binder.Bind` publishes immediately: `idle` and `next_restart` on a
stopped server both swap the live world now, and `next_restart` on a running
server was the only refused case. Accepting a scheduled window without a
durable row makes the UI promise false, so the binder now refuses both
scheduled windows with `ErrUnsupported` (mapped to `FailedPrecondition`) and
the World tab offers only **Now (stops the server)**.

Deferring a world bind needs its own staged operation contract: a new staged
kind, a batch-apply step that runs the binder under the batch journal, and
recovery semantics for a stop/start inside the already-journaled apply. That is
not the reviewed datapack slice and is deliberately not invented here. The
operator still gets the immediate swap; the UI no longer offers a window that
would silently behave as `now`.

## Identity and rollback evidence

The focused tests assert the properties that make the staged row a real typed
operation rather than a UI-only promise:

- The row carries the server, kind `datapack`, action `install`, target
  `world/datapacks/<name>.zip`, file name, staged status and a stage path under
  `.carbon-panel/staged/<row-id>/`.
- Two stages for different targets share one batch id when they carry its
  reviewed identity. Changing the batch to an idle window before the second
  stage leaves the idle window and its minutes intact.
- An empty identity cannot join an existing, replacement or legacy-cron batch;
  a stale revision and a repeated same-target stage are refused with
  `FailedPrecondition` and leave no extra row or staged bytes.
- The live archive is byte-for-byte unchanged until `CommitNextRestartFiles`.
- The commit replaces the live archive, marks the rows applied, and `Undo`
  restores the previous archive and returns the rows to staged. A newly created
  datapack is removed by that undo instead of leaving an orphan.
- An indexed install download also produces a staged row and leaves the live
  world without the archive.
- An over-cap upload or an unreachable storage node is refused before any staged
  row or live file is kept, and the upload session is cleaned up.
- The unfenced seam still refreshes a staged modpack in one batch, while the
  fenced seam refuses a duplicate datapack target.
- A World bind with `idle` or `next_restart` is refused before any journal,
  preflight or live-byte effect.

## Operation separation

- **Commands** stay commands: console commands and command/script tasks are not
  content, have their own retry and delivery semantics, and are not routed
  through this adapter.
- **Transfers** are datapack upload and indexed download. The transfer is
  staged when the operator chooses the scheduled form; the batch carries the
  result, not a replay of the transfer.
- **Destructive operations** stay separate: datapack delete, file delete, mod
  delete, world bind/unbind and module delete are never inferred from a stage
  choice and are not added to the generic batch by this slice.
- **Settings** remain typed per domain. The datapack timing choice is not a
  generic field write and cannot carry an arbitrary RPC payload.

## Known limitation: staged datapacks without a reviewed identity

The production datapack stage path always passes a fence, so `stage=true`
requires the batch id and revision the caller reviewed. The MCP tools
`install_datapack` and `upload_datapack` do not send that identity, so a staged
call is refused with `FailedPrecondition` while the server already has an open
batch; it starts a new next-restart batch only when none is open. The refusal is
the intended fail-closed behaviour and
`TestUploadDatapackStageRefusesUnreviewedOrChangedBatch` pins it. Exposing the
reviewed identity to MCP would change that tool contract and is deliberately not
done in this slice.

## Still unavailable

- Datapack delete is not staged. It is a live destructive operation with no
  generic undo; scheduling it needs a separate typed deletion contract.
- Browse-to-install in Mods and file writes/deletes are still live; their typed
  stage flags exist but their tabs do not offer the choice.
- World `next_restart` and `idle` are refused, not deferred. A deferred bind
  needs the staged operation contract described above.
- Module lifecycle and module delete are not scheduled.

## Verification

From the repository root at the reported head:

```text
go build ./...
go test ./internal/rpc/services -run 'TestDatapack|TestInstallDatapack|TestUploadDatapack|TestStageContent|TestStagedDatapack|TestUpdateModuleStageMapsBatchConflictToFailedPrecondition|TestUpdateBatch' -count=1
go test ./internal/db ./internal/staging ./internal/scheduler ./internal/worldlib -count=1
```

From `web/carbon-panel`:

```text
bun test --conditions=browser src/lib/components/server-datapacks.dom.test.ts
bun run check
bunx prettier --check <touched files> --end-of-line auto
bunx eslint <touched files>
```

No live Docker, RPC server or browser run was performed for this note.
