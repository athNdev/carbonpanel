---
type: Decision
title: Public demo browser gate
description: A disposable gate owns the demo coverage matrix, same-origin static request allowlist and atomic baseline/artifact/public eligibility.
status: draft
owners: [oss-runtime]
code_refs: [scripts/demo-gate, scripts/review/browser.mjs]
sources:
  - title: Gate guide
    resource: ../../scripts/demo-gate/README.md
---
# Decision

The public demo's browser evidence is produced by `scripts/demo-gate`, separate
from the demo build and from the authenticated review profiles. It reuses the
pinned Playwright driver, serves an existing artifact from a loopback static
origin, and records requests, sockets and CSP refusals. It supplies no handlers
or fixture backend.

One allowlist module is shared by the disposable host and the browser capture:
same-origin navigations and declared static/data types pass; external origins,
native WebSockets, reserved backend prefixes, credentials, mutations and
extensionless fetches fail. The host hashes the artifact's inline SvelteKit
bootstrap scripts for its CSP rather than allowing `script-src 'unsafe-inline'`.
Seeded violation fixtures prove the gate rejects each class, so a green run is
not merely "no observations".

The coverage matrix is generated from the SvelteKit route tree and protobuf
contracts; regenerating it is the drift check. Routes carry a stable content
probe selector rather than copy text. `registrations.mjs` resolves the demo
adapters into the handlers they mount: `modeled` requires that registration,
`unavailable` requires its absence, and an explicit typed refusal is registered
and therefore modeled with evidence saying it refuses. Non-pending evidence
names a repo path and exact handler anchor; a missing path, wrong anchor or
stale registration fails. No checked-in method may remain `pending`.

Eligibility is atomic per stage. `baseline` needs only harness and matrix
evidence. `artifact` adds anonymous first visit, badge, every deep link with its
probe, write read-back, two independent visitors, reset, reserved-path refusal,
storage and responsive/theme checks. Every navigated route must finish with a
settled window of zero external requests and zero socket attempts, including
late font loads. Dynamic samples must resolve to seeded content, including an
opaque `w1.` world key; a guaranteed-invalid path is not evidence. Each visitor
is per-tab in-memory state, so a reload returns to the seed. `public` adds a
manifest digest match to the promoted head and zero pending methods. A missing,
failed or skipped check blocks the stage; there is no partial promotion.

# Alternatives

Embedding demo handlers would make the gate validate its own fixture. A
hand-maintained route/RPC list would drift silently. A live controller would make
the gate non-disposable and unable to run before the demo exists. A
service-worker-only check would miss first-load and native-socket attempts.

# Consequence

The demo build must expose a manifest, a visible demo badge, a reset control,
seeded start/stop actions and theme attributes; these are observable hooks, not
an implementation prescription. Publishing belongs to the artifact and promotion
workflow. Baseline evidence never substitutes for artifact or live acceptance.
