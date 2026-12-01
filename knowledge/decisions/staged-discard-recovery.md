---
type: Decision
title: Staged discard journal target and row-first ordering
description: A staged discard records its batch or item target and replaces rows before deleting bytes; startup finishes that target before releasing the lock.
status: stable
owners: [oss-runtime]
code_refs:
  - internal/operation/discard.go
  - internal/staging/discard.go
  - internal/db/staged_content.go
  - internal/rpc/services/update_batch.go
sources:
  - title: Staged server updates
    resource: ../invariants/staged-updates.md
  - title: Operation journal
    resource: ../architecture/operation-journal.md
---

# Decision

- A staged discard replaces the batch rows in one transaction (content and
  config discarded, batch closed) before it deletes any staged byte. Deleting
  bytes first let a crash leave a staged DELETE row that a later apply executed
  against live data.
- The discard runs under the per-server operation journal as
  `discard-update-batch`. The target is recorded in the journal row's payload
  hash as `batch:<id>` or `item:<id>` instead of adding a column: the journal
  already persists one payload identity per row, and recovery only needs the
  target to repeat an idempotent discard.
- Generic container recovery keeps this kind's lock. Startup reconciliation
  reviews the batch, not the container, and advances the row only after the rows
  are discarded and leftover staged bytes are removed.
- A discarded batch must not own a retained publication or applied-row cleanup
  evidence. The RPC refuses such a whole-batch discard before it journals, and
  startup reconciliation refuses the same batches (and never closes a sealed or
  published batch after an allowed item discard). Those cases keep the lock,
  leave the retained rows and undo tree in place, and report review instead of
  orphaning them.
- A journal row written before the target existed is reconciled only when the
  server has no staged content or config left; recovery never guesses that a
  still-staged row was meant to vanish. The operation stays locked and goes to
  review while any staged work remains.
- A recorded batch target is checked against the operation's server before any
  row or byte is discarded, so a corrupt payload cannot touch another server's
  batch.

# Read next

- [Staged server updates](../invariants/staged-updates.md)
- [Operation journal](../architecture/operation-journal.md)
