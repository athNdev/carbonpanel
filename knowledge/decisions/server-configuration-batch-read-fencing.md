---
type: Decision
title: Server configuration batch-read fencing
description: The Configuration screen applies only the newest staging-window read for the displayed panel and clears a previous panel's applied window on a switch.
status: stable
owners: [oss-runtime]
code_refs:
  - web/carbon-panel/src/lib/stores/scheduled-batch.ts
  - web/carbon-panel/src/lib/components/server-configuration.svelte
sources:
  - title: Frontend resilience
    resource: https://carbonpanel.atlassian.net/browse/OSS-185
  - title: Staged updates
    resource: ../invariants/staged-updates.md
---

# Choice

`scheduled-batch.ts` is the one read of the open update batch. Each read
captures the requested server and a generation. It applies its response only
while it is both the newest read and still the displayed server; a response that
fails either check is ignored on success and on failure. The newest accepted
read sets the batch, its window, revision, and items, so a closed batch cannot
leave an earlier window or item list behind.

A server-id change resets the view to an empty batch for the new id before its
read settles. Staging, immediate save, window edit, item or batch delete, and
adding unsaved edits all refresh that same state. Window edits carry the revision
the operator reviewed; a stale revision is refused and refreshed instead of
overwriting a concurrent stage.

# Consequences

A just-saved or just-scheduled batch survives a slower pre-save read. A read for
one server cannot paint another server's state, and a closed read removes the
stale window instead of offering it again. The fence covers server changes,
retries, and concurrent schedule edits without changing what is staged or when
the scheduler publishes. The first-edit, add-to-batch, edit-window, delete,
pending-state, theme, and narrow-view regressions are covered by
`scheduling-flow.dom.test.ts` and `scheduling-ui.contract.test.ts`; this is
component-level coverage, not live acceptance.
