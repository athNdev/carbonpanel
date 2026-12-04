---
type: Decision
title: Overview server-edit field intent
description: Overview classifies changed fields as immediately safe, schedulable runtime or stopped-only; footer and bar share one plan.
status: stable
owners: [oss-runtime]
code_refs:
  - web/carbon-panel/src/lib/features/servers/server-edit-intent.ts
  - web/carbon-panel/src/lib/features/servers/server-field-scheduling.ts
  - web/carbon-panel/src/lib/components/server-settings-snapshot.ts
  - web/carbon-panel/src/lib/components/server-settings.svelte
  - web/carbon-panel/src/lib/components/carbon/CarbonFloatingActionBar.svelte
  - web/carbon-panel/src/lib/components/ScheduleChangesDialog.svelte
  - web/carbon-panel/src/lib/stores/dirty-sections.svelte.ts
  - web/carbon-panel/src/lib/features/servers/server-edit-intent.test.ts
sources:
  - title: Stable 2.2 schedule-only design
    resource: https://carbonpanel.atlassian.net/browse/OSS-511
  - title: Schedulable operations matrix
    resource: ../../docs/research/schedulable-operations-matrix.md
  - title: Staged updates
    resource: ../invariants/staged-updates.md
---
# Choice

`server-edit-intent.ts` classifies changed Overview fields. `metadata` (name,
description, lifecycle, idle policy) saves immediately. `runtime` (MC version, mod
loader, loader pin, Docker image, memory) schedules while active. `stopped-only`
(ports, max players, extra ports, Docker overrides) stays a draft with a reason.

The cached `SERVER_STATUS_STOPPED` selects the stopped path; the UI does not claim
authoritative confirmation and the backend re-checks the owning node before a
stop-only write. Every other status takes the active, fail-closed branch. Both
immediate branches send only changed fields: the OSS-509 helper omits untouched
`max_players`, ports and overrides while stopped, and an active save sends only
changed metadata. Success re-baselines the sent fields and keeps the rest dirty.

Name saves immediately and schedules. Name and runtime both use the OSS-510 typed
Server patch, which admits only Next restart, so a name-only schedule is
Next-restart-only too. Appending to a batch on another window is refused rather
than retargeted, and a batch holding an OSS-510 `runtime` item locks its window
editor to Next restart. Configuration-only batches keep `next_restart`,
`at_time` and `idle`.

The footer and floating bar read one plan. The registry exposes `saveReady`,
`saveEligibility`, `scheduleReady`, `scheduleWindowPolicy`, `hasPendingDraft`,
`hasPendingSchedule` and a shared per-section in-flight flag, so a runtime-only
draft gets no whole-form save and a footer action cannot race a bar-owned stage.
Availability is a Svelte store, so a late adapter install re-enables the action
without a remount. The schedule closure builds a reviewed field-presence intent
with an explicit empty loader-pin clear; an empty name or non-int32 memory draft
is refused before staging. See
[Immediate save eligibility and partial actions](immediate-save-eligibility.md)
for valid-write filtering, partial labels, precise reasons and busy guards.

# Consequences

Runtime edits are editable while active but have no Apply now path. The default
adapter calls OSS-510's `StageServerRuntimeUpdate` with optional field presence,
`NEXT_RESTART` only and the reviewed batch id/revision; it never guesses a shape
or falls back to `UpdateServer`. A stale, incompatible-window or
unsupported-window refusal keeps the draft retryable. A memory draft carries the
exact requested MB; a node-capacity refusal shows the specific limit and keeps
the draft. Tests cover the decision, request presence, reviewed identity and
error mapping, not live publication.
