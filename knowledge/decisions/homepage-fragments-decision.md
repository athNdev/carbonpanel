---
type: Decision
title: "Homepage UI fragments — Decision"
description: "The homepage reuses feature components consumed by the installed panel. It"
status: stable
owners: [oss-runtime]
sources:
  - title: Parent concept
    resource: homepage-fragments.md
---
# Decision

The homepage reuses feature components consumed by the installed panel. It
shows small server-control, Studio and scheduled-change examples rather than an
entire application shell. Each example has independent, labelled sample data
and in-memory actions; reset and reload restore the fixture.
Marketing link arrows use decorative SVGs rather than Unicode diagonal-arrow
characters so Safari cannot choose an emoji presentation for a control icon.
The scheduling example mirrors the current one-field settings flow. It edits a
single configuration value, view distance, from Unsaved changes through the
Schedule changes dialog to a Scheduled update card. The dialog offers only the
windows the scheduler publishes: next restart, after enough idle minutes, or at
a chosen local time. Review can change that window or remove the pending change
without touching the live fixture. Timing is explicitly simulated; the example
has no scheduler or connected server. Visitors explicitly simulate the restart,
the idle stretch or the chosen timestamp. Only the reviewed snapshot publishes
after that window; the result shows the applied before/after value and window.
Reset cancels pending work. This is a local demonstration of the scheduling
surface, not a claim that every panel action is automatically intercepted; it
does not model multi-item batches, provider requests or an automatic apply path.
Studio connects a twelve-entry sample catalog, six seeded mods, the shared mod
table with bulk actions, three inspectable override files and an export builder.
Sample dependency additions are idempotent; removing a library removes its
dependants, and exports reject missing dependencies after side filtering.
Sample updates respect pins. Changing a pack or export option invalidates the
previous result. The download is explicitly a JSON recipe with `playable: false`,
not a launcher archive or real mod binaries; no provider request is made.
The shared tab strip keeps the selected tab horizontally visible on resize or
programmatic selection without scrolling the surrounding page.

Demo cards use concise labels, grouped metrics and one primary action per state.
The pending schedule uses an explicit warning border inside the shadow root.
The pending card is read-only schedule metadata; applying uses a dedicated
progress view and the result a before/after diff. Scope notes live in the outer
caption. Action announcements remain accessible without visible narration bars.

Studio's dependency relationship and export exclusions remain visible as text;
color and motion are supplementary feedback. The sample server may publish a
state event across its shadow boundary to switch the decorative terrain entrance
light, including an unlit transition during restart. Studio and staging publish
allowlisted presentation phases for localized light and progress motifs. These
events carry no identities and never change another fixture's data or replace
text feedback. Reduced motion and forced colors remain usable without effects.

The dedicated Svelte build must not import application API clients, stores,
SvelteKit route modules or Monaco. Production wrappers continue to own auth,
requests and persistence. Never add a production auth bypass or a demo URL
parameter to make a homepage example run.

