---
type: Decision
title: Module sidecar confinement parity
description: Module sidecars inherit the game-container HostConfig baseline; one named, permission-gated profile is the only relaxation.
status: stable
owners: [oss-runtime]
code_refs:
  - internal/docker/module.go
  - internal/rpc/services/module.go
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

UpdateModule gates every host-extension edit, not only recreate-triggering ones:
non-recreate fields (`AutoStart`, `FollowServerLifecycle`, `Detached`,
`InitCommand`) feed the still-ungated background auto-start paths, so a narrower
gate would reopen provisioning.

Template updates use the same seam: `UpdateModuleTemplate` resolves stored and
proposed profiles and requires `servers/manage_docker_privileged` when the
profile changes either direction or a digest-relevant field (template id,
profile, `DockerImage`, `security_cap_add`, `security_writable_root`, policy
version) changes on a host-extension template. Name/description and baseline-only
edits need only `module_templates/update`; refusal precedes the write.

StartServer/RestartServer decide the staged recreate before
`CommitNextRestartFiles` writes live files or module rows:
`staging.PreflightStagedModules` runs the same check for every module with
`NeedsRecreate`, so a denial never depends on the post-mutation undo. Background
dependency/reconcile provisioning still lacks a caller check (OSS-369).

# Alternatives

Leaving sidecars at `Privileged=false` alone lets a template inherit a weaker
isolation boundary than its game server. Silently auto-enabling privileged mode
hides the exception; an arbitrary metadata-driven HostConfig merge would turn a
UI/template edit into a host privilege grant without a permission check.

# Consequence

Effective-config tests must assert the resolved HostConfig after defaults and
overrides. New named profiles need an allowlist entry and the same RPC gate;
unknown names fall back to hardened. This is an in-process permission decision,
not a cross-process Docker daemon guarantee; the daemon still owns enforcement.
