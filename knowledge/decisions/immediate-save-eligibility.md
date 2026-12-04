---
type: Decision
title: Immediate save eligibility and partial actions
description: The shared Unsaved changes bar saves only changed fields whose value is a valid immediate write, labels partial saves, and explains each excluded field.
status: stable
owners: [oss-runtime]
code_refs:
  - web/carbon-panel/src/lib/features/servers/server-edit-intent.ts
  - web/carbon-panel/src/lib/components/server-settings.svelte
  - web/carbon-panel/src/lib/components/server-configuration.svelte
  - web/carbon-panel/src/lib/components/carbon/CarbonFloatingActionBar.svelte
  - web/carbon-panel/src/lib/stores/dirty-sections.svelte.ts
  - web/carbon-panel/src/lib/components/server-settings-intent.dom.test.ts
  - web/carbon-panel/src/lib/components/carbon/CarbonFloatingActionBar.a11y-dom.test.ts
sources:
  - title: Parent concept
    resource: server-edit-field-intent.md
  - title: Server Configuration is schedule-only while active
    resource: server-configuration-active-schedule-only.md
  - title: Staged updates
    resource: ../invariants/staged-updates.md
---
# Choice

The registry carries one section-owned `saveEligibility` decision: whether any
changed field can be written now, whether the save is only a subset, and the
precise reason for every excluded field. The shared bar consumes that decision
and never classifies overview or configuration fields itself. `hasPendingDraft`
covers every leftover (runtime/name, stop-only and invalid), so a partial save is
never counted as a whole-section success.

`planServerEdit` filters the immediate subset by whether the value can be a real
write. A blank name, a blank description clear, a cleared port, zero memory or
max-players sentinels and an empty additional-port list are excluded instead of
being sent as silent no-ops; the remaining valid field still saves. Docker
overrides keep their explicit-presence clear. A stopped save keeps the historical
whole-form diff but strips excluded fields, and re-baselines only what it sent so
an invalid draft stays editable.

Configuration reports schedule-only while the cached status is not stopped, and a
whole immediate section only after a confirmed stop. A mixed multi-tab action
therefore saves valid overview metadata without claiming the active Configuration
section was saved, while its schedule action stays available. Name and memory
remain schedule/add eligible after a metadata-only or partial immediate save.

# Consequences

The bar disables Save while any section save or the add action is busy, and it
re-reads the live eligibility before each turn, so an edit or validation change
after the click cannot start a stale request. A partial action is labelled
`Save available` (or `Apply available` with an open batch), never `Apply now`.
A disabled Save and the post-save announcement use the section's exact reason
(validation, stop-only or next restart), not a blanket stop-or-schedule claim.
Eligibility does not depend on the schedule adapter or the batch read, so a
failed scheduled-batch read cannot block a valid metadata save.

Tests cover the same-section description-plus-memory case, metadata-only and
restart-only drafts, stopped overview and configuration, multi-tab partial
actions, an existing batch, invalid/unencodable/no-op values, refusal, retry and
edit mid-flight. Live publication is out of scope.
