---
type: Decision
title: Server configuration batch-read fencing
description: The Configuration screen applies only the newest staging-window read for the displayed panel and clears a previous panel's applied window on a switch.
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
generation. It applies its response only while it is both the newest read and
still the displayed server; a response that fails either check is ignored on
success and on failure. The newest accepted read is authoritative: it sets the
window from the batch (`AT_TIME` to a timestamp, `IDLE` to idle minutes,
anything else to next restart), resets idle minutes to the default when the
batch reports none, and clears the timestamp when the batch has no apply time.
So a closed or unspecified batch removes the window an earlier read reported.

A server-id change also resets the per-server window state before the new
server's read settles: window back to next restart, timestamp cleared, idle
minutes back to the default, and the open batch and its items cleared. Saving
starts a new read, and dropping or replacing the server prop leaves an older
read inert.

# Consequences

An operator's just-saved apply window survives a slower pre-save read. A read
for one server cannot paint another server's view, and the window applied for
the previous server is not shown, offered for staging, or reused as a saved
timestamp while the new server's read is still pending or after it returns a
closed batch. A closed read on the same server also returns the panel to the
default window instead of keeping the previously applied timestamp. The same
fence covers server changes and repeated discard/save reads, without changing
what is staged or when the server restarts. The saved-window, cross-server and
closed-batch regressions are covered with deferred responses in
`server-configuration.dom.test.ts`; this is component-level coverage, not
browser or live acceptance.
