# OSS-448 slice 6: World View terrain Live toggle defaults on server state

## Defect

`NativeMapViewport` initialised `live = $state(true)` unconditionally, so a
stopped/unknown server still scheduled 60-second terrain rechecks. Plan intent
(`docs/plans/live-terrain-and-save-flow.md:209-210`) is a Live toggle that
defaults on when the server is running.

## Plan reference

- `docs/plans/live-terrain-and-save-flow.md:209-210` - Live toggle defaults on
  when the server is running; off behaves like today.
- Unresolved UX question kept open: `docs/plans/live-terrain-and-save-flow.md:420`
  (Live TTL default 60 s vs 120 s and whether the Live toggle defaults on while
  a server is running - needs a UX pass against real save cadences). This
  change keeps that policy open by gating the default on server state rather than
  changing the cadence.

## Change

- `web/carbon-panel/src/lib/components/worldview/NativeMapViewport.svelte`:
  added optional `serverRunning` prop (default `true`, backward compatible) and
  initialised `live = $state(serverRunning)`. Control and manual "Refresh
  terrain" button remain enabled.
- `web/carbon-panel/src/lib/components/worldview/WorldViewWorkspace.svelte`:
  derived `serverRunning` from workspace status (not stopped/unknown) and passed
  it at the `NativeMapViewport` mount site.
- `web/carbon-panel/test/fixtures/native-map-viewport-host.svelte`: threaded
  `initialServerRunning` through for tests.
- `web/carbon-panel/src/lib/components/worldview/NativeMapViewport.dom.test.ts`:
  added coverage for `serverRunning=false` (Live off), `serverRunning=true`,
  and default (Live on).

No freshness/refresh cadence, saved-age text, or backend/RPC changes.

## Commands and results

- `cd web/carbon-panel && bun run check` -> 0 errors, 0 warnings.
- `cd web/carbon-panel && bun test --conditions=browser --isolate src/lib/components/worldview/NativeMapViewport.dom.test.ts`
  -> 17 pass, 0 fail.
- `npx prettier --write` on touched files.

## Residual

- Manual-refresh-with-Live-off fetch coverage was not added as a stable
  component test (button does not render until visible tiles settle in the
  happy-dom harness); loader-level recheck behaviour is already covered by
  `native-map-loader.test.ts`.
- Actual Minecraft server status in `WorldViewWorkspace` is derived from the
  existing worldview status state (`stopped`/`unknown`); if a richer server
  status source is needed, revisit with the UX pass at plan line 420.

## Exact head

`69ca240fc88bdcc944e9c0fa4a11825eeafbf74a`

Verdict: PASS
Verdict reasons: NativeMapViewport.svelte and WorldViewWorkspace.svelte updated; svelte-check 0 errors/0 warnings; NativeMapViewport.dom.test.ts 17 pass/0 fail; prettier applied; head 69ca240fc88bdcc944e9c0fa4a11825eeafbf74a.
