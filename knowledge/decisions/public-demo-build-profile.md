---
type: Decision
title: Public demo build profile
description: The public demo is a separate compile-time build whose demo transport, session, download and socket adapters are selected by exact import aliases.
status: draft
owners: [oss-runtime]
code_refs:
  - web/carbon-panel/src/lib/public-demo
  - web/carbon-panel/src/lib/api/panel-transport.ts
  - web/carbon-panel/src/lib/api/panel-session.ts
  - web/carbon-panel/src/lib/api/panel-demo-banner.svelte
  - web/carbon-panel/src/lib/api/session-persistence.ts
  - web/carbon-panel/src/lib/api/download-url.ts
  - web/carbon-panel/src/lib/stores/websocket-dependencies.ts
  - web/carbon-panel/sveltekit.config.js
  - scripts/web-demo-build.sh
  - scripts/web-build.sh
---

# Choice

`CARBONPANEL_BUILD_PROFILE=demo` rewrites six exact module specifiers to
`src/lib/public-demo/*` and writes `web/carbon-panel/demo-build`. The OSS-522
workflow builds through `scripts/web-demo-build.sh` and packages that directory,
never the ordinary `build` output. The web configuration also accepts
`CARBONPANEL_PUBLIC_DEMO=1`, but that selector alone does not redirect the
adapter output, so publication avoids it. Ordinary builds embed only
`web/carbon-panel/build`; there is no runtime profile flag.

The aliases select the generated-Connect transport, synthetic session, demo
banner/reset, credential persistence, download URL and local socket adapter.

The demo transport registers generated service implementations on one shared
runtime model. Missing methods are Connect `Unimplemented`; no call delegates to
`fetch`. [Public demo runtime seams](public-demo-runtime-seams.md) owns the
non-RPC policies, canonical fixture IDs and typed-refusal rules.

# Alternatives

- A runtime `isDemo` flag would ship demo handlers and guards in the installed
  Panel and could be flipped by a visitor.
- A per-request or hostname switch is not a build boundary and can select the demo backend in production.
- A service worker cannot cover the first load or the WebSocket handshake.

# Consequence

Demo adapters register through `getPublicDemoRuntime().registerService`,
`registerRestHandler` and `registerPublicDemoService/RestHandler`; their
properties are published on `globalThis.__CARBON_PUBLIC_DEMO__`. Fleet, settings
and content each ship a `register.ts` exporting `registerPublicDemoFleet`,
`registerPublicDemoSettings` or `registerPublicDemoContent`; the demo session
loads every matching module through a Vite glob, and every demo build must be
checked for ordinary-build demo absence and real browser rendering.

`scripts/web-build.sh` refuses and unsets `CARBONPANEL_BUILD_PROFILE=demo`, so an
inherited shell cannot compile demo modules into `build/`; `scripts/web-demo-build.sh`
writes only `demo-build/` and fails if output contains `node:test`, `node:assert`
or `.test.ts` identifiers (excluding Monaco's TypeScript worker). An inherited
`CARBONPANEL_PUBLIC_DEMO=1` is not unset and selects demo aliases without
redirecting output; retiring it is a foundation-owner decision.
