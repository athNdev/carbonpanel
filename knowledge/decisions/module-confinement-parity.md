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
`no-new-privileges:true`, 512 pids, zero swap (`MemorySwap == Memory`) and a
read-only rootfs with a bounded `/tmp` tmpfs on every module container after
resource setup and before create. A template may declare one named exception via
`metadata["security_profile"] = "host-extension"`: capabilities from a fixed
allowlist and, with an explicit flag, a writable rootfs; it keeps CapDrop ALL,
no-new-privileges, pids and zero-swap and never enables `Privileged` or mounts
the Docker socket. `ModuleService` grants it only to callers holding
`servers/manage_docker_privileged`, failing closed on missing identity,
enforcer or a denied decision. The same gate guards CreateModule, StartModule
and RestartModule (including stale-container recreate), RecreateModule,
UpdateModule and the staged StartServer/RestartServer recreate.

UpdateModule gates every host-extension edit, not only recreating ones: the
non-recreate fields feed background auto-start, so a narrower gate would reopen
provisioning. `UpdateModuleTemplate` requires the same grant when an edit
introduces the profile, changes it either direction, or changes a digest-relevant
field on a host-extension template; name/description and baseline-only edits need
only `module_templates/update`, and refusal precedes the write.

StartServer/RestartServer, background staged publish and scheduled restart
preflight every staged recreate before live files, config or module rows change,
so an approval denial never depends on the undo and the batch stays staged.

Background dependency/reconcile provisioning is closed by OSS-478: a
host-extension module may be provisioned or recreated from a system path only
when a persisted marker (scope `host_extension_provision`, template id, profile
digest, approving actor, timestamp) matches the current template/profile.
Missing, stale or malformed markers fail closed, write a
`module.host_extension.provision_denied` activity row with module/template/
server/reason, and create nothing; staged rows stay recoverable. A user grant
never travels into a background path.

# Alternatives

Leaving sidecars at `Privileged=false` alone inherits a weaker boundary than the
game server. A metadata-driven HostConfig merge would turn a template edit into a
host privilege grant without a permission check.

# Consequence

Effective-config tests must assert the resolved HostConfig after defaults and
overrides. New named profiles need an allowlist entry and the same RPC gate;
unknown names fall back to hardened. This is in-process; the daemon enforces it.
