---
type: Decision
title: Floating bar toast clearance
description: The toast viewport lifts above the floating save/undo bar at every width while the bar is mounted.
status: stable
owners: [oss-runtime]
code_refs:
  - web/carbon-panel/src/lib/components/carbon/CarbonFloatingActionBar.svelte
  - web/carbon-panel/src/lib/components/ui/sonner/sonner.svelte
  - web/carbon-panel/src/routes/servers/scheduling-ui.contract.test.ts
sources:
  - title: Frontend change
    resource: ../workflows/frontend-change.md
---
# Choice

While the floating save/undo bar is mounted it publishes its occupied height from
the viewport bottom as `--carbon-floating-bar-clearance` and marks the root with
`data-carbon-floating-bar-visible`. The toaster uses that clearance for both
Sonner offsets, `--offset-bottom` and `--mobile-offset-bottom`, at every width.
The bar is wider than a toast at desktop widths, so limiting the lift to a narrow
media query lets a toast cover the bar's Apply now edge. Without the bar the
marker and variable are removed, so the configured offsets apply unchanged.

# Consequence

The toast sits above the bar on narrow and wide viewports, and the bar's actions
stay hit-testable while a notification is visible. The contract test pins both
offset overrides and rejects a narrow-only media query for the clearance.
