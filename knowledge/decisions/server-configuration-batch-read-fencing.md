---
type: Decision
title: Server configuration batch-read fencing
description: The Configuration screen applies only the newest staging-window read for the displayed panel and clears a previous panel's applied window on a switch.
status: stable
owners: [oss-runtime]
code_refs:
  - web/carbon-panel/src/lib/stores/scheduled-batch.ts
  - web/carbon-panel/src/lib/components/server-configuration.svelte
  - web/carbon-panel/src/lib/components/server-ui/ScheduledChanges.svelte
  - web/carbon-panel/src/lib/components/ScheduleChangesDialog.svelte
  - web/carbon-panel/src/lib/components/carbon/CarbonFloatingActionBar.svelte
  - web/carbon-panel/src/routes/servers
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
read settles. The bar offers scheduling only after a successful read reports no
open batch, and a failed read renders a visible retry instead of offering
scheduling. Staging, immediate save, window edit, item or batch delete, and
adding unsaved edits all refresh that same state. Window edits and removals
always carry the revision the operator reviewed, including zero for a legacy
batch. Adds carry that revision and join only the reviewed window; a stale
revision or a differently windowed add is refused and refreshed instead of
retargeting a concurrent stage. The dashboard card's Review dialog returns focus
to its trigger; if that trigger is disconnected or unfocusable (the last removal
hides the card, or a read error swaps in the error branch), the visible telemetry
heading takes focus instead. A removal in flight blocks Escape, the backdrop and
the close button. The floating bar keeps its persistent anchor, and a refused
append returns focus to its Add action. That action stays focusable with
`aria-disabled`/`aria-busy`; its guard rejects a second activation, success
lands on the anchor, and an unrelated save stays natively disabled.

# Consequences

A just-saved or just-scheduled batch survives a slower pre-save read. A read for
one server cannot paint another server's state, and a closed read removes the
stale window instead of offering it again. The fence covers server changes,
retries, and concurrent schedule edits without changing what is staged or when
the scheduler publishes. First-edit, add-to-batch, edit-window, delete,
pending-state, and theme behavior is covered by
`scheduling-flow.dom.test.ts`, which mounts the real components against a fake
RPC. `scheduling-ui.contract.test.ts` is static component-source inspection: it
pins the modal and the CSS wrapping rules, so it does not prove rendered
narrow-view layout or overflow. That 320px check belongs to the manual browser
review harness (`scripts/review`) against a running panel; neither test replaces
it. This is component-level coverage, not live acceptance.
