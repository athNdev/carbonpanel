---
type: Decision
title: Module sidecar confinement parity
description: Module sidecars inherit the game-container HostConfig baseline; one named, permission-gated profile is the only relaxation.
status: stable
owners: [oss-runtime]
code_refs:
  - internal/docker/module.go
  - internal/rpc/services/module.go
  - internal/module/host_extension_approval.go
sources:
  - title: Contributor guide
    resource: ../../AGENTS.md
---
# Choice

`applyModuleConfinement` sets `Privileged=false`, `CapDrop ALL`,
`no-new-privileges:true`, a 512 pids limit, a zero-swap memory limit
(`MemorySwap == Memory`) and a read-only rootfs with a writable `/tmp` tmpfs on
every module container after resource setup and before create. A template may
declare exactly one named exception through
`metadata["security_profile"] = "host-extension"`. That profile may request
capabilities from a fixed allowlist and, with an explicit writable-root flag, a
writable rootfs; it still keeps CapDrop ALL, no-new-privileges, pids and
zero-swap, and never enables `Privileged` or mounts the Docker socket.
`ModuleService` grants the exception only to callers holding
`servers/manage_docker_privileged`; missing identity, missing enforcer, denied
decision or enforcer error all fail closed. The same gate guards CreateModule,
StartModule and RestartModule (including a stale stored container ID the
manager clears and recreates), RecreateModule, UpdateModule and the
staged-module recreate performed by StartServer/RestartServer.

UpdateModule gates every host-extension edit, not only recreating ones:
`AutoStart`, `FollowServerLifecycle`, `Detached` and `InitCommand` feed
background provisioning, so the breadth is deliberate and fail-closed.
StartServer/RestartServer preflight staged recreates before any live write via
`staging.PreflightStagedModules`, so a denial never depends on the undo.

Background dependency/reconcile provisioning is closed by OSS-478: a
host-extension module may be provisioned or recreated from a system path only
when a persisted marker matches the current template/profile. The marker records
scope `host_extension_provision`, template id, profile digest, approving actor
and timestamp. Missing, stale or malformed markers fail closed, write a
`module.host_extension.provision_denied` activity row with module/template/
server/reason, and create nothing; staged rows stay recoverable. A fresh user
grant travels only in that request context, never into a background path.
Startup grandfathers an already-provisioned host-extension module once with a
system-attributed legacy marker and provisions nothing.

# Alternatives

Leaving sidecars at `Privileged=false` alone inherits a weaker boundary than
the game server. A metadata-driven HostConfig merge would turn a template edit
into a host grant without a permission check.

# Consequence

Effective-config tests must assert the resolved HostConfig. New named profiles
need an allowlist entry and the same gate. This is in-process; the daemon still
owns enforcement.
