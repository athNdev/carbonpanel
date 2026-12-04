---
type: Decision
title: Public demo runtime seams
description: Non-RPC guard policies, canonical fixture IDs and typed refusals keep the public demo navigable but unable to reach a real origin.
status: draft
owners: [oss-runtime]
code_refs:
  - web/carbon-panel/src/lib/public-demo
  - web/carbon-panel/src/lib/api/auth-persistence.ts
  - scripts/demo-gate/matrix.json
---

# Choice

Fetch, XHR, resources, sockets and beacons pass only same-origin static assets
and registered local REST routes. Paths are decoded and normalized before
reserved-prefix checks, so encoded, double-encoded, backslash and leading-`//`
variants of `/api` fail closed. Navigation allows same-origin UI routes but
blocks reserved prefixes, cross-origin targets and ambiguous encodings. Form
writes, actionless forms, `sendBeacon` and detached anchor clicks are recorded,
including submitter `formaction`/`formmethod`; the Navigation API cancels direct
`location.assign`/`replace` to reserved paths. Downloads use Blob URLs and the
session persists no credentials (`PERSIST_BROWSER_SESSION = false`).

The fixed banner publishes `--carbon-bottom-inset`; the shell reserves that band
so wizard actions stay pointer-reachable. Ordinary builds set no inset.

Fleet, settings and content share the OSS-516 canonical IDs
(`demo-server-vanilla|paper|modded`, `demo-node-local|edge`); boot handlers read
the registered fleet instead of a second seed. Settings resolve wizard-created
IDs through it, with `NEXT_RESTART` batches applied on fleet start/restart/
recreate while `AT_TIME`/`IDLE` stay staged and deleted servers fail closed.
Content bind/unbind recomputes every revision's `bound` projection, mod/datapack
installs read back, and journal-less operations return typed
`Unimplemented`/`valid:false`. The fleet adapter adds a deterministic Minecraft
catalog and one modpack preset so the wizard create is listed back.

Players registers only PlayerService reads against a deterministic directory
keyed by the canonical server IDs and fleet sample; mutations stay typed
`Unimplemented`.

See [Public demo Studio REST](public-demo-studio-rest.md) for pack list,
create/import read-back and disabled indexer/sync, and
[Public demo fleet honesty](public-demo-fleet-honesty.md) for metadata
`UpdateServer`, proxy reads and typed refusals.

# Alternatives

- A permissive policy and raw-pathname prefix checks let encoded paths look static.

# Consequence

The browser gate must serve the SPA fallback for UI routes, refuse reserved
prefixes and missing assets, and observe no unexpected network requests; dotted
last segments use in-app navigation because they look like assets.
