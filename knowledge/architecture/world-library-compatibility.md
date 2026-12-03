---
type: Architecture
title: "World Library — Compatibility targets"
description: "Preview and bind derive target facts from the server, not the revision."
status: stable
owners: [oss-runtime]
code_refs: [internal/rpc/services/world.go, internal/worldlib/compat.go, internal/worldlib/binding.go]
sources:
  - title: Parent concept
    resource: world-library.md
---
# Compatibility targets

- Compatibility preview derives the target data version from an explicit
  `target_mc_version` when the caller supplies one; otherwise a server-scoped
  request uses the target server's Minecraft version. Bind always uses the
  target server's version. The revision's own `DataVersion` describes the
  source world and is never used as a target override, so a downgrade is
  reported and blocked instead of hidden.
- Server-scoped preview and bind inspect the configured level family, including
  split dimension siblings and in-family `DIM-1`/`DIM1` data. A version-only
  multi-family preview without a configured level stays unknown rather than
  guessing a family.
- Identity findings use the target server's online-mode configuration. An
  unset legacy value defaults to online mode, matching the server default.
- Creating a world from a configuration draft is Java-only. Preview reports a
  non-Java edition as a validation error, and creation refuses it explicitly
  instead of storing a Java archive under a contradictory edition label.
- A library entry's `revision_count` is computed from its retained immutable
  revision rows; the entry row does not cache it.
