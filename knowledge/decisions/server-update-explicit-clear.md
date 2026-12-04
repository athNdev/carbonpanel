---
type: Decision
title: Explicit clear presence for description and additional ports
description: UpdateServer distinguishes an omitted empty value from a deliberate clear with additive presence flags, and a last-port clear keeps its lease until recreation is authoritative.
status: draft
owners: [oss-runtime]
code_refs:
  - proto/carbonpanel/v1/server.proto
  - internal/rpc/services/server.go
  - internal/rpc/services/server_runtime_admission.go
  - internal/rpc/services/server_update_explicit_clear_test.go
  - web/carbon-panel/src/lib/features/servers/server-edit-intent.ts
  - web/carbon-panel/src/lib/components/server-settings-snapshot.ts
sources:
  - title: OSS-525
    resource: https://carbonpanel.atlassian.net/browse/OSS-525
  - title: Immediate save eligibility and partial actions
    resource: immediate-save-eligibility.md
---
# Choice

`UpdateServerRequest` keeps `description` and `additional_ports` wire-compatible
and adds `clear_description` and `clear_additional_ports`. Existing callers that
send an empty description or an empty list still mean "not supplied". A caller
that intends a clear sets the matching flag; combining a flag with a non-empty
value is refused before any write. This avoids changing scalar presence or
putting an update mask on every caller.

A description clear is metadata: it saves immediately on an active server and
never recreates the container. A last-additional-port clear is stopped-only and
therefore enters the same node-confirmed stop admission and recreation path as
other port changes.

# Consequences

- The Overview editor sends `clear_description` when the operator empties the
  description, and `clear_additional_ports` when the last port row is removed.
  A merely omitted or unchanged value sends neither flag.
- A last-port clear does not replace the old lease before recreation. The old
  bind stays reserved until the replacement container exists, so a preflight or
  recreation failure cannot release a port the restored container still
  publishes. The handler returns an error instead of claiming the clear saved.
- On failure the old lease is restored when the old container identity remains;
  if Docker already advanced to a replacement identity, the new lease set is
  left in place. A retry with the clear flag re-attempts the authoritative
  removal and only releases the lease after success.
- The clear flags are additive: MCP and other existing integrations keep their
  previous omitted-value behavior without adopting them.
