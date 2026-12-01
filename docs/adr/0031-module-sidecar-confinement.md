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
`internal/docker/module.go` overwrites broadening fields on the effective
`container.HostConfig` after resource setup and before create:
`Privileged=false`, `CapDrop=["ALL"]`, `no-new-privileges:true` in
`SecurityOpt`, `PidsLimit` 512, zero swap (`MemorySwap = Memory`), and a
read-only root filesystem with a bounded writable `/tmp` tmpfs
(`rw,noexec,nosuid,size=64m`, applied by `ensureModuleTmpfs`).
`ModuleSecurityProfile` maps absent, blank or unrecognised
`metadata["security_profile"]` values to `ModuleProfileHardened`, so the
default fails closed.

**Only relaxation.** The named `host-extension` profile
(`ModuleProfileHostExtension`) is the sole exception. It may add capabilities
only from `allowedModuleExceptionCaps`, selected by `allowedModuleCapsFrom`:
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

**Evidence.** Effective-config coverage lives in
`internal/docker/module_confinement_test.go`:
`TestModuleConfinementBaselineParity` (the baseline survives hostile overrides),
`TestModuleConfinementNamedException` (only the named profile relaxes the
baseline, and only inside the capability allowlist) and
`TestModuleSecurityProfileIsNamedAndFailClosed` (unknown profiles fall back to
hardened). The RPC seam is covered by
`TestNamedModuleSecurityProfileRequiresElevatedPermission` in
`internal/rpc/services/module_security_profile_authz_test.go`.

Scope note: this remains an in-process, effective-config contract. The Docker
daemon still owns enforcement, and no live two-node or daemon-level
qualification is claimed here.
