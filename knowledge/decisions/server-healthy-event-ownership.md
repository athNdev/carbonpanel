---
type: Decision
title: SERVER_HEALTHY event ownership
description: The collector announces an ordinary boot health transition while the reconciler announces recovery from an observed unhealthy state.
status: stable
owners: [oss-runtime]
code_refs:
  - internal/metrics/collector.go
  - internal/reconciler/reconciler.go
  - internal/scheduler/scheduler.go
sources:
  - title: Healthy event semantics
    resource: https://carbonpanel.atlassian.net/browse/OSS-469
---

# Choice

`SERVER_HEALTHY` means a server passed its health check at the end of a
not-healthy -> healthy transition. It is not recovery-only: a normal boot from
starting or unhealthy to healthy emits it once, so health-check-triggered
scheduler tasks and module hooks run on boot.

Two writers split the cases without duplicating a recovery. The metrics
collector emits the ordinary transition, using a per-server `unhealthySeenAt`
set when the stored row reports Unhealthy, or when Docker reports Unhealthy
while the stored row is Running. It suppresses its event when that observation
is within `max(30s, 3*RCONInterval)`, because the reconciler will announce the
recovery when it clears the stored `Unhealthy` row. A Docker Unhealthy during
a Starting or Creating boot does not set the timestamp: the reconciler keeps
the boot status instead of writing Unhealthy and emits `SERVER_START`, not
`SERVER_HEALTHY`, when the boot completes, so that failed start-period probe
must not swallow the collector's ordinary-boot event. The reconciler remains
the only writer for the stored Unhealthy -> Running recovery and emits
`SERVER_HEALTHY` there.

The collector uses the `ListServers` row from the same tick; it does not read
the store per server again. First sighting while alive seeds both the player
baseline and `unhealthySeenAt` and emits nothing.

# Consequence

Do not remove the collector's ordinary-boot emission or make the event
recovery-only. A future change that has the collector also announce a recent
unhealthy recovery reintroduces the duplicate scheduler event this split
prevents.
