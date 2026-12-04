---
type: Decision
title: Public demo build profile
description: The public demo is a separate compile-time build whose demo transport, session and socket adapters are selected by exact import aliases.
status: draft
owners: [oss-runtime]
code_refs:
  - web/carbon-panel/src/lib/public-demo
  - web/carbon-panel/src/lib/public-demo/fleet/register.ts
  - web/carbon-panel/src/lib/public-demo/settings/register.ts
  - web/carbon-panel/src/lib/public-demo/content/register.ts
  - web/carbon-panel/src/lib/api/panel-transport.ts
  - web/carbon-panel/src/lib/api/panel-session.ts
  - web/carbon-panel/src/lib/api/panel-demo-banner.svelte
  - web/carbon-panel/src/lib/stores/websocket-dependencies.ts
  - web/carbon-panel/sveltekit.config.js
  - scripts/web-demo-build.sh
  - scripts/web-build.sh
---

# Choice

`CARBONPANEL_BUILD_PROFILE=demo` rewrites four exact module specifiers to
`src/lib/public-demo/*` at build time and writes `web/carbon-panel/demo-build`.
The OSS-522 artifact workflow instead opts in with `CARBONPANEL_PUBLIC_DEMO=1`
and packages the ordinary `build` directory; both selectors are compile-time
and ordinary builds set neither. The ordinary build resolves the real
production modules and embeds only `web/carbon-panel/build`. There is no
runtime profile flag.

- `$lib/api/panel-transport` selects the generated-Connect router transport.
- `$lib/api/panel-session` seeds a synthetic in-memory session before layout
  auth guards and installs the non-RPC guards.
- `$lib/api/panel-demo-banner.svelte` selects the demo banner/reset surface.
- `$lib/stores/websocket-dependencies` selects the local frame adapter.

The demo transport registers generated service implementations on one shared
runtime model. Missing methods are Connect `Unimplemented`; no call delegates to
`fetch`. Unknown REST, XHR, beacon, EventSource, native WebSocket/WebTransport,
external navigation and resource URLs fail closed with a local response.

# Alternatives

- A runtime `isDemo` flag would ship demo handlers and guards in the installed
  Panel and could be flipped by a visitor.
- A per-request or hostname switch is not a build boundary and risks selecting
  the demo backend in production.
- A service worker cannot cover the first load or the WebSocket handshake.

# Consequence

Demo adapters register through `getPublicDemoRuntime().registerService`,
`registerRestHandler` and `registerPublicDemoService/RestHandler`; their
properties are published on `globalThis.__CARBON_PUBLIC_DEMO__`. Fleet, settings
and content each ship a `register.ts` that exports `registerPublicDemoFleet`,
`registerPublicDemoSettings` or `registerPublicDemoContent`; the demo session
loads every matching module through a Vite glob. Every demo build must be
checked for ordinary-build absence of demo fixtures and for real browser
rendering on the static artifact.
