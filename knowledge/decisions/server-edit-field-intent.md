---
type: Decision
title: Overview server-edit field intent
description: Overview classifies changed fields as immediately safe, schedulable runtime or stopped-only; footer and bar share one plan.
status: stable
owners: [oss-runtime]
code_refs:
  - web/carbon-panel/src/lib/features/servers/server-edit-intent.ts
  - web/carbon-panel/src/lib/features/servers/server-field-scheduling.ts
  - web/carbon-panel/src/lib/components/server-settings.svelte
  - web/carbon-panel/src/lib/components/carbon/CarbonFloatingActionBar.svelte
  - web/carbon-panel/src/lib/components/ScheduleChangesDialog.svelte
  - web/carbon-panel/src/lib/stores/dirty-sections.svelte.ts
sources:
  - title: Stable 2.2 schedule-only design
    resource: https://carbonpanel.atlassian.net/browse/OSS-511
  - title: Schedulable operations matrix
    resource: ../../docs/research/schedulable-operations-matrix.md
  - title: Staged updates
    resource: ../invariants/staged-updates.md
---
# Choice

`server-edit-intent.ts` decides changed Overview fields. `metadata` (name,
description, lifecycle, idle policy) persists without a container transition and
may save immediately. `runtime` (Minecraft version, mod loader, loader pin,
Docker image) is baked in and must schedule while active. `stopped-only` (ports,
max players, memory, extra ports, Docker overrides) stays a draft with a reason.

The cached `SERVER_STATUS_STOPPED` selects the stopped whole-form path; the UI
does not claim authoritative confirmation, and the backend re-checks the owning
node before a stop-only write. Every other cached or transitional status takes
the active fail-closed branch. While stopped the historical whole-form save is
preserved. While active an immediate save sends only changed metadata; unchanged
`max_players`, memory and runtime keys are omitted so it cannot recreate the
container. A successful save re-baselines exactly the sent fields, keeping a
mixed draft's unsent rows dirty.

Name saves immediately and schedules. Name and runtime both travel through the
OSS-510 typed Server patch, whose admission accepts only Next restart, so a
name-only schedule is Next-restart-only too. An append to a batch on another
window is refused instead of retargeting it, and reviewing a batch with an
OSS-510 `runtime` item locks its window editor to Next restart. Configuration-
only batches keep `next_restart`, `at_time` and `idle`.

The footer and floating bar read one plan. The registry exposes `saveReady`,
`scheduleReady`, `scheduleWindowPolicy`, `hasPendingSchedule` and a shared
per-section in-flight flag, so a runtime-only draft gets no whole-form save and
a footer action cannot race a bar-owned stage. Availability is a Svelte store, so
a late OSS-510 install re-enables the action without a remount. The schedule
closure builds a reviewed field-presence intent; a loader switch without a pin
carries an explicit empty clear, and an empty name is refused before staging.

# Consequences

Runtime edits are editable while active but have no Apply now path. Until the
OSS-510 adapter is installed the action is unavailable and the draft is kept;
the editor never guesses a proto shape or falls back to `UpdateServer`. A
rejected stage stays retryable. Tests cover the decision and typed fixture seam,
not live publication or the final contract.
