# World Library route and running-world map dialog

Research date: 3 December 2026.

## Scope

The `/library` route keeps saved, immutable revisions as the primary task and
treats worlds already running on servers as a secondary live inventory. A
running world opens the existing World View viewer in a large modal on
`/library`; it no longer sends the reader to the server instance.

## References consulted

- [Carbon data table usage](https://carbondesignsystem.com/components/data-table/usage/):
  table title and description, a toolbar for global controls, sorting in column
  headers, row hover for scanning, skeleton loading, inline row actions, and
  consistent toolbar/row sizing.
- [WAI-ARIA Dialog (Modal) Pattern](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/):
  accessible name, focus moved into the dialog, contained Tab/Shift+Tab,
  Escape to close, a visible close control, and focus returning to the
  invoking element when it still exists.
- [Carbon Panel design system](../../design-system/README.md) and its
  [research note](../../design-system/research.md): semantic tokens, icon-only
  controls need a name, tables must distinguish loading/empty/no-match/error,
  and dense tables may scroll inside a named region rather than hiding
  critical data.
- [ADR 0016](../../adr/0016-world-library-identity-and-binding.md): a library
  revision and a live binding are different authorities. A running server owns
  a private writable clone, so the map must identify the live level, not imply
  that the library revision itself is mounted.

## Route decisions

- **Hierarchy.** Saved revisions lead the page. At wide widths the live
  inventory is a bounded aside; below `xl` it stacks after the revisions table.
  The page header describes both jobs without giving the live inventory a
  competing primary action.
- **Scanning.** The revisions table uses semantic headers, header sorting for
  World / Revisions / Updated, row hover, monospace stable identifiers and
  tabular revision counts. Edition/family and the last update stay in the
  World cell when their own columns are hidden at narrow widths.
- **Compact controls.** Search, edition filtering, the result count and the
  clear action sit in the table toolbar. Loading uses skeletons; empty,
  no-match, partial-refresh and hard-error states are separate.
- **Live inventory.** Each row names the live level, server, edition, binding
  state and revision. Per-row map actions are labelled with the exact server
  and level. The refresh icon has the accessible name
  “Refresh running server worlds”.
- **Map dialog.** `View map` writes `?map=<world-key>` on `/library`, where the
  key is a `SERVER_LOCAL` reference carrying the exact server id and level
  name. The modal reuses `CarbonModal` and the existing `dialog` presentation
  of `WorldViewWorkspace`, so map permissions, loading, refusal, renderer and
  native-map states are unchanged. The invoker is passed as
  `restoreFocusTo`; Escape and the close button return focus there.
- **Closed means closed.** The workspace is only mounted while the modal is
  open. Its status watch, session renewal and preview fetch effects have
  cleanup; the page-owned store reset invalidates late responses. Closing the
  dialog therefore stops new polling and leaves no map workspace running.

## Verification boundary

Source and rendered-DOM tests cover the key encoding, live-state distinctions,
route contracts and dialog semantics. A browser pass at the exact review head
must cover desktop and narrow widths in light and dark themes, the map dialog's
open/close focus return, and the loading/refusal states available in the
review fixture. Fixture-only limits are named in the review receipt rather than
claimed as live renderer or Minecraft acceptance.
