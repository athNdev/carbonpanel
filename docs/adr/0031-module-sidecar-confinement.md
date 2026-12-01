# ADR 0031: Module sidecar confinement parity

Status: accepted; implemented, see 2026-12-01 update.

Game containers have a strong baseline: `CapDrop ALL`, only
CHOWN/SETGID/SETUID bootstrap capabilities, `no-new-privileges`, `PidsLimit
512`, read-only root filesystem with a bounded tmpfs, 0-swap memory limits and
loopback RCON publication. Operator overrides are permission-gated and the
effective post-override configuration is checked before creation
(`internal/docker/runtime_matrix_test.go`).

Module sidecars currently enforce only `Privileged=false` and confined bind
sources (`internal/docker/module.go`, `applyModuleConfinement`,
`ValidateModuleVolumeMounts`). Giving them the full game baseline immediately
would break operator host-extension modules that legitimately need additional
capabilities, and there is no explicit per-module exemption path yet.

Decision: do not silently change module confinement in this change. Keep the
existing refusal of `Privileged=true` and docker-socket binds, and treat
"module sidecars inherit the game baseline with a named, permission-gated
exception" as a follow-up that must land with its override contract and
effective-config tests. No qualification claim is made for module isolation
beyond what `internal/docker/module_privilege_test.go` already asserts.

## Update (2026-12-01)

The follow-up named above has landed. Module sidecars now inherit the
game-container baseline; this section records the implemented contract. The
historical decision text above is unchanged.

**Hardened baseline (default).** `applyModuleConfinement` in
`internal/docker/module.go` sets the confinement fields on the
`container.HostConfig` it is given; in production that is the freshly
constructed config used by `CreateModuleContainer`, after resource setup and
before create. It sets `Privileged=false`, `CapDrop=["ALL"]`, `PidsLimit` 512,
zero swap (`MemorySwap = Memory`), and a read-only root filesystem with a
bounded writable `/tmp` tmpfs (`rw,noexec,nosuid,size=64m`). Two details are
additive rather than replacing: `no-new-privileges:true` is appended to
`SecurityOpt` only when absent, and `ensureModuleTmpfs` only supplies `/tmp`
when it is absent. The guarantee therefore covers the config the production
call site constructs; it is not a general sanitizer of an arbitrary
pre-existing hostile `HostConfig`. `ModuleSecurityProfile` maps absent, blank
or unrecognised `metadata["security_profile"]` values to
`ModuleProfileHardened`, so the default fails closed.

**Only relaxation.** The named `host-extension` profile
(`ModuleProfileHostExtension`) is the sole exception. It may add capabilities
only from `allowedModuleExceptionCaps`, selected by `allowedModuleCapsFrom`
from the comma-separated `metadata["security_cap_add"]` key:
`CHOWN`, `DAC_OVERRIDE`, `SETGID`, `SETUID`, `NET_BIND_SERVICE`, `NET_RAW`,
`SYS_PTRACE` and `SYS_RESOURCE`. `SYS_ADMIN`, `NET_ADMIN` and a writable Docker
socket bind stay outside every builtin profile. The exception keeps
`Privileged=false`, `CapDrop ALL`, no-new-privileges, pids 512 and zero swap.
Its rootfs stays read-only unless the template sets
`metadata["security_writable_root"] = "true"`; its tmpfs stays bounded.

**Permission gate.** `ModuleService.CreateModule` calls
`requireModuleSecurityException` (`internal/rpc/services/module.go`) whenever
`docker.ModuleSecurityProfile(template) == docker.ModuleProfileHostExtension`.
The gate requires `servers/manage_docker_privileged`
(`rbac.ResourceServers` / `rbac.ActionManageDockerPrivileged`) and fails closed
with `permission_denied` on a missing identity, a missing enforcer, a denied
decision or an enforcer error.

After PR #762 the gate covers `CreateModule` and the `StartModule` and
`RecreateModule` RPC paths. `StartModule` provisions from the template when
`ContainerID` is empty, and when the stored container ID is stale the manager
clears it and recreates the container; both cases resolve the stored module's
template and re-apply the same `requireModuleSecurityException` check before
any manager mutation. `RecreateModule` re-applies the check before recreating
from the template. A missing identity, a missing enforcer, a denied decision or
an enforcer error, and a module or template that cannot be loaded, all fail
closed before mutation.

The gate is not yet universal. `RestartModule` in
`internal/rpc/services/module.go` is a residual path of its own: the RPC calls
`Manager.RestartModule` without `requireModuleConfinementException`, and the
manager (`internal/module/manager.go`) stops the module and then calls
`startModule`, which clears a stale non-empty stored container ID whose container
no longer exists and provisions a new container from the template. An empty
stored container ID does not reach that branch through `RestartModule`:
`stopModule` rejects it (`manager.go:747-748`), so the RPC returns before
`startModule`. `RecreateModule` and
`RestartModule` both map to `modules/restart`
(`internal/rbac/mapping.go`), so a role holding that action but not
`servers/manage_docker_privileged` can still reach a recreate through
`RestartModule` even though `RecreateModule` is now gated. The recreate
`UpdateModule` performs after a direct, non-staged edit, and the staged-module
recreate applied from `StartServer`/`RestartServer`, are also still ungated.
`UpdateModule` maps to `modules/update`, not `module_templates/update`, so no
template-update grant is involved.

The missing caller check does not have a single identity story. The
asynchronous `UpdateModule` recreate runs under `context.Background()`, and
scheduler, dependency and reconcile paths that run in the background also lack
a request identity; covering those needs an explicit grant or consent model
rather than the RPC permission check. By contrast, the staged-module recreate
reached from `StartServer`/`RestartServer` through `recreateStagedModule`, and
caller-triggered dependency starts under the request context, do carry an
identity but still do not re-check the profile. The
`MODULE_EVENT_ACTION_START` hook in `internal/module/hooks.go` is another
background provisioning path not covered by the lists above:
`ensureModuleStarted` creates a container from the template
when the stored container ID is empty, with no confinement gate, and for a
non-empty ID it delegates to `Manager.StartModule` (`hooks.go:200-205`), which
can itself recreate a stale container through the same `startModule` branch.
Whether that path is reachable depends on who can configure or trigger the hook
and on the module having no container; it is not claimed here as an independent
escalation.

The capability set remains bounded — `SYS_ADMIN`, `NET_ADMIN` and the Docker
socket stay outside the allowlist — but these are residual gaps tracked for an
OSS-369 follow-up, not closed by this ADR. The OSS-369 epic is not complete
while they remain, and backup-encryption key custody remains a separate
externally blocked item.

**Evidence.** Effective-config coverage lives in
`internal/docker/module_confinement_test.go`.
`TestModuleConfinementBaselineParity` applies hostile overrides and checks the
sidecar stays non-privileged, `CapDrop` contains `ALL` (it does not assert
exactly `["ALL"]`), no-new-privileges is present, the rootfs is read-only with
a `/tmp` tmpfs, pids are 512 and swap equals memory.
`TestModuleConfinementNamedException` checks that disallowed capabilities
(`SYS_ADMIN`, `NOT_A_CAP`) are absent from `CapAdd` and that the baseline
limits survive; it does not assert a positive allowed-capability grant, so
`NET_RAW` being in the fixture is not evidence by itself. Its writable-root
variant checks only that setting `metadata["security_writable_root"] = "true"`
makes the rootfs writable.
`TestModuleSecurityProfileIsNamedAndFailClosed` checks unknown and empty
profiles fall back to hardened and that the named profile is case-insensitive.
`TestNamedModuleSecurityProfileRequiresElevatedPermission` in
`internal/rpc/services/module_security_profile_authz_test.go` calls
`requireModuleSecurityException` directly over a five-case matrix (no
identity, no enforcer, denied, enforcer error, granted); it exercises the
helper, not the entry-point conditional that decides when to call it. The
entry-point tests in the same file cover the post-#762 claims:
`TestStartModuleWithoutContainerRequiresHostExtensionPermission` and
`TestStartModuleStaleContainerRequiresHostExtensionPermission` assert a
`permission_denied` refusal before a container is provisioned or the stale
stored ID is cleared, `TestRecreateModuleRequiresHostExtensionPermission`
asserts the same before the existing container is removed, and
`TestStartModuleStaleContainerHardenedProfileNeedsNoElevation` plus
`TestStartModuleWithoutContainerHardenedProfileNeedsNoElevation` show a
baseline module reaches the manager without the elevated grant. Limits: there
is no `RestartModule` authorization test, and no test at the
`StartModule`/`RecreateModule` entry points for a module or template that fails
to load. The helper test covers the enforcer-error and granted cases; the
entry-point tests cover no identity, no enforcer and denied.

Scope note: this remains an in-process, effective-config contract. The Docker
daemon still owns enforcement, and no live two-node or daemon-level
qualification is claimed here.
