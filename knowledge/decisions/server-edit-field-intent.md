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

`server-edit-intent.ts` is the one changed-field decision for the Overview
settings form. `metadata` (name, description, lifecycle and idle policy) is
persisted without a container transition and may save immediately. `runtime`
(Minecraft version, mod loader, loader pin, Docker image) is baked into the
container and must join the typed Server patch schedule while active.
`stopped-only` (ports, max players, memory, additional ports, Docker overrides)
has no schedule path, so it stays a draft with a stop reason.

Only `SERVER_STATUS_STOPPED` is a confirmed stop. Cached status, unknown Docker
state, paused or deep-sleep containers and transitions take the active,
fail-closed branch. While stopped the historical whole-form save is preserved.
While active an immediate save sends only changed metadata; unchanged
`max_players`, memory and runtime keys are omitted so it cannot recreate the
container. A successful save re-baselines exactly the sent fields, keeping a
mixed draft's unsent rows dirty.

Name has both paths: immediate save and scheduling. A name-only schedule has no
runtime field and keeps every existing window. A runtime schedule starts at Next
restart, and an append to a batch on another window is refused with the mismatch
instead of retargeting it. Configuration-only batches keep `next_restart`,
`at_time` and `idle`.

The footer and floating bar read the same plan. The registry exposes `saveReady`,
`scheduleReady` and `scheduleWindowPolicy`, so the bar cannot offer a whole-form
save for a runtime-only draft. The footer asks the bar to run its single dialog
or append action rather than mounting a second scheduler. The schedule closure
builds a field-presence intent with reviewed and original values; a deliberate
loader-pin clear is an explicit empty value.

# Consequences

Overview runtime edits are editable while active but have no Apply now path.
Until the OSS-510 typed patch adapter is installed the action is unavailable and
the runtime draft is retained; the editor never guesses a proto shape or falls
back to an immediate `UpdateServer`. A rejected stage keeps the draft, reports
inline and stays retryable. Component tests cover the decision and typed fixture
seam, not live publication or the final generated contract.
