---
type: Decision
title: Public demo runtime seams
description: Non-RPC guard policies, canonical fixture IDs and typed refusals keep the public demo navigable but unable to reach a real origin.
status: draft
owners: [oss-runtime]
code_refs:
  - web/carbon-panel/src/lib/public-demo/guard.ts
  - web/carbon-panel/src/lib/public-demo/ids.ts
  - web/carbon-panel/src/lib/public-demo/boot.ts
  - web/carbon-panel/src/lib/public-demo/content
  - web/carbon-panel/src/lib/public-demo/fleet
  - web/carbon-panel/src/lib/public-demo/settings
  - web/carbon-panel/src/lib/api/auth-persistence.ts
  - scripts/demo-gate/matrix.json
---

# Choice

Guard seams have two policies. Fetch, XHR, resource elements, sockets and
beacons stay strict: only same-origin static assets and registered local REST
routes pass. Pathnames are decoded repeatedly and dot-normalized before
reserved-prefix checks, so `/%61pi/...`, double-encoded `/%2561pi/...` and
`//api` fail closed. Document navigation is separate: same-origin UI routes such
as `/servers` reach SvelteKit normally, while reserved prefixes, cross-origin
targets and ambiguous encodings are blocked. Native form writes, actionless
forms, `sendBeacon` and detached anchor clicks are classified and recorded; the
Navigation API cancels direct `location.assign`/`replace` to reserved paths.
Synthetic downloads resolve to a local Blob URL, not `/api/v1/download`.

The synthetic session never persists credentials: the demo build selects
`PERSIST_BROWSER_SESSION = false`, so login renewal, token setters and reset
cannot write `cp_session` or `auth_token`.

Fleet, settings and content share the OSS-516 canonical IDs
(`demo-server-vanilla|paper|modded`, `demo-node-local|edge`). Boot handlers read
the registered fleet when present instead of a second stale seed, and content
fixtures/tests use the same IDs. Content writes mutate the in-memory model:
bind/unbind changes bindings and revision flags, and mod/datapack installs are
readable back. Operations without a journal (world-operation recovery, provider
key validation) return typed `Unimplemented`/`valid:false` rather than success.
Task IDs and seeded executions are scoped per server so lookups cannot cross
servers. The demo map session points at the bundled
`/demo/maps/demo-world.svg` asset and uses a short real-time renewal window so
iframes render without a timeout-overflow reload loop.

# Alternatives

- Allowing all same-origin navigation in the fetch policy would make resource
  loads and XHR reach the SPA shell or a reserved endpoint.
- Prefix checks on the raw pathname let encoded reserved paths look like static
  `.json` assets; success without mutation makes a later read disagree.

# Consequence

The browser gate must serve the SPA fallback for UI routes, refuse reserved
prefixes and missing assets, and observe no unexpected network requests. The
matrix route sample for `/worlds/:server/:world` cannot use a real encoded
world key because the disposable host treats dotted last segments as assets;
the real iframe render is verified by in-app navigation from `/worlds`.
