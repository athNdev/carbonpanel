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

The gate is not yet universal. Recreation triggered by `UpdateModule` /
staged-config and background dependency or reconcile provisioning still lack a
caller check; those contexts carry no user identity, so covering them needs an
explicit grant or consent model rather than the RPC permission check. A role
holding `module_templates/update` plus `modules/restart` but not
`servers/manage_docker_privileged` could therefore still reach those
provisioning paths and obtain the allowlisted capabilities. The capability set
remains bounded — `SYS_ADMIN`, `NET_ADMIN` and the Docker socket stay outside
the allowlist — but this is a residual gap tracked for an OSS-369 follow-up,
not closed by this ADR.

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
helper, not the `CreateModule` conditional that decides when to call it.

Scope note: this remains an in-process, effective-config contract. The Docker
daemon still owns enforcement, and no live two-node or daemon-level
qualification is claimed here.
