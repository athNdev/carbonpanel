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

The gate covers the user-initiated paths, but it is not yet universal. #762
gated `CreateModule`/`RecreateModule` and the `StartModule` stale/no-container
branches. OSS-477 extends the same `requireModuleSecurityGrant` /
`requireStoredModuleConfinement` checks to `UpdateModule`, to `RestartModule`,
and to the staged-module recreate applied from `StartServer`/`RestartServer`.
`RestartModule` stops the module and then calls `startModule`, which clears a
stale non-empty stored container ID whose container no longer exists and
provisions a new container from the template; an empty stored container ID does
not reach that branch (`stopModule` rejects it, `manager.go:747-748`). Because
`RecreateModule` and `RestartModule` both map to `modules/restart`
(`internal/rbac/mapping.go`), both entry points now require
`servers/manage_docker_privileged`. The staged path is preflighted read-only
across the open next-restart batch before `CommitNextRestartFiles` mutates live
files or module rows, and the post-mutation callback keeps its check as defense
in depth. The broad `UpdateModule` gate is deliberate and fail-closed: every
host-extension edit is gated, not only recreate-triggering ones, because
non-recreate fields such as `AutoStart`, `FollowServerLifecycle`, `Detached` and
`InitCommand` feed the still-ungated background auto-start, so a narrower gate
would reopen provisioning. `UpdateModule` maps to `modules/update`, not
`module_templates/update`, so no template-update grant is involved.

**Template edits.** `ModuleService.UpdateModuleTemplate`
(`internal/rpc/services/module.go`) applies the same decision to the template
itself, because a template edit is the indirect form of the provisioning
permission: the next container built from the template resolves the profile and
fields edited here. The handler resolves the stored and proposed template with
`docker.ModuleSecurityProfile` and calls `requireModuleSecurityException` when
the edit changes the resolved profile in either direction, or when a
digest-relevant field changes while the template resolves to `host-extension`.
The digest-relevant identity mirrors what the host-extension approval digest
binds: template id, resolved profile, `DockerImage`,
`metadata["security_cap_add"]`, `metadata["security_writable_root"]` and the
policy version. A profile change in either direction is gated: introducing the
exception widens the boundary and removing it narrows the boundary that existing
modules rebuild against. Name/description edits and every baseline-only edit,
including baseline `DockerImage` and metadata changes, remain available to a
caller holding only `module_templates/update`. The decision runs before
persistence, so a refusal leaves the stored template and its resolved profile
unchanged. This does not change module create/recreate behavior and does not
close the background provisioning gap below.

The remaining gap is background/system provisioning. The asynchronous
`UpdateModule` recreate runs under `context.Background()`, and scheduler apply,
dependency starts, reconciler restore and the `MODULE_EVENT_ACTION_START` hook
run without a request identity, so they cannot use the RPC permission check.
OSS-478 closes that gap with a persisted module-scoped approval marker rather
than a request-time enforcer call. A successful authorized user
create/update/stage/recreate of a host-extension module writes
`Module.HostExtensionApproval` (scope `host_extension_provision`, template id,
profile digest, actor id/name, timestamp). The digest includes the template id,
the resolved named profile and a policy version, so a template/profile change
invalidates the marker. The client-reachable RPC does not expose the column; it
is not stored in `metadata`, so a caller cannot forge it through module
metadata.

`module.EnforceHostExtensionProvisioning` is the background fail-closed gate.
The manager applies it before every create/recreate it drives, which covers
scheduler apply/publish, scheduled restart and deep-sleep apply, reconciler
`restoreMissingModuleContainer`, dependency starts and event-hook auto-start.
The scheduler also calls it before its module recreate callback. A missing,
malformed, stale or mismatched marker refuses the operation, writes a
`module.host_extension.provision_denied` activity row carrying module,
template, server and reason, and leaves a missing-container module stopped
without creating anything. The staged row and batch stay recoverable. A fresh
user grant from StartModule/RestartModule or the StartServer/RestartServer
staged recreate travels only in that request context; background contexts never
set it. Non-host-extension modules return from the gate unchanged.

OSS-480 slice 2 moves the background denial ahead of the mutation.
`module.CheckHostExtensionProvisioning` is the read-only form of the gate: it
resolves the same module and template, applies the same marker decision and
writes the same audited denial with module, template, server and reason, but it
does not change a module row. The background staged publish
(`staging.SweepWithModulePreflight`, whose check runs inside the journaled
`ApplyBatch` before `commitFiles` or `applyStagedModules`) and the scheduled
restart/deep-sleep path call it for every staged module recreate before any live
file, config or module row is written. The scheduled path passes the check into
`staging.CommitNextRestartFiles`, which runs it on the exact batch content it is
about to commit, after that load and before `commitFiles`/`applyStagedModules`,
so a module staged after an earlier batch read is decided as well. A denial
therefore leaves the files, config, module rows, staged rows and batch
untouched and recoverable without depending on the undo path. Approval leaves
the existing publish/restart behavior unchanged. The enforcing gate and its
stopped-status write remain in the manager and recreate callback as the last
defense. Non-host-extension modules pass both forms without a marker.

Startup calls `MigrateHostExtensionApprovals`. It writes exactly one
system-attributed legacy marker for an already-provisioned host-extension
module (a recorded container id) and provisions nothing. A module without
provisioning history needs a fresh explicit grant. An unresolved template is
left without a marker (fail closed) and reported. The legacy actor is
`system`/`legacy-migration`, and an existing marker is never overwritten.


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
baseline module reaches the manager without the elevated grant. OSS-477 adds
`TestRestartModuleRequiresHostExtensionPermission` (with the hardened-profile
control), `TestUpdateModuleDirectRecreateRequiresHostExtensionPermission`,
`TestUpdateModuleStageRequiresHostExtensionPermission`,
`TestUpdateModuleNonRecreateHostExtensionRequiresElevatedPermission`,
`TestServerStagedModulePreflightRunsBeforeCommit`,
`TestServerStagedModuleRecreateRequiresHostExtensionPermission` and
`TestNewServerServiceWiresModuleAuthorizerFailClosed`, plus
`TestPreflightStagedModulesChecksOnlyRecreatesBeforeMutation` and
`TestApplyStagedModulesUndoSurvivesCanceledRequest` in `internal/staging`.
OSS-478 adds `TestHostExtensionProvisioningRequiresMatchingMarker` and
`TestHostExtensionProvisioningRejectsStaleMarkerFields` for the marker
validation matrix, `TestMigrateHostExtensionApprovalsGrandfathersOnlyProvisionedModules`
and its fail-closed template case, the manager cases
`TestReconcileMissingHostExtensionContainerDeniedWithoutApproval`,
`TestReconcileMissingHostExtensionContainerRecreatesWithMatchingApproval`,
`TestRecreateHostExtensionDeniedWithoutApproval`,
`TestEventHookStartHostExtensionDeniedWithoutApproval` and
`TestReconcileMissingBaselineContainerNeedsNoApproval`, scheduler cases
`TestPublishStagedBatchDeniesHostExtensionWithoutApproval`,
`TestPublishStagedBatchAllowsHostExtensionWithMatchingApproval`,
`TestPublishStagedBatchBaselineNeedsNoApproval` and
`TestScheduledRestartStagedModuleDeniedWithoutApproval`, and the service
marker-write/denial tests in `module_host_extension_approval_test.go`.
OSS-480 slice 2 adds `TestStagedPublishDeniesHostExtensionBeforeMutation`,
`TestStagedPublishAllowsHostExtensionWithMatchingApproval`,
`TestStagedPublishBaselineModuleNeedsNoApproval`,
`TestScheduledRestartCommitNextRestartFilesUsesRealHostExtensionCheck` and the
extended `TestScheduledRestartStagedModuleDeniedWithoutApproval` in
`internal/scheduler/host_extension_approval_test.go`,
`TestCommitNextRestartFilesPreflightsExactBatchContent` in `internal/staging`,
plus `TestCheckHostExtensionProvisioningIsReadOnlyAndAudits` in
`internal/module/host_extension_approval_test.go`. The denial cases assert live
file bytes, the config row and the module row are unchanged, with staged rows
still staged and the batch open; the approved case asserts the same publication
is applied and reaches the publisher.
OSS-480 adds the template-edit coverage in
`internal/rpc/services/module_template_security_authz_test.go` against the real
Casbin enforcer:
`TestUpdateModuleTemplateIntroducesHostExtensionRequiresElevatedPermission`,
`TestUpdateModuleTemplateRemovesHostExtensionRequiresElevatedPermission`,
`TestUpdateModuleTemplateHostExtensionDigestEditRequiresElevatedPermission`
(image, capability set, writable root),
`TestUpdateModuleTemplatePresentationEditNeedsNoElevation`,
`TestUpdateModuleTemplateBaselineEditNeedsNoElevation`,
`TestModuleTemplateSecurityIdentityTracksDigestFields` and
`TestModuleTemplateSecurityIdentityFailsClosed`. The refusal cases assert the
stored template is unchanged; the granted cases assert the edited field is
persisted.
Limits: there is no test at the
`StartModule`/`RecreateModule` entry points for a module or template that fails
to load, and the staged Start/Restart success case is covered at the staging
layer rather than through a successful container recreation. The helper test
covers the enforcer-error and granted cases; the entry-point tests cover no
identity, no enforcer and denied.

Scope note: this remains an in-process, effective-config contract. The Docker
daemon still owns enforcement, and no live two-node or daemon-level
qualification is claimed here.
