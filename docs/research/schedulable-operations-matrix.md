<!--
SPDX-License-Identifier: MPL-2.0
This Source Code Form is subject to the terms of the Mozilla Public
License, v. 2.0. If a copy of the MPL was not distributed with this
file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

# Schedulable operations across server tabs

**Research date:** 2026-12-04. **Status:** after-Stable discovery only. No
implementation, deployment, secret access, GitHub write or Jira write. Branch
read: `codex/oss504-scheduling-inventory` at
`388ca544c445cdb0dc9aedee3a893f7e3940255e` (the checkout's main-based HEAD).
The Stable scheduling-flow branch (`codex/stable-220-scheduling-flow`) is not an
ancestor of this HEAD; it was inspected only to avoid duplicating its work and
was not modified. This note does not treat that dialog as shipped.

## Question

Across every server tab on current main, which writable controls can already be
scheduled, which have a typed operation or staging field that could be scheduled,
which are immediate-only, and which are read-only? What permission, restart,
live-effect and rollback semantics apply to each? What independent prerequisites
and acceptance work follow for OSS-505 through OSS-508?

## Evidence rules

- **Source fact:** stated by the Go, proto, Svelte or knowledge sources at the
  HEAD above.
- **Repository observation:** the mechanism exists in the tree. This is not
  evidence that a live deployment exercised it correctly.
- **Inference:** a consequence or follow-up recommendation, explicitly marked.
- No live Docker/RPC run was performed. No hosted CI was awaited.

## Primary sources

| Concern | Checked-in source |
| --- | --- |
| Tab list and control mount points | `web/carbon-panel/src/routes/servers/[id]/+page.svelte` |
| Task editor and type list | `web/carbon-panel/src/lib/components/server-tasks.svelte` |
| Config staging and batch UI | `web/carbon-panel/src/lib/components/server-configuration.svelte` |
| Task/apply-window models | `internal/db/models.go`, `internal/db/staged_config.go`, `internal/db/staged_content.go` |
| Task dispatch and retry rules | `internal/scheduler/scheduler.go` (`runTaskType`, `executeTaskAtDepth`, `recreateForPendingStagedConfig`) |
| Batch decision and publication | `internal/staging/window.go`, `internal/staging/apply.go` |
| World bind windows | `internal/worldlib/binding.go`, `proto/carbonpanel/v1/world.proto` |
| RBAC map and default roles | `internal/rbac/mapping.go`, `internal/rbac/rbac.go`, `internal/rbac/resources.go` |
| Service-level semantics | `internal/rpc/services/{config,task,backup,module,mod,datapack,file,server,world_lifecycle,staged_config}.go` |
| MCP policy limits | `internal/mcp/family_server_descriptors.go` |
| Prior design note reused | `docs/research/staged-update-application.md` |

## Terms used in the matrix

- **S - already scheduled.** Reachable today from a scheduling surface: a
  `ScheduledTask` type/event trigger, a staged-batch apply window, or the
  freeze/deep-sleep idle policy.
- **T - typed eligible.** A typed RPC or staging field already describes the
  mutation, and the effect is bounded enough that a scheduler adapter could be
  added without inventing a second operation contract. Risk is recorded
  separately; "eligible" does not mean "safe to enable by default".
- **I - immediate-only.** Writable today, but the control is an interactive or
  destructive operator action, or it has no scheduler/apply-window surface. A
  new decision is needed before it can run unattended.
- **R - read-only.** No server, database or file mutation (an export that only
  reads and stages a download is listed as R/export).

## Coverage

All thirteen server tabs are covered: Overview, Console, Configuration, Mods,
Datapacks, World, Modules, Files, Tasks, Backups, Players, Activity and Routing.
The source inventory covers nine task types, three live batch windows plus one
legacy cron mode, four next-restart/start/stop lifecycle paths and every
writable control listed on those tabs.

## Summary

1. **Only nine task types exist**, and the Tasks tab offers eight of them.
   `TASK_TYPE_CHUNKY_PREGEN` is executed by the scheduler and offered by the MCP
   family catalog, but the server Tasks dialog has no entry for it.
2. **The update batch is the only generalized "apply later" surface** for config,
   mods, datapacks, files, modpack trees and module changes. Its windows are
   `next_restart`, `at_time` and `idle`; it is one-shot, not recurring.
3. **There is no task type that publishes a batch, starts/stops a module,
   restores a backup, or binds a world.** Those typed operations remain
   immediate-only even where they are journaled and compensatable.
4. **World bind offers an `idle` window that the backend accepts but never
   defers.** `next_restart` also does not wait: it refuses while the server is
   running and asks the operator to stop first. Only `now` performs a bind;
   `next_restart` is refused while the server is running and `idle` is accepted
   but not deferred.
5. **Legacy cron staged-config rows are dead on main.** The scheduler tick no
   longer merges them; `ListDueScheduledStagedChanges` has no production caller.
   They can still be staged, and can block a batch's window.
6. **Scheduled lifecycle work has no actor/activity audit.** Tasks, the staging
   sweep and the scheduler's start/restart helpers write execution rows or logs,
   but not activity events. A scheduled operation is not attributable to a user.
7. **Most other writes stay live**: settings save, mod enable/delete/browse
   install, datapack upload/delete, file writes/moves, player moderation, routing
   changes, module lifecycle, backup delete/lock and lifecycle lock resolution.

## Coverage matrix by tab

The tabs are the thirteen defined in
`web/carbon-panel/src/routes/servers/[id]/+page.svelte` (`subViewTabs`).

### Overview

| Writable control | Typed path and effect | Class | Permission (default) | Restart / live / rollback |
| --- | --- | --- | --- | --- |
| Start / Wake / Resume | `StartServer` starts or unpauses; commits a next-restart batch first; recreates when staged config or content is pending | S | `servers/start` (user) | Applies next-restart config/content; failed recreate/start auto-rolls back newly applied config and undoes files |
| Stop | `StopServer` stops the container; does not publish a staged batch | S | `servers/stop` (user) | Journaled stop; status ends `stopped`, never `deepsleep`; no rollback (nothing applied) |
| Restart | `RestartServer` commits next-restart content/config, then recreates or stop/starts | S | `servers/restart` (user) | Auto-rollback of newly applied config on recreate/start failure; files undone; no rollback after success |
| Force Recreate | `RecreateServer` rebuilds from the current config; does **not** apply `on_restart` rows | I | `servers/restart` (user) | Immediate recreate; pending `on_restart` rows stay staged for a later start/restart |
| Save Server settings (name, image, MC/loader/version, memory, ports, Docker overrides, TPS command, idle flags) | Metadata saves through `UpdateServer`; active image/version/loader/memory edits join the typed next-restart `StageServerRuntimeUpdate` batch; ports, max players and Docker overrides still call `UpdateServer` and need a confirmed stop | I / S (runtime fields while active) | `servers/update` (admin/subuser) | Staged runtime values publish on the next restart with node-capacity revalidation and compensation; an immediate save still recreates live and keeps the saved row if recreation fails |
| Freeze on Idle / Deep Sleep on Idle and timeouts | `UpdateServer` persists the policy; the idle sweep later pauses or stops | S (idle policy) | `servers/update` (admin/subuser) | Freeze keeps RAM and unpauses; deep sleep stops and wakes on login intent. Not a task and not in the lifecycle journal |
| Migrate to node | `MigrateServer` journals stop/copy/start on the target node | I | `servers/update` (admin/subuser) | Journaled with uncertain-outcome handling; no schedule surface |
| Delete server | `DeleteServer` journals the chosen delete/keep/detach/export disposition | I | `servers/delete` (admin/subuser) | Destructive after confirmation; journaled; no schedule surface |
| Export server archive | `ExportServerArchive`; refuses a non-stopped server and stages a download | R/export | `files/read` (user) | Does not stop or mutate the server; requires `stopped`; no rollback needed |

An active Overview memory edit stages `ServerRuntimePatch.memory` (MiB) on the
one next-restart batch. Stage admission reuses `UpdateServer`'s owning-node
capacity validation for an increase; publication revalidates the capacity after
the staged value reaches the live row and before replacing the container, and a
refusal compensates the applied value so the batch stays reviewable. The review
dialog and Overview card show `Memory: <N> MB`. Ports, max players and Docker
overrides remain stopped-only and are not part of this schedule.

### Console

| Writable control | Typed path and effect | Class | Permission (default) | Restart / live / rollback |
| --- | --- | --- | --- | --- |
| Send command | `SendCommand` sends one RCON command | S (command task) | `servers/command` (user) | Live; a command task is attempted once and never retried because delivery may already have happened. The MCP catalog further limits agent commands to routine verbs |
| Clear logs | `ClearServerLogs` truncates the stored log | I | `servers/update` (admin/subuser) | Live; no undo |
| Upload to mclo.gs | `UploadToMCLogs` sends logs to an external service | R/export | `servers/read` (user) | No server mutation, but external egress |
| Log stream / tail | `GetServerLogs` plus WebSocket stream | R | `servers/read` (user) | None |

### Configuration

| Writable control | Typed path and effect | Class | Permission (default) | Restart / live / rollback |
| --- | --- | --- | --- | --- |
| Stage changes (next restart, UTC time, idle minutes) | `UpdateServerConfig` with `stage=true` calls `StageServerConfigUpdate`; writes one open batch and a config diff, no live effect | S (window) | `server_config/create` (admin/subuser) | Publish at the window; one restart/recreate by status; definite failure restores files/config; uncertain publish retains the batch and journal lock |
| Apply now | `UpdateServerConfig` with `stage=false` saves the config and recreates if a container exists | I | `server_config/update` (admin/subuser) | Live recreate; the saved config row remains if recreation fails; no automatic config rollback on this path |
| Discard one item / whole batch | `DiscardUpdateBatch` journals the discard, replaces staged rows first, then removes staged bytes | I | `server_config/update` (admin/subuser) | No live effect; journaled; crash reconciliation finishes the discard |
| Sync global settings to servers | `SyncGlobalSettingsToServers` writes selected global fields onto every server config | I | `settings/update` (admin) | No Docker call; no recreate; no rollback of already-written rows |
| Read config / batch | `GetServerConfig`, `GetUpdateBatch` | R | `server_config/read` (user) | None |

The legacy `StagedConfigService` (`Stage/Apply/Rollback/DiscardStagedChange`) is
still registered. Its `Apply` merges the database row without a container
recreate, does not write the lifecycle journal and does not write an activity
event. The main UI uses `ConfigService` and the batch paths instead.

### Mods

| Writable control | Typed path and effect | Class | Permission (default) | Restart / live / rollback |
| --- | --- | --- | --- | --- |
| Upload mod | `ImportUploadedMod` validates loader/side, writes bytes under `.carbon-panel/staged/`, and joins the open batch; it never writes the live mods directory | S (next restart or existing batch window) | `mods/create` (admin/subuser) | Publish copies bytes to `mods/` or `plugins/`; definite failure restores the previous file set; no live reload or restart by the mod RPC itself |
| Enable / disable mod | `UpdateMod` renames the jar between `mods/` and `mods_disabled/` | I | `mods/update` (admin/subuser) | Live filesystem move; no restart; no undo |
| Delete mod | `DeleteMod` removes the live jar | I | `mods/delete` (admin/subuser) | Live filesystem delete; no undo |
| Browse / install mod | `InstallMods` downloads and writes jar(s) directly to the live tree | I | `mods/create` (global scope) | Live filesystem write; no stage flag, no restart, no undo |
| List / update preview | `ListMods` (optional hash check) | R | `mods/read` (user) | None |

### Datapacks

| Writable control | Typed path and effect | Class | Permission (default) | Restart / live / rollback |
| --- | --- | --- | --- | --- |
| Upload datapack | `UploadDatapack` has a `stage` field, but this UI does not send it, so the archive lands in the live datapacks directory | I (T for staged mode) | `mods/create` (admin/subuser) | Live world-directory write; no reload; the staged mode would defer bytes to the batch |
| Browse / install datapack | `InstallDatapack` has the same `stage` field and the same UI omission | I (T for staged mode) | `mods/create` (admin/subuser) | Live world-directory write; no reload or restart |
| Delete datapack | `DeleteDatapack` removes the live archive | I | `mods/delete` (admin/subuser) | Live delete; no undo |
| List datapacks | `ListDatapacks` | R | `mods/read` (user) | None |

### World

| Writable control | Typed path and effect | Class | Permission (default) | Restart / live / rollback |
| --- | --- | --- | --- | --- |
| Import world to library | `ImportWorld` creates a library revision/import job | I | `worlds/create` (admin) | Library-side; not live server state until a bind |
| Bind / swap world (`now`) | `BindWorld` journals `world-bind`, quiesces and stops a running server, stages and publishes the revision, then restarts it | I | `worlds/update` (admin/subuser) | Journaled; retained old tree plus quarantine allows recovery/rollback; uncertain outcome keeps the lock |
| Bind (`next_restart`) | Same calls; if the server is running the binder refuses and requires an operator-chosen stop | I | `worlds/update` (admin/subuser) | Not actually a deferred window; no scheduler retry |
| Bind (`idle`) | The request value is accepted by the binder but no idle predicate or deferral exists | I (misleading option) | `worlds/update` (admin/subuser) | Publishes like `now`; behavior is a source-level gap (see unknowns) |
| Unbind world | `UnbindWorld` removes the binding row only | I | `worlds/update` (admin/subuser) | Never deletes world bytes; no schedule |
| Resolve world operation | `ResolveWorldOperation` records `recover` or `rollback` | I | `worlds/update` (admin/subuser) | Operator decision only; never auto-retries |
| Compatibility check / map view | `CheckCompatibility`, WorldView reads | R | `worlds/read`, `world_view/read` (user) | None |

### Modules

| Writable control | Typed path and effect | Class | Permission (default) | Restart / live / rollback |
| --- | --- | --- | --- | --- |
| Create module | `CreateModule` creates and starts a module container | I | `modules/create` (admin/subuser) | Module container only; host-extension profiles need `servers/manage_docker_privileged` |
| Start / stop / restart module | `StartModule`, `StopModule`, `RestartModule` act on the module container | I (T for a task adapter) | `modules/start|stop|restart` (admin/subuser) | Module container only; no server restart; host-extension check applies; no lifecycle journal |
| Edit module | `UpdateModule` recreates the module container when spec fields change | I | `modules/update` (admin/subuser) | Immediate module recreate; no server restart |
| Stage module change | `UpdateModule` with `stage=true` records the change on the open batch | S (batch window) | `modules/update` (admin/subuser) | Live module row unchanged until publish; preflight host-extension approval runs before commit; undo on definite failure |
| Delete module | `DeleteModule` removes the module row/container | I | `modules/delete` (admin/subuser) | Immediate; no undo |
| Read logs / aliases | `GetModuleLogs`, resolved aliases | R | `modules/read` (user) | None |

### Files

| Writable control | Typed path and effect | Class | Permission (default) | Restart / live / rollback |
| --- | --- | --- | --- | --- |
| Read / list / download | `ListFiles`, `GetFile`, bounded stream/download | R | `files/read` (user) | None |
| Edit file | `UpdateFile` has a `stage` field, but this UI sends live content | I (T for staged mode) | `files/update` (admin/subuser) | Live write; no restart; the staged mode would defer bytes to the batch |
| Delete file | `DeleteFile` has a `stage` field, but this UI sends a live delete | I (T for staged mode) | `files/delete` (admin/subuser) | Live delete; no undo; staged mode records the target without removing the live file |
| Rename / move / copy / folder / archive / extract | `RenameFile`, `MoveFile`, `CopyFile`, `CreateFolder`, `CreateArchive`, `ExtractArchive` | I | `files/update|create` (admin/subuser) | Live filesystem work; no batch; no generic undo |
| Upload / save file | `SaveUploadedFile` writes the live file | I | `files/create` (admin/subuser) | Live write; no undo |

### Tasks

| Writable control | Typed path and effect | Class | Permission (default) | Restart / live / rollback |
| --- | --- | --- | --- | --- |
| Create / update / delete / toggle task | `CreateTask`, `UpdateTask`, `DeleteTask`, `ToggleTask`; validates cron/interval/once/event and webhook/modpack config | S | `tasks/create|update|delete` (admin/subuser) | Schedule metadata only; the executor decides live/restart behavior |
| Trigger task now | `TriggerTask`; refuses if the task is already running | S | `tasks/update` (admin/subuser) | Runs the same executor; manual trigger is not a separate mutation contract |
| Cancel execution | `CancelExecution` cancels the in-memory context or marks an orphaned running row cancelled | I | `tasks/update` (admin/subuser) | Best effort; an orphan row is only marked cancelled |
| Read tasks / executions / scheduler status | `ListTasks`, `ListTaskExecutions`, `ListServerExecutions`, `GetSchedulerStatus` | R | `tasks/read` (user) | None |
| Chunky pregen | `TASK_TYPE_CHUNKY_PREGEN` exists in the backend enum and MCP allowlist; the Tasks UI has no option and no typed config message | T | `tasks/create|update` (admin/subuser) | RCON command sequence; no restart; raw JSON config (`world`, `radius`, `shape`, `center_x`, `center_z`) |

### Backups

| Writable control | Typed path and effect | Class | Permission (default) | Restart / live / rollback |
| --- | --- | --- | --- | --- |
| Create backup now | `CreateBackup` runs the same journaled runner as a backup task; hot by default, optional `stop_for_backup` | S (manual form of the backup task) | `backups/create` (admin/subuser) | Live hot backup; holds the lifecycle transition; no restart by default |
| Restore backup | `RestoreBackup` journals `restore`, verifies the archive before mutation, stops a running server, swaps the world and restarts only if it was running | I (T as a high-risk scheduled action) | `backups/update` (admin/subuser) | Journaled, verified restore; no automatic undo of restored bytes; refuses active world bindings |
| Delete backup | `DeleteBackup` removes the remote object first, then the local archive/row | I | `backups/delete` | Immediate; locked/restoring backups refused; no undo |
| Lock / unlock backup | `SetBackupLocked` | I | `backups/update` (admin/subuser) | Database only; no schedule |
| List backups | `ListBackups` | R | `backups/read` (admin/subuser) | None |

### Players

| Writable control | Typed path and effect | Class | Permission (default) | Restart / live / rollback |
| --- | --- | --- | --- | --- |
| Kick / ban / pardon | `KickPlayer`, `BanPlayer`, `PardonPlayer`; RCON/commands | I | `players/moderate` (admin/subuser) | Live, identity-bound moderation; a kick cannot be undone; a ban is reversed by pardon |
| Operator / deoperator | `SetOperator` | I | `players/moderate:op` (admin/subuser) | Live; reversible by the opposite action; distinct grant |
| Allowlist add / remove | `SetWhitelistEntry` | I | `players/access:write` (admin/subuser) | Live; reversible by the opposite action |
| Bulk action / undo | `BulkPlayerAction`, `UndoPlayerAction` | I | `players/bulk`, `players/moderate` | Live; undo only for the reversible subset |
| Refresh skin | `RefreshPlayerSkin` | I | `players/skin:refresh` (admin/subuser) | External lookup/cache; no server mutation |
| Roster / sessions / history / inventory / skin | `ListPlayers`, `ListPlayerSessions`, `ListPlayerHistory`, `GetPlayerDeepData`, `GetPlayerSkin` | R | `players/read|presence|history:read|inventory` | None |

### Activity

| Writable control | Typed path and effect | Class | Permission (default) | Restart / live / rollback |
| --- | --- | --- | --- | --- |
| Read activity log | `ListActivityLogs` | R | `activity/read` (user) | None |
| Read lifecycle journal | `ListOperations`, `GetOperation` | R | `servers/read` (user) | None |
| Release lifecycle lock | `ResolveOperation` records a note and releases the active operation lock | I | `servers/update` (admin/subuser) | Recovery-only; never stops/removes containers; not schedulable |

### Routing

| Writable control | Typed path and effect | Class | Permission (default) | Restart / live / rollback |
| --- | --- | --- | --- | --- |
| Update server routing | `UpdateServerRouting` changes hostname/listener; a proxy-mode or listener change recreates the container | I | `proxy/update` (admin/subuser) | Immediate route/DB change; a browser save that recreates requires a node-confirmed stop, a hostname-only rename stays live, and no schedule surface exists |
| Read routing / proxy status | `GetServerRouting`, `GetProxyStatus`, `GetProxyRoutes` | R | `proxy/read` (user) | None |

## Already-scheduled surfaces in detail

### Task types

| Type | Tasks tab | MCP catalog | Execution | Retry / restart / rollback |
| --- | --- | --- | --- | --- |
| `command` | yes | yes | One RCON command | Never retried; live |
| `backup` | yes | yes | Journaled hot or stopped backup; retention pruning | Holds the lifecycle transition; no restart |
| `restart` | yes | yes | Commits next-restart batch, recreates when needed, otherwise stop/start | Retries allowed; auto-rollback of newly applied config on failure |
| `start` | yes | yes | Commits next-restart batch, recreates/starts | Retries allowed; auto-rollback |
| `stop` | yes | yes | Stops; status becomes `stopped` | Retries allowed; live |
| `script` | yes | no (arbitrary code) | `docker exec` inside the container | Retries allowed; live |
| `webhook` | yes | no (external egress/secret) | HTTP delivery with template/secret/headers | Retries allowed; always fires even when the server is offline |
| `modpack_update` | yes | no (git URL/token) | Fetch/copy (or stage into batch), optional restart | Retries allowed; live files unless `stage_into_batch` |
| `chunky_pregen` | no | yes | Five RCON `chunky` commands | Retries allowed; live; no typed config message |

`ScheduledTask.failure_notify` is persisted and projected but has no executor or
notification implementation (the model comment says "future feature").
`RequireOnline` is forced true for a new command task only; other types keep the
request value. `executeTaskAtDepth` skips a require-online task when the server
status is not `running`, including `paused` and `deepsleep`.

### Batch apply windows

`ServerUpdateBatch` is one open batch per server. Config diffs, staged content,
staged module rows and a staged modpack tree can share it. `AddStagedContent`
does not retarget an already-open batch; a new content batch starts at
`next_restart`.

| Window | Trigger | Container action by status | Rollback |
| --- | --- | --- | --- |
| `next_restart` | Start, restart, scheduler start/restart, panel boot, deep-sleep wake preparation | Running: `save-all` then restart (or recreate when config changed). Paused: restart/recreate and start. Deep sleep/stopped: recreate only when config changed; no JVM start | Definite publish failure restores files/config; uncertain Docker outcome retains the batch, recovery snapshot and active journal lock |
| `at_time` | Scheduler sweep once the UTC timestamp has passed, including a missed timestamp | Same status matrix | Same |
| `idle` | Scheduler sweep after the player-count provider reports zero for the configured minutes; a join clears the stretch | Same status matrix | Same. A missing player provider never starts or fires the window |
| `scheduled` (legacy cron row) | No production caller; the tick no longer applies it | None | Existing row blocks a batch window and needs manual apply/discard |

The sweep journals `apply-batch` through `RunJournaledOutcome`, takes the
process-local transition and the data-path publication claim, and preflights
host-extension module recreates before writing live files or rows.

### Sleep, deep sleep and boot start

`AutoHibernate`, `AutoDeepSleep` and their timeouts are `Server` fields saved by
`UpdateServer` without recreation. Freeze pauses the container; deep sleep stops
it and sets restart policy `no`; wake restores `on-failure:5`, runs the
deep-sleep wake preparer (including a next-restart batch), then starts on login
intent. Auto-start is a panel-boot policy, not a `ScheduledTask`. None of these
write an activity event or a lifecycle journal row on their own.

### World bind window caveat

`BindWorldRequest.window` documents `now`, `next_restart` and `idle`. The binder
validates all three, rejects `next_restart` while running, and otherwise
publishes immediately. There is no idle predicate and no deferred bind queue.
The UI offers all three options, so `idle` currently reads as a supported
schedule but is not one.

## Permission model

The built-in roles are in `internal/rbac/rbac.go` and the procedure map is in
`internal/rbac/mapping.go`. The default `user` role grants only reads plus
`servers/start`, `servers/stop`, `servers/restart` and `servers/command`.
Everything below is therefore admin-only unless a subuser has the exact
`resource.action` string on that server.

| Tab / resource | Write permission | Default `user`? | Scope and notes |
| --- | --- | --- | --- |
| Servers | `servers/update`, `delete` | no | Per-server object scope; lifecycle `start|stop|restart|command` are the user exceptions |
| Server config | `server_config/create` (stage, apply, discard, rollback), `server_config/update` (save now) | no | Per-server; staged mutations re-authorize the record's real owner |
| Tasks | `tasks/create`, `update`, `delete` | no | Per-server for create; task-id scope for update/delete; read is user |
| Backups | `backups/create`, `update`, `delete` | no | Service re-authorizes the owning server for delete/restore/lock |
| Mods | `mods/create`, `update`, `delete` | no | Per-server, except browse/install which uses global `mods/create` |
| Datapacks | `mods/create`, `mods/delete` | no | Per-server |
| World library | `worlds/create`, `worlds/update` | no | Per-server for bind/unbind/resolve |
| Modules | `modules/create`, `update`, `delete`, `start`, `stop`, `restart` | no | Per-module or per-server; host-extension profile changes also require `servers/manage_docker_privileged` |
| Files | `files/create`, `update`, `delete` | no | Per-server |
| Players | `players/moderate`, `moderate:op`, `access:write`, `bulk`, `skin:refresh` | no | Narrow actions; no default player grants at all |
| Proxy/routing | `proxy/update` | no | Per-server for routing; read is user |
| Settings | `settings/update` | no | Global; global settings sync writes every server |
| Activity / operations | `servers/update` for `ResolveOperation` | no | Read is user; lock release is a recovery action |

The MCP family catalog additionally refuses `script`, `webhook` and
`modpack_update` task types and limits `create_task/update_task` to
`command`, `backup`, `restart`, `start`, `stop` and `chunky_pregen`. Console
commands are limited to a small routine allowlist. These are transport policy
limits, not RBAC grants.

## Restart, live-effect and rollback summary

| Surface | Live while running? | Container action | Automatic rollback |
| --- | --- | --- | --- |
| Task command / script / chunky / webhook | yes (webhook has no server effect) | none | No; command is never retried |
| Task backup | yes | none (optional stop-for-backup) | No; journaled backup |
| Task start / restart | yes | start, or staged recreate then start | Newly applied config rolled back on failure; files undone |
| Task stop | yes | stop | No |
| Task modpack_update | yes (unless staged) | optional restart | No for live copies; staged tree uses batch undo |
| Batch publish | writes files/config | restart/recreate by status | Definite failure restores files/config; uncertain retains for recovery |
| Config apply now | writes config | recreate if container exists | No |
| Settings save | writes row | recreate when required | No |
| World bind | quiesce/stop/restart | stop, swap, restart if it was running | Journaled old tree/quarantine; explicit resolve/rollback |
| Backup restore | stop/swap/restart | stops if needed, restarts if it was running | Journaled; no generic undo |
| Module create/update/start/stop/delete | module container only | module recreate when spec changes | No server journal; staged module update has batch undo |
| Mods/datapacks/files (live) | filesystem write | none | No |
| Players | RCON/commands | none | Only explicit reversals (pardon, deop, allowlist remove) |
| Routing | DB/route change | recreate on mode/listener change | No |
| Delete / migrate | journaled | stop/remove or copy/start | Journal recovery; delete is irreversible after confirmation |

## Independent follow-ups

No OSS-505/506/507/508 description is checked in. The four slices below are
derived from the matrix, not read from Jira. They are independent: each can start
from this note and existing contracts without waiting for another slice's
implementation. 507 adds actor fields and activity events; 508 adds outcome
fields and recovery UI. Both are additive and do not block 505/506.

### OSS-505 - Make the schedulable catalog match the backend (task-type parity)

**Prerequisites**
- The existing `TaskType` enum and `Scheduler.runTaskType` dispatch are the
  catalog; no new operation contract is required for task types.
- The Tasks dialog type list, the typed config builders and validation must be
  extended together; `chunky_pregen` currently has only raw JSON config.
- The MCP allowlist stays a separate, narrower policy.

**Acceptance work**
- The Tasks dialog offers `chunky_pregen` with validated world/radius/shape/
  center fields and an execution-history row; it does not expose raw JSON only.
- Create/update/trigger/cancel round-trips for every offered type.
- `script`, `webhook` and `modpack_update` remain admin-only and MCP-refused;
  no type silently retries a non-idempotent command.
- A scheduled task's type and config survive edit/toggle without changing
  `next_run` semantics.

### OSS-506 - Make every apply window truthful

**Prerequisites**
- `staging.Decide` already defines `next_restart`, `at_time` and `idle`; the
  world binder has its own `now|next_restart|idle` string.
- The legacy `scheduled` staged-config row still exists and must be migrated,
  refused or explicitly applied.
- The idle provider may be absent; absence must keep the window closed.

**Acceptance work**
- `WorldService.BindWorld` either defers `idle`/`next_restart` with a durable
  row and a status matrix, or the UI stops offering them; an accepted window
  never publishes immediately.
- A table test covers running, paused, deep-sleep and stopped for each batch
  window, including `save-all`, no-start-on-deep-sleep and uncertain outcomes.
- Legacy `scheduled` rows are refused for new stages or migrated; they cannot
  strand a batch.
- A missing player provider keeps `idle` closed and the UI says so.

### OSS-507 - Attribute and audit scheduled operations

**Prerequisites**
- Every scheduled action already has a permission tuple; scheduled work has no
  user identity today.
- The activity log and lifecycle journal already have stable schemas.
- Host-extension approval is already checked before staged commit; the same
  persisted-marker rule must apply to any new scheduled type.

**Acceptance work**
- Each task type and batch publish maps to one resource/action, and a denied
  scheduled action leaves the row enabled or staged rather than half-applied.
- Scheduler/staging writes an activity event naming the task/system actor, the
  server and the outcome; the activity log and operation journal agree.
- Host-extension denial is recorded and leaves live files/config/module rows
  untouched.
- MCP and UI use the same permission truth; no transport-only bypass.

### OSS-508 - One recoverable outcome for scheduled work

**Prerequisites**
- `TaskExecution` and `ServerOperation` are separate records today; scheduled
  start/restart helpers do not use `RunJournaled`.
- Staged publish already distinguishes definite from uncertain failure.
- Cancel already distinguishes in-memory from orphaned executions.

**Acceptance work**
- Every scheduled lifecycle mutation has a durable outcome and a documented
  next action; an uncertain container replacement is never auto-retried.
- The Tasks and Activity views show the same terminal state and link a task
  execution to its operation row where one exists.
- Cancel is safe for queued, running and orphaned executions; a cancelled task
  does not publish a batch or advance a desired state.
- A failed scheduled publish retains the batch and staged bytes; a later retry
  or startup recovery either completes it or reports a manual decision.

## Unknowns and limits

- **Stable UI is not on this HEAD.** The Stable branch adds a server-view
  schedule dialog and Overview batch controls. This matrix deliberately covers
  the operations and main-branch controls; it does not claim that dialog is
  shipped or duplicate it.
- **No Jira text is checked in.** OSS-505 through OSS-508 are derived slices;
  their labels, priority and exact scope must be confirmed by the orchestrator.
- **World `idle` has no implementation.** Whether it is an intended future
  feature, a dead UI option or a wrong validation is not stated in the tree.
- **Legacy cron staged-config rows are stranded.** `ListDueScheduledStagedChanges`
  is only called by tests and the design note; the scheduler comment says the
  tick does not apply it. Existing production rows could be waiting forever.
- **Idle windows depend on an installed player-count provider.** The scheduler
  passes `nil` when none is set, and `staging.Decide` keeps the window closed.
  The behavior in a single-process or metrics-less deployment is therefore
  "never fires", not "fires when empty".
- **Journal/audit coverage is uneven.** Staged batch publish, world bind, backup
  restore, migrate and delete are journaled; task start/restart, module
  lifecycle, config apply-now recreate and the legacy staged-config RPCs are not.
  Scheduled work writes no activity event.
- **No live execution evidence.** All statements are source/proto/UI reads. No
  Docker daemon, RPC server or browser was exercised.
- **Frontend tests were not run** because this checkout has no
  `web/carbon-panel/node_modules`. The focused Go packages were run (below).

## Verification

Focused Go tests run from the checkout root on 2026-12-04:

```text
go test ./internal/scheduler ./internal/staging ./internal/db ./internal/worldlib ./internal/rbac -count=1
ok  github.com/athNdev/carbon-panel/internal/scheduler   37.595s
ok  github.com/athNdev/carbon-panel/internal/staging      7.349s
ok  github.com/athNdev/carbon-panel/internal/db         11.172s
ok  github.com/athNdev/carbon-panel/internal/worldlib     7.131s
ok  github.com/athNdev/carbon-panel/internal/rbac         0.703s

go test ./internal/rpc/services -run 'TestStaged|TestTask|TestWorld|TestBackup|TestConfig|TestModuleStage' -count=1
ok  github.com/athNdev/carbon-panel/internal/rpc/services  3.062s
```

Frontend tests were not run: this checkout has no
`web/carbon-panel/node_modules`. No hosted CI was awaited, no live service was
touched, and no GitHub or Jira write was made.
