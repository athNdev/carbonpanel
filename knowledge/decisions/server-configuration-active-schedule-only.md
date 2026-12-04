---
type: Decision
title: Server Configuration is schedule-only while active
description: An immediate Configuration save requires a node-confirmed stop; an active instance can only stage its changed environment values on the one shared batch.
status: stable
owners: [oss-runtime]
code_refs:
  - internal/rpc/services/config.go
  - internal/rpc/services/config_schedule_only_test.go
  - internal/mcp/family_config_schedule_only_test.go
  - web/carbon-panel/src/lib/components/server-configuration.svelte
  - web/carbon-panel/src/lib/components/server-configuration.dom.test.ts
  - web/carbon-panel/src/lib/stores/dirty-sections.svelte.ts
sources:
  - title: Stable 2.2 schedule-only design
    resource: https://carbonpanel.atlassian.net/browse/OSS-512
  - title: Schedulable operations matrix
    resource: ../../docs/research/schedulable-operations-matrix.md
  - title: Staged updates
    resource: ../invariants/staged-updates.md
  - title: Overview server-edit field intent
    resource: https://carbonpanel.atlassian.net/browse/OSS-511
---
# Choice

`ConfigService.UpdateServerConfig` splits its three modes by intent. A batch
window edit and `stage=true` remain available while the instance is active:
they write only the staged batch and never the live `ServerConfig` row or
Docker. An immediate apply (`stage=false`) is admitted only after the stored
status is exactly `stopped` and, when a container exists, the owning node
reports that container stopped. Cached running states, paused, deep sleep,
starting, stopping, creating, error, unhealthy and unreachable nodes fail
closed with `failed_precondition` before the config row is read, created,
validated, saved or recreated.

The refusal names scheduling as the next action. A confirmed stop keeps the
historical immediate flow, including recreation, and a stopped server without a
container keeps its database-only save. Global defaults are a different scope
and are unchanged.

The Configuration screen keeps every editable control while active but offers
no Apply now path. It registers its `schedule` closure and `scheduleReady` with
the shared registry. This branch predates OSS-511's bar: the bar present here
still offers its own Save/Apply now and would call `entry.save()`, which the
section's client guard refuses with the schedule-only message. `saveReady` and
`requestSchedule` are consumed by the OSS-511 bar at integration; until then the
section footer shows only the fallback text pointing at the Unsaved changes bar,
and this slice fails closed. The unsaved draft stays on screen after a refusal.
Only `SERVER_STATUS_STOPPED` is treated as stopped in the UI, and the backend
observation remains authoritative.

# Consequences

All existing staged windows (`next_restart`, `at_time`, `idle`), the reviewed
batch id/revision fence, discard and publication behavior stay as they were.
A client that posts an immediate environment update to Connect or the MCP
`update_server_config` tool while the instance is active gets the same refusal;
staging stays the working tool path. The section, footer and bar share one
eligibility decision rather than disabling configuration editing.
