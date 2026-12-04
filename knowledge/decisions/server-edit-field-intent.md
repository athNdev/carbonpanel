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
fail-closed branch. Both immediate branches send only changed fields: the
OSS-509 baseline helper omits untouched `max_players`, ports and overrides while
stopped; an active save sends only changed metadata. A successful save
re-baselines exactly the sent fields and keeps a mixed draft's unsent rows dirty.

Name has both paths. A name-only schedule has no runtime field and keeps every
existing window. A runtime schedule starts at Next restart; appending it to a
batch on another window refuses with the mismatch instead of retargeting.
Configuration-only batches keep `next_restart`, `at_time` and `idle`.

The footer and floating bar read the same plan. The registry exposes `saveReady`,
`scheduleReady` and `scheduleWindowPolicy`, so the bar cannot offer a whole-form
save for a runtime-only draft. The footer asks the bar to run its single dialog
or append action. The schedule closure builds a field-presence intent with
reviewed and original values; a deliberate loader-pin clear is explicit empty.

# Consequences

Overview runtime edits are editable while active but have no Apply now path.
The default adapter calls OSS-510's `StageServerRuntimeUpdate` with optional
field presence, `NEXT_RESTART` only and the reviewed batch id/revision; it never
guesses a shape or falls back to `UpdateServer`. A stale, incompatible-window or
unsupported-window refusal keeps the draft and stays retryable; without the
contract the action stays disabled. Tests cover the decision, request presence,
reviewed identity and error mapping, not live publication.
