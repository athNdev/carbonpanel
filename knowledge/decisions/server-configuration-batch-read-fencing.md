---
type: Decision
title: Server configuration batch-read fencing
description: The Configuration screen applies only the newest staging-window read, so a pre-save or stale-response cannot replace the window shown.
status: stable
owners: [oss-runtime]
code_refs:
  - web/carbon-panel/src/lib/components/server-configuration.svelte
  - web/carbon-panel/src/lib/components/server-configuration.dom.test.ts
sources:
  - title: Frontend resilience
    resource: https://carbonpanel.atlassian.net/browse/OSS-185
  - title: Staged updates
    resource: ../invariants/staged-updates.md
---

# Choice

The server Configuration screen reads the open update batch independently of
the configuration fields. Each read captures the requested server and a
generation, and applies its batch window, timestamp and idle minutes only while
it is both the newest read and still the displayed server. Saving starts a new
read, and dropping or replacing the server prop leaves an older read inert, so
neither a pre-save response nor a previous server's response can repaint the
window.

# Consequences

An operator's just-saved apply window survives a slower pre-save read, and a
window read for one server never paints another server's view, including while
the newer server's read is still pending or has failed. The same fence covers
server changes and repeated discard/save reads, without changing what is staged
or when the server restarts. The saved-window and cross-server regressions are
covered with deferred responses in `server-configuration.dom.test.ts`.
