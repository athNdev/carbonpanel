---
type: Decision
title: Public demo Studio REST
description: Studio serves deterministic local packwiz records and refuses unsupported provider actions instead of faking success.
status: draft
owners: [oss-runtime]
code_refs:
  - web/carbon-panel/src/lib/public-demo/studio
  - web/carbon-panel/src/routes/modpacks/studio
  - web/carbon-panel/src/lib/api/response-error.ts
---

# Choice

`/api/v1/packwiz/...` is a REST seam, not Connect, so Studio registers explicit
guard routes for pack list/create/import/read, override files, loader versions,
updates, refresh, migrate, raw `pack.toml`, export and deploy. A per-runtime
in-memory store seeds `sample` (the stable `/modpacks/studio/sample` deep link)
and `demo-studio-starter`; create and import return a record read back through
the same list/get routes. Reset rebuilds the seed and two runtimes never share a
map. Unknown ids return one demo sentence, and the route reads that body message
instead of rendering an `HTTP <status>` string.

No provider is contacted. The generated ModpackService reports deterministic
disabled indexer availability and refuses `SyncModpacks` with a typed
`FailedPrecondition`, so the page load stays quiet and sync cannot claim a
provider change. Export and deploy are explicit demo refusals, as are the
interactive mod and datapack actions (add/batch/update/delete, content
install/edit/remove, datapack upload and folder changes); each returns one
sentence and touches no model. Pack mutations never return success without a
read-back: deleting a missing override is a 404, and an applied migration
reports the stored post-update record.

# Alternatives

- Leaving these paths to the guard's 501 fallback rendered raw transport text on
  the Studio list, create/import and deep links.

# Consequence

New Studio REST actions need a fixture/model read-back and a demo-safe refusal
or mutation. Provider-backed sync, export archives and server deployment stay
unsupported in the browser-only demo.
