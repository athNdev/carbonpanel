---
type: Decision
title: Loader build pins clear on a loader family change
description: A loader pin belongs to the loader family that produced it; changing the family clears an omitted pin, applies an explicit destination pin, and never restores a historical pin when switching back.
status: stable
owners: [oss-runtime]
code_refs:
  - internal/rpc/services/loader_version.go
  - internal/rpc/services/server.go
  - internal/rpc/services/server_runtime_admission.go
  - internal/db/staged_runtime.go
  - proto/carbonpanel/v1/server.proto
  - web/carbon-panel/src/lib/components/server-settings.svelte
  - web/carbon-panel/src/lib/features/servers/server-edit-intent.ts
  - web/carbon-panel/src/lib/features/servers/server-field-scheduling.ts
sources:
  - title: OSS-524
    resource: https://carbonpanel.atlassian.net/browse/OSS-524
  - title: Typed runtime patches in the one staged batch
    resource: staged-runtime-patch.md
  - title: Overview server-edit field intent
    resource: server-edit-field-intent.md
---
# Choice

A pinned loader build is bound to the loader family that accepts it. Every write
that changes `mod_loader` resolves the pin as one decision. An explicitly
supplied `loader_version` is validated against the destination loader: a
non-empty value replaces the pin, while an explicit empty value (or
`latest`/`none`) clears it. An omitted `loader_version` clears the stored pin
when the loader family actually changes; this is deterministic and needs no new
request field, so clients that changed loaders before this rule no longer carry
the old build forward. With an unchanged loader, an omitted pin still preserves
the stored value, so every other caller keeps the historical omitted behavior.

The same rule applies to an immediate `UpdateServer` that the owning node
confirms is stopped and to a typed `StageServerRuntimeUpdate` next-restart
batch. The staged payload records `loader_version: ""` with the old value in
`base_payload`, so publication and rollback use the normal compare-and-set path.
The database staging seam also makes the clear explicit for a direct caller.

Switching away and then back does not resurrect the old family's pin: the first
change cleared it, and the later change sees an empty stored pin. An explicit
destination pin is the only way to put a build back. A pin supplied for a
destination that cannot take one (for example Paper) is refused before any live
or staged write. The Overview loader control clears the pin on every family
change, so the form shows `Latest` and carries either that clear or a deliberate
replacement into the immediate save or typed schedule intent.

# Consequences

- A Fabric build can never silently become a Forge, NeoForge or Quilt build, and
  a switch to a pin-free loader drops the hidden pin.
- Historical saved pins do not reappear after a round trip through another
  loader, even when the operator changes their mind before saving.
- The existing stopped-server admission, batch window/revision fence, base-value
  compare and rollback rules are unchanged; only the omitted-pin meaning during
  a real family change is defined.
- An explicit unsupported pin still fails validation instead of being ignored.
