---
type: Decision
title: Scheduled update dashboard card
description: The open staged batch appears as one compact dashboard card beside telemetry, reviewed through the same dialog used to create it.
status: stable
owners: [oss-runtime]
code_refs:
  - web/carbon-panel/src/routes/servers
  - web/carbon-panel/src/lib/components/server-ui/ScheduledChanges.svelte
  - web/carbon-panel/src/lib/components/ScheduleChangesDialog.svelte
  - web/carbon-panel/src/lib/stores/scheduled-batch.ts
  - web/carbon-panel/src/routes/servers/scheduling-flow.dom.test.ts
  - web/carbon-panel/src/routes/servers/scheduling-ui.contract.test.ts
  - web/carbon-panel/src/routes/servers/scheduled-dashboard.dom.test.ts
sources:
  - title: Staged server updates
    resource: ../invariants/staged-updates-rule.md
  - title: Design system contract
    resource: ../../docs/design-system/README.md
---
# Choice

The open batch is one compact **Scheduled update** card in the server view's top
dashboard row, paired with resource telemetry. The headline is the apply window
(next restart, when empty, or the dated local time with timezone); the count is
supporting text; **Review schedule** is the only action. With no open batch the
card renders nothing, so telemetry keeps the full row width. The same
`ScheduleChangesDialog` creates a batch from the floating bar and reviews it
here.
# Review rules

Edit mode adds an optional review section. It lists labelled staged rows and
offers per-row removal plus whole-batch deletion. Removal is the only content
edit: the dialog never edits values or adds rows. Each destructive action uses
an inline confirmation inside the one open modal, so a second `CarbonModal`
cannot stack a second focus trap. Removing the last item closes the batch and
hides the card, but the open dialog stays to state the empty result; closing it
puts focus on the visible telemetry heading. A batch that is still open returns
focus to the Review trigger.

Window edits reuse the batch id and revision fence. A stale removal is refused,
refreshed to the replacement (or empty state), and reported inline; an open editor
re-seeds rows and window. A legacy cron batch can only be reviewed and removed.
# Alternatives rejected

- Keeping the previous full Overview list and actions duplicated the same batch
  in two places and made the dashboard read as a second queue.
- Putting the card above telemetry at full width wasted the row when no batch
  existed; a conditional two-column split keeps telemetry usable either way.
- A second modal for row or batch removal stacked focus traps over the review
  dialog.
- Allowing adds or value edits here would silently retarget staged work the
  operator did not review.

# Consequence

The route owns placement, the card owns the read and the batch mutations, and the
dialog stays the one create/edit surface. Scheduling remains one open batch with
one window, scoped to the existing store and revision identities; no new batch
model or stable schedulable scope is introduced.
