<!--
SPDX-License-Identifier: MPL-2.0
This Source Code Form is subject to the terms of the Mozilla Public
License, v. 2.0. If a copy of the MPL was not distributed with this
file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

# OSS-507: policy and schedule adapters for Tasks, Backups and Players

**Status:** design and acceptance slice, rechecked against the merged typed
runtime contract. No production adapter or generic apply was added by this
change; the Backup-policy implementation stopped at the contract seam because
the destination cannot be represented without a schema or journal change (see
§5.1).
**Reviewed heads:** design at
`3a0cedddd903b1a41059653df5fa28fc880bba76`; typed-contract recheck at
`d33cd2e5e9afc61b1b5119e954419bc963feedf2` (PR #839).
**Scope:** classify persistent definitions and policies in the Tasks, Backups
and Players tabs, separate them from immediate manual actions, and specify the
typed planner fields a later batch adapter would need.
**Out of scope:** live Docker/RPC/browser execution, a parallel scheduling UI, a
generic RPC replay payload, registry publication and the 8107 review instance.

## Question answered here

The owner clarification recorded with the 2.2.0 schedule-only server-settings
design requires one staged workflow for persistent instance settings, backed by an
explicit registry of typed setting operations and per-domain planners. It also
requires Tasks, Backups and Players to be examined independently by OSS-507.
This page answers:

- which authoring surfaces in those tabs are persistent definitions or policies;
- which controls are immediate, one-off or destructive actions;
- which of them can join the existing update batch without inventing a second
  scheduling authority; and
- what a typed planner must carry if one is later made eligible.

The answer is **none of the three domains is safe to add to the existing batch
as a narrow adapter yet**. The reason is structural, not a missing UI toggle:
the batch owns `ServerConfig` rows and staged bytes applied at a restart/time/
idle window, while these domains own scheduler definitions, backup archives and
live game access commands. The concrete dependency is OSS-510's typed admission
and publication plus item-level versioning; OSS-508 supplies the recoverable
outcome contract.

## Evidence at this head

| Concern | Checked-in source |
| --- | --- |
| Batch identity, one window, item kinds | `internal/db/models.go` (`ServerUpdateBatch`, `StagedConfigChange`, `StagedContentChange`), `internal/db/staged_content.go` (`ensureOpenBatch`, `requireBatchAdmission`) |
| Batch apply and compensation | `internal/staging/apply.go`, `internal/staging/window.go`, `internal/staging/recovery.go` |
| Task definition, status, schedule and dispatch | `internal/db/models.go` (`ScheduledTask`), `proto/carbonpanel/v1/task.proto`, `internal/rpc/services/task.go`, `internal/scheduler/scheduler.go` |
| Backup policy and manual runner | `internal/scheduler/backup.go` (`BackupTaskConfig`, `executeBackupTask`, `RunManualBackup`), `internal/rpc/services/backup.go` |
| Backup controls | `web/carbon-panel/src/lib/components/server-backups.svelte` |
| Player access and moderation | `internal/rpc/services/player.go`, `internal/db/player.go`, `proto/carbonpanel/v1/player.proto`, `internal/playeradapters` |
| Player controls | `web/carbon-panel/src/lib/features/players`, `web/carbon-panel/src/lib/components/server-players.svelte` |
| Domain permissions | `internal/rbac/resources.go`, `internal/rbac/mapping.go` |
| Prior cross-tab inventory | [Schedulable operations matrix](../research/schedulable-operations-matrix.md) |

## 1. The existing batch is not a generic scheduler

The one open update batch is deliberately narrow:

- its item kinds are `config`, `mod`, `datapack`, `file`, `modpack` and
  `module`;
- its windows are `next_restart`, `at_time` and `idle`; a legacy cron row is a
  refusal/cleanup case, not the normal path;
- staging writes a `StagedConfigChange` diff or content/module rows, never a
  live config, mods/datapacks/world byte or container mutation;
- publication applies those rows, performs at most the one planned
  restart/recreate and restores files/config on a definite failure. An
  uncertain Docker outcome retains the batch, undo snapshot and journal lock.

That contract is correct for settings that are owned by the panel and become
effective when the instance restarts. It is not a generic "run this RPC later"
queue. Adding a task definition, a backup retention value or a player command
as a new row kind would create a second schedule, a second source of truth or an
unbounded external side effect inside the same publisher.

## 2. Definitions, policies and immediate actions

| Tab | Persistent definition or policy | Immediate / one-off action | Can it join the update batch safely? |
| --- | --- | --- | --- |
| Tasks | `ScheduledTask`: name, type, schedule (`cron`, `interval`, `once`, `event`), timezone, `config`, enabled/paused/disabled, chain fields. This row is both the definition and its own schedule. | `TriggerTask` runs the same executor now; `CancelExecution` cancels an in-flight execution; create/update/toggle/delete edit the definition itself. | **No.** The task already has scheduling authority. A batch item would either duplicate cron/interval/event semantics or defer a definition edit to an unrelated restart/time/idle window. |
| Backups | Backup task `config`: backup name, paths, compression, `retention_days`, `min_backups`, `max_backups`, excludes and `stop_for_backup`. Retention is enforced by the backup runner, not by a restart. | Back up now, restore, delete and lock/unlock a backup record. Restore stops/swaps the world and is journaled; delete removes remote then local bytes; lock is a DB flag. | **No.** Policy edits belong to the task definition and affect future backup runs. Manual backup/restore/delete are not settings and have no restart-time destination. |
| Players | No panel-owned desired-state policy row. `PlayerAccessState` is an *observed* snapshot, explicitly not a source of truth. Actual allowlist/op/ban state is owned by the game server and its files/commands. Optional `ServerConfig` fields (`enableWhitelist`, `whitelist`, `ops`) are a separate Configuration concern, not the Players tab. | Kick, ban, pardon, op/deop, allowlist add/remove, bulk action, undo, skin refresh. These run through a negotiated adapter and are bound to one identity, server and capability. | **No.** The destination is a live command/file write, the base value is observed rather than durable, and compensation is an explicit inverse action, not a batch rollback. |

### 2.1 Tasks are already schedulable; that is not the batch

`ScheduledTask` stores the schedule, the executor type and the per-type JSON
config in one row. `CreateTask`/`UpdateTask` validate the schedule and config,
`ToggleTask` changes status, and `TriggerTask` runs the same executor
immediately. A task is executed by the scheduler's due/claim path, not by the
staged publisher.

Coverage at this head is eight task types in the Tasks dialog
(`command`, `backup`, `restart`, `start`, `stop`, `script`, `webhook`,
`modpack_update`); `chunky_pregen` exists in the backend/MCP catalog without a
typed dialog entry. That parity gap belongs to OSS-505, not to a batch adapter.

### 2.2 Backups split into a task policy and manual data operations

`BackupTaskConfig` is embedded in a backup task's `config`. Retention pruning
runs after a successful archive and protects the last verified copy; it is not
a container setting. The manual `CreateBackup` path calls the same
`runBackupArchive` through `RunManualBackup`, while restore/delete/lock are
separate data operations with their own authorization and failure rules.

The Backups tab exposes only manual actions. The durable backup policy is edited
through the task editor. Folding either into the update batch would make a
restart decide whether retention changes or a restore happens, which is the
wrong trigger and the wrong compensation model.

### 2.3 Players are live access actions, not instance settings

`PlayerService` negotiates a player source (management protocol, RCON or exec)
and runs one typed mutation through `runAction`. It persists intent in
`PlayerModerationAction` before the external call, records a prior value and an
undo token only where a reversible inverse exists, and leaves an uncertain
outcome executing. Kick is deliberately not reversible. A manual allowlist add
is refused when no effective Java adapter can perform it; a Bedrock add is
refused rather than silently falling back.

`PlayerAccessState` records what the panel observed. Its own comment says it is
"not a source of truth for gameplay". A batch planner would need a durable
desired-state row, an observed-base comparison and an adapter contract for the
destination edition. None of that exists, and a `server_config` grant must
never authorize it.

## 3. Typed planner contract for any later adapter

This is a specification, not an implemented registry. The point is to prevent a
future adapter from replaying arbitrary RPC names or JSON payloads.

Every planner must declare all of the following before admission:

| Field | Requirement |
| --- | --- |
| `ID` | Stable typed identity (for example `tasks.definition.update`), never a procedure name supplied by a client. |
| Destination | Exact class and key: config row, staged bytes, task definition row, backup record/archive, or live access command. Include the expected current value/revision. |
| Domain permission | The `resource/action` that owns the mutation, plus its object scope. Runtime/access items additionally require their own runtime/access grant; a config or shared-batch grant alone is insufficient. Re-check at apply, not only stage. |
| Restart class | `none`, `container-recreate` or `server-restart`. A planner that does not need a restart must not request one; one that does must use the canonical lifecycle plan. |
| Windows | Only the windows whose destination semantics are implemented. A task/backup/player planner may declare `none` rather than pretending a restart window fits. |
| Concurrency keys | Stable keys claimed transactionally with the batch identity and server operation lease, for example `server:<id>:batch`, `task:<id>`, `backup:<record-id>`, `player:<identity-key>:allowlist`. Two keys for one target are never applied in parallel. |
| Compensation | A definite failure restores only this planner's destination from its recorded base. An uncertain external side effect is retained and reconciled; it is never blindly retried or rolled back. A planner with no safe inverse declares refusal rather than an empty rollback. |
| Item identity | Immutable item id plus an item-level value hash/revision in addition to the batch window revision. The current batch revision only changes on window edits; it does not protect a reviewed item value from concurrent replacement. |
| Review summary | One bounded, user-readable line and the owning domain. No raw JSON or arbitrary command text. |

Admission must also refuse an incompatible existing batch or window with a
reason and a link to Review schedule. It must never retarget a batch, discard a
batch or hide partial success. A retry uses a verified fresh receipt; a stale
one is surfaced as a conflict.

## 4. Per-domain planner specification

### 4.1 Task definition planner (future; currently out of batch scope)

- **Destination state:** `scheduled_tasks` row keyed by `id`, including the
  schedule tuple and config; the scheduler's due/claim and `next_run`.
- **Domain permission:** `tasks/create`, `tasks/update` or `tasks/delete` with
  the server or task object scope. Triggering remains `tasks/update`.
- **Concurrency keys:** `task:<id>` for the definition and the scheduler's
  due-slot claim; `server:<id>` for chain parent/child changes. An edit must
  not race a due run that already claimed the old definition.
- **Compensation:** update restores the previous row snapshot; create removes
  the created row on a definite failure; delete has no automatic undo and must
  be confirmed. A due execution is not rolled back.
- **Verdict:** keep the existing task editor and scheduler. Do not batch it. If
  revision fencing is desired, add it to `TaskService` independently of the
  batch (task-due claim plus current row), not as a staged item.

### 4.2 Backup policy planner (future; currently out of batch scope)

- **Destination state:** the backup task's `config` fields for retention and
  archive behavior; a manual run's `backup_records` row, local archive and
  optional remote object; the server lifecycle transition for backup/restore.
- **Domain permission:** `tasks/update` for the task config, `backups/create`
  for a manual archive, `backups/update` for restore/lock and `backups/delete`
  for deletion, always scoped to the owning server. A config grant does not
  authorize backup data.
- **Concurrency keys:** `task:<id>` plus the retention/prune run;
  `backup:<record-id>` plus archive path/remote key; the server lifecycle
  transition for a backup or restore, including the world-bind refusal.
- **Compensation:** policy edit restores the prior config snapshot; a backup
  run has no generic undo but is journaled and its record is retained; restore
  has no automatic undo and must keep its journaled recovery path; delete is
  irreversible after a confirmed remote delete, so it must not be a staged
  rollback item.
- **Verdict:** keep retention in the task definition and manual operations in
  the Backups tab. Any later policy editor needs a revision fence against the
  prune run, not a batch window.

### 4.3 Player access-policy planner (blocked; not eligible)

- **Destination state:** a new durable desired-access row plus the observed
  `PlayerAccessState` snapshot and the negotiated adapter's live files/commands.
  The panel DB must not claim the observed snapshot is authoritative.
- **Domain permission:** `players/access:write` for allowlist changes,
  `players/moderate` for kick/ban/pardon, `players/moderate:op` for operator
  changes and `players/bulk` for bulk actions, scoped to the server. The planner
  must also re-check the effective adapter capability at apply; a missing or
  non-Java adapter refuses the item with an actionable reason.
- **Concurrency keys:** `player:<identity-key>:<access-kind>` and
  `server:<id>:player-actions`, plus the idempotent request journal. The player
  journal is intentionally independent of the lifecycle lock.
- **Compensation:** only reversible actions with a recorded prior value and
  unused undo token (allowlist, op/deop, ban/pardon) may compensate; kick cannot.
  If the external outcome is uncertain, keep the journal executing and require
  reconciliation. An access add before first join must not invent a UUID/name.
- **Verdict:** not eligible until a desired-state store, adapter capability
  contract, observed-base comparison and per-target fencing exist. Do not expose
  Schedule/Add on the Players tab in the meantime.

## 5. Why no narrow independent code slice was added

A narrow slice is only acceptable when it fits the existing batch and preserves
these semantics. In these three domains every candidate fails at least one:

- A task definition already owns a schedule, so a batch item is a second
  scheduler and has no restart destination.
- Backup retention affects the next backup run; a restart-time batch is the
  wrong trigger, and restore/delete cannot be rolled back as a batch.
- Player access needs a live adapter and an observed base; the batch publisher
  cannot perform it without a new destination kind and a new compensation
  contract.
- The batch revision only fences window edits, not an individual item value.
  Any new item would first need OSS-510's item-level identity.

Adding a new `StagedContentChange.Kind` or a switch branch in
`internal/staging/apply.go` for any of these would be the speculative generic
apply this work explicitly avoids. The design above is therefore the deliverable,
with the dependencies named next.

### 5.1 Recheck against the merged typed runtime contract (PR #839)

The merged contract at `d33cd2e5e9afc61b1b5119e954419bc963feedf2` is a typed
*Server runtime* patch, not a generic item registry:

- `StagedRuntimeChange.Payload` is validated by `ValidateRuntimePatch`, which
  accepts only `name`, `mc_version`, `mod_loader`, `loader_version` and
  `docker_image` (`internal/db/models.go`, `internal/db/staged_runtime.go`).
- Staging reads its base from `RuntimePatchFromServer(*Server)`, and
  `ApplyStagedRuntimeChange` writes the `Server` row and mirrors `version`/`type`
  into `ServerConfig`. It has no task-config destination.
- A Backup policy is `BackupTaskConfig` inside `ScheduledTask.Config`
  (`internal/db/models.go`, `internal/scheduler/backup.go`). It is neither a
  `Server` column nor a `ServerConfig` key.
- `StagedConfigChange` is also ServerConfig-specific: `validateStagedConfigFields`
  rejects unknown keys, and `ApplyStagedConfigChange` merges into
  `ServerConfig`. `StagedContentChange` admits only mod, datapack, file, modpack
  and module rows.
- The batch journal and projection enumerate exactly config, content and runtime
  rows (`batchItems`, `DiscardBatchItemExpecting`, `discardUpdateBatchStateTx`,
  `undoApply`). A policy item would be invisible to read/discard and absent from
  the existing inverse.

Not being representable is only the first blocker. Even if a policy payload were
forced into a runtime row, the remaining semantics would still be wrong:

| Required field | Current batch | Backup policy reality |
| --- | --- | --- |
| Destination | `Server` row / `ServerConfig` | `scheduled_tasks.config`, scoped by `task_id` |
| Domain permission | `server_config` for the batch; `servers/update` for runtime items | `tasks/update` for the task and its policy |
| Concurrency key | `server:<id>` batch plus `apply-batch`/`discard-update-batch` journal | `task:<id>` fenced against the due claim and retention prune |
| Trigger | next restart/time/idle | next backup run; a restart does not publish retention |
| Compensation | restore config/content/runtime from batch snapshots | restore the previous task-config snapshot; no task-config revert exists |

Therefore the exact blocker is: **there is no typed destination or journal row
for `ScheduledTask.Config` and no task-scoped apply/revert path.** Representing
it would require either a new staged-row kind/discriminator plus task-config
apply, revert, read, discard and authorization branches, or a new journal that
owns `task:<id>`. Both are schema/journal changes and out of this pass. Forcing
`retention_days` through `ValidateRuntimePatch` or the ServerConfig whitelist
would produce a half-apply that cannot stage, read, apply, discard or roll back
correctly, so no production adapter was added.

The seam is covered by focused store tests in
`internal/db/backup_policy_boundary_test.go`: the runtime contract refuses a
policy field before creating a batch, a direct backup-task policy edit stays
immediate with no staged rows, and a policy patch cannot join an existing typed
runtime batch or change its revision.

## 6. Linked slices and concrete dependencies

| Dependency | What it must provide | Why OSS-507 needs it |
| --- | --- | --- |
| **OSS-510** typed admission and publication | Stable planner registry keyed by typed ID; no client-supplied RPC/payload replay; item-level value hash/revision; destination-specific apply and compensation; domain authorization at stage and apply; definite/uncertain outcome typing. | Without it, a new task/backup/player item would have to bypass the current config/content model or add another switch branch in the publisher. |
| **OSS-508** recoverable outcome | One terminal/uncertain result linked to the journal, no blind retry, visible next action, recovery UI. | Task, backup and player mutations each have their own journal; the batch must not claim a safe rollback for an external side effect. |
| **OSS-505** task-type parity | Typed `chunky_pregen` config and Tasks-dialog exposure; catalog matches `Scheduler.runTaskType`. | Definition coverage must be complete before any task adapter is considered. |
| **OSS-506** truthful windows | World `idle`/`next_restart` must mean what they say. | A shared window policy cannot be reused if another domain still accepts a window it does not implement. |
| **OSS-511** editor integration | One eligibility decision and shared review/discard surface. | The Tasks/Backups/Players tabs must not grow a parallel schedule dialog. |

## 7. Acceptance slice

### 7.1 Repository checks available now (no new behavior)

- Tasks, Backups and Players mutating procedures do not create a
  `ServerUpdateBatch`, `StagedConfigChange` or `StagedContentChange` row. The
  Backup half is now covered by `internal/db/backup_policy_boundary_test.go`;
  Tasks and Players remain a service/store seam check.
- The Tasks dialog offers only the backed types and never a batch
  Schedule/Add control. The Backups tab keeps `Back up now`, restore, delete and
  lock. The Players tab keeps only the typed access/moderation actions.
- RBAC mapping keeps the domain permissions: `tasks/*`, `backups/*`,
  `players/access:write`, `players/moderate`, `players/moderate:op`,
  `players/bulk`. A `server_config` grant alone cannot authorize any of them.
- Existing focused suites pass on the exact head (see Verification).

### 7.2 Future acceptance, gated on a typed policy destination

For Backups none of this is reachable today: §5.1 records that the merged batch
contract has no `ScheduledTask.Config` destination, so the policy remains on the
immediate task editor.

- Stage an eligible policy item through its typed planner; the batch read shows
  one bounded summary and the correct domain. Review/remove/reschedule checks
  the item's value revision, not only the batch window revision.
- A stale item or a changed destination value refuses at stage and at apply with
  a fresh-read instruction; the reviewed value is never retargeted.
- A lower-permission caller is refused before any write. A config-only grant is
  insufficient for a runtime/access item.
- Apply on a stopped, running, paused and deep-sleep instance follows the
  canonical lifecycle plan; a planner that declares `none` never causes a
  restart. A definite failure restores its destination; an uncertain external
  outcome retains the journal/lock and displays reconciliation.
- A failed publish or recovery does not delete a backup archive, restore a world
  or replay a player command. A retry with the same receipt is idempotent; a new
  receipt requires a fresh observed base.

### 7.3 Domain-specific acceptance if a later issue makes one eligible

- **Tasks:** edit a task while a due run is being claimed; the stale edit is
  refused or the claim is fenced, and the operator sees the current definition.
- **Backups:** change retention while a prune is running; the policy revision
  resolves deterministically and the last verified copy survives.
- **Players:** add/remove an allowlist entry or op while the server is online,
  offline or adapter-unavailable; the result is identity-bound, permission
  checked, journaled and reversed only by its explicit inverse. No UUID or name
  is guessed.

## 8. Refusals this design preserves

- No generic apply endpoint, no "run this RPC" payload and no arbitrary JSON
  staging.
- No second Schedule/Add surface in Tasks, Backups or Players.
- No dependency on cached `server.status` for eligibility; lifecycle evidence
  stays authoritative.
- No batch item for restore, delete, migration, world bind or any destructive
  data operation.
- No claim that the observed `PlayerAccessState` is a policy source.
- No publication, deployment or change to the 8107 review instance.

## 9. Verification

Read-only source inspection at `3a0cedddd903b1a41059653df5fa28fc880bba76`
and the typed-contract recheck at
`d33cd2e5e9afc61b1b5119e954419bc963feedf2`; no live Docker/RPC/browser run and
no hosted CI wait.

Design-time checks:

```text
go test ./internal/rpc/services -run 'Test(Task|Backup|Player|Staged|Config|UpdateBatch|StageContent|Discard)' -count=1
ok  github.com/athNdev/carbon-panel/internal/rpc/services  3.737s

go test ./internal/scheduler ./internal/rbac ./internal/db ./internal/staging -count=1
ok  github.com/athNdev/carbon-panel/internal/scheduler  31.642s
ok  github.com/athNdev/carbon-panel/internal/rbac        0.957s
ok  github.com/athNdev/carbon-panel/internal/db         11.599s
ok  github.com/athNdev/carbon-panel/internal/staging     6.218s
```

Recheck after rebasing onto PR #839 (new seam tests and the existing runtime
suites):

```text
go test ./internal/db -count=1
ok  github.com/athNdev/carbon-panel/internal/db          16.328s

go test ./internal/staging -run 'Runtime|Staged' -count=1
ok  github.com/athNdev/carbon-panel/internal/staging      4.194s

go test ./internal/rpc/services -run 'StageServerRuntimeUpdate|UpdateBatch|RuntimeBatch|AppliedRuntime' -count=1
ok  github.com/athNdev/carbon-panel/internal/rpc/services 3.833s

go vet ./internal/db ./internal/staging ./internal/rpc/services
# no output

go run ./cmd/knowledge-lint -root . -fix   # wrote decisions/index.md
go run ./cmd/knowledge-lint -root .        # 40/40 queries, indexes current
```

The full `./internal/rpc/services` package run also hit
`TestCreateServerAllowsModrinthProjectWithServerSupport` failing on a local
host port `25585/tcp is already in use` conflict. The test is not related to
this page and fails again when run alone; it is an environment/listener
collision, not a code result. No code behavior changed in this slice.

The design intentionally makes no runtime claim. A future adapter must repeat
the exact-head checks plus browser evidence for the affected route and both
themes, and must not treat fixture-only tests as live acceptance.
