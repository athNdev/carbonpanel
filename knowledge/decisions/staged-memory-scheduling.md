---
type: Decision
title: Scheduled memory changes
description: Memory is a typed next-restart runtime field with owning-node capacity admission, publication revalidation, and exact-MB review.
status: stable
owners: [oss-runtime]
code_refs:
  - internal/db/staged_runtime.go
  - internal/db/models.go
  - internal/rpc/services/server.go
  - internal/scheduler/scheduler.go
  - internal/staging/apply.go
  - internal/rpc/services/server_runtime_memory_test.go
  - web/carbon-panel/src/lib/features/servers/server-edit-intent.ts
  - web/carbon-panel/src/lib/features/servers/server-field-scheduling.ts
  - proto/carbonpanel/v1/server.proto
sources:
  - title: Typed runtime patches in the one staged batch
    resource: staged-runtime-patch.md
  - title: Staged server updates
    resource: ../invariants/staged-updates.md
  - title: Schedulable operations matrix
    resource: ../../docs/research/schedulable-operations-matrix.md
---

# Choice

`ServerRuntimePatch.memory` is the container allocation in MiB. Proto
presence distinguishes an absent field from an explicit value; zero or a
negative value is refused. Memory is an engine field, so it uses the one
next-restart runtime item and requests a container replacement.

While active, the Overview editor uses one `validateServerMemoryMb` parser for
the raw Memory (MB) control and the typed patch: it admits only a positive whole
int32 in `[1, 2147483647]`, so empty, fractional, negative, exponent, non-numeric
and overflow drafts keep their raw text and show the reason without truncation.

Staging an increase reuses the normal `UpdateServer` owning-node capacity
validation against allocated memory plus the delta. An insufficient or
unreadable node refuses before the batch row is written, and the UI shows the
specific limit while keeping the draft. A decrease is not blocked.

Publication reads the staged base and refuses if the live memory moved. It
applies the value, updates the `ServerConfig` `memory`/`max_memory`/`init_memory`
mirrors and then revalidates capacity before applying any staged config record
or touching the container. A refusal compensates the runtime row and mirror,
keeps the whole mixed batch staged, and never changes the live config or
container. The container limit and environment use the staged value.

Apply stores the exact pre-publication memory mirror values, including NULL and
a missing config row, in the runtime row's transaction. Compensation restores
those columns, refuses a newer writer's value, and never creates an absent row;
pre-evidence rows keep a best-effort recalculation; lifecycle paths share this order.

# Consequences

A confirmed stopped immediate save keeps the historical `UpdateServer` memory
path. While active, memory is schedule-only and joins the typed Next restart
batch; ports, max players and Docker overrides stay stopped-only. The staging
dialog and Overview card review render `Memory: <N> MB` from the stored item
summary. Lifecycle paths share the same revalidation and compensation.

# Read next
- [Typed runtime patches in the one staged batch](staged-runtime-patch.md)
- [Overview server-edit field intent](server-edit-field-intent.md)
