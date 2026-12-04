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
`src/lib/public-demo/*` at build time and writes `web/carbon-panel/demo-build`.
The OSS-522 artifact workflow instead opts in with `CARBONPANEL_PUBLIC_DEMO=1`
and packages the ordinary `build` directory; both selectors are compile-time
and ordinary builds set neither. The ordinary build resolves the real
production modules and embeds only `web/carbon-panel/build`. There is no
runtime profile flag.

The aliases select the generated-Connect transport, synthetic session, demo
banner/reset, credential persistence, download URL and local socket adapter.
The session adapter also exposes `isPublicDemoSession()`; `/login` renders a
sign-in-disabled notice instead of credential, registration and recovery forms.

The demo transport registers generated service implementations on one shared
runtime model. Missing methods are Connect `Unimplemented`; no call delegates to
`fetch`. [Public demo runtime seams](public-demo-runtime-seams.md) owns the
non-RPC policies, canonical fixture IDs and typed-refusal rules.

# Alternatives

- A runtime `isDemo` flag would ship demo handlers and guards in the installed Panel.
- A per-request or hostname switch is not a build boundary.
- A service worker cannot cover the first load or the WebSocket handshake.

# Consequence

Demo adapters register through `getPublicDemoRuntime().registerService`,
`registerRestHandler` and `registerPublicDemoService/RestHandler`; their
properties are published on `globalThis.__CARBON_PUBLIC_DEMO__`. Fleet, settings
and content each ship a `register.ts` that exports `registerPublicDemoFleet`,
`registerPublicDemoSettings` or `registerPublicDemoContent`; the demo session
loads every matching module through a Vite glob. Every demo build must be
checked for ordinary-build demo absence and real browser rendering.

`scripts/web-build.sh` refuses and unsets `CARBONPANEL_BUILD_PROFILE=demo`, so
an inherited shell cannot compile demo modules into the embedded `build/`
output. `scripts/web-demo-build.sh` writes only `demo-build/` and fails the
build if output contains `node:test`, `node:assert` or `.test.ts` identifiers
(excluding Monaco's third-party TypeScript worker).
