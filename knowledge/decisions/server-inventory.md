---
type: Decision
title: Frontend server inventory ownership
description: Server reads, lifecycle requests and status presentation share generation guards and account-scoped state.
status: stable
owners: [oss-runtime]
code_refs:
  - web/carbon-panel/src/lib/features/servers
  - web/carbon-panel/src/lib/stores/servers.ts
  - web/carbon-panel/src/lib/stores/auth.ts
  - web/carbon-panel/src/lib/api/rpc-client.ts
  - web/carbon-panel/src/routes/+layout.svelte
  - web/carbon-panel/src/routes/+page.svelte
  - web/carbon-panel/src/routes/servers
  - scripts/manual-review/e2e/server-inventory-check.mjs
sources:
  - title: Inventory consolidation
    resource: https://carbonpanel.atlassian.net/browse/OSS-339
  - title: Server response construction
    resource: ../../internal/rpc/services/server.go
---

# Choice

One inventory owns hydration, list errors, in-flight read deduplication and
refresh subscriptions. Sequence fences protect newer observations; local
mutations invalidate older reads; removed IDs stay tombstoned until an
account reset; subscriptions share and release one timer. Login/logout clears
inventory and pending reads before another account can populate it. RPC
interception captures the auth session revision, so a delayed error from an
older account cannot log out or toast in a newer session; login/logout and
validation verify the session before changing account state; recovery
advances the revision before resetting identity. A list without hydration,
or one past the ListServers deadline, shows Retry rather than permanent
skeletons. ListServers is silent because the inventory owns its failure
surface; Unauthenticated still logs out and PermissionDenied still records
listAccessDenied. Retry supersedes an in-flight background refresh, so
recovery never waits on the hung poll. Views keep confirmation, copy and navigation.

ListServers and GetServer share cached metrics and one complete Server
conversion. A newer complete response is authoritative even when fields are
zero, false or empty; truthy merges would revive stale evidence. Older
completions cannot replace newer observations, a complete list establishes
absence and fences older detail reads, and deletion tombstones last until an
account reset. A future sparse response needs an explicit field contract.

Shared actions construct RPC payloads and own in-flight idempotency; delete,
keep-data and detach keep different flags, and export only creates a world
download. Recreate deduplicates because the backend has no request id. ERROR
is red and UNHEALTHY yellow. Detail separates runtime status from player
freshness: only a playable reading confirms the count, including zero; the
runtime card animates once per status change and stays static under reduced motion.

# Verification

Deferred-response tests exercise the same inventory/action interface as views.
The Chromium fixture mounts the real app routes through the generated RPC
transport with local JSON fixtures, including direct/empty/error/login/logout
and late response cases. CI installs the pinned browser into a job-owned cache;
local runs may explicitly select an existing executable without cache changes.
