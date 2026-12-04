# Public demo coverage matrix

Generated from `proto/carbonpanel/v1` and `web/carbon-panel/src/routes` by
`node scripts/demo-gate/run.mjs --update-matrix`. Do not edit by hand.

Design baseline: `40bc3a0e09675299195bda5a9083c84289c3cfac`

- Routes: 21
- Services: 28
- Generated methods: 255 (0 modeled, 0 unavailable, 255 pending)

## Stages

| Stage | Meaning |
| --- | --- |
| baseline | Disposable static origin, request allowlist, violation fixtures and matrix drift run without a demo build. |
| artifact | The real production demo build loads anonymously, badges itself, serves deep links, isolates two contexts, resets and survives desktop/narrow and both themes. |
| public | The artifact checks pass, every generated method has a modeled or explicitly unavailable disposition, and the manifest source commit matches the head under promotion. |

## Navigable routes

| Route | Kind | Stage | Check | Marker |
| --- | --- | --- | --- | --- |
| `/` | static | artifact | artifact.deep-link | Server Overview |
| `/changelog` | static | artifact | artifact.deep-link |  |
| `/docs/api` | static | artifact | artifact.deep-link |  |
| `/library` | static | artifact | artifact.deep-link |  |
| `/library/:id` | dynamic | artifact | artifact.deep-link |  |
| `/library/import` | static | artifact | artifact.deep-link |  |
| `/library/new` | static | artifact | artifact.deep-link |  |
| `/login` | static | artifact | artifact.deep-link |  |
| `/modpacks` | static | artifact | artifact.deep-link | Modpacks |
| `/modpacks/studio` | static | artifact | artifact.deep-link | Modpack Studio |
| `/modpacks/studio/:id` | dynamic | artifact | artifact.deep-link |  |
| `/modules` | static | artifact | artifact.deep-link | Modules |
| `/players` | static | artifact | artifact.deep-link |  |
| `/players/:key` | dynamic | artifact | artifact.deep-link |  |
| `/profile` | static | artifact | artifact.deep-link | Manage your user account |
| `/servers` | static | artifact | artifact.deep-link | Servers |
| `/servers/:id` | dynamic | artifact | artifact.deep-link |  |
| `/servers/new` | static | artifact | artifact.deep-link |  |
| `/settings` | static | artifact | artifact.deep-link |  |
| `/worlds` | static | artifact | artifact.deep-link | World |
| `/worlds/:server/:world` | dynamic | artifact | artifact.deep-link |  |

## Services

| Service | Proto | Surfaces |
| --- | --- | --- |
| ActivityService | activity.proto | / |
| AuthService | auth.proto | /login, /profile |
| BackupService | backup.proto | /servers/:id |
| BlueprintService | blueprint.proto | /library |
| ConfigService | config.proto | /servers/:id, /settings |
| DatapackService | datapack.proto | /servers/:id, /worlds |
| FileService | file.proto | /servers/:id, /library |
| MinecraftService | minecraft.proto | /servers/new, /servers/:id |
| ModBrowseService | mod_browse.proto | /servers/:id |
| ModService | mod.proto | /servers/:id |
| ModpackService | modpack.proto | /modpacks, /modpacks/studio, /modpacks/studio/:id |
| ModuleService | module.proto | /modules |
| NodeControlService | node_control.proto | /settings |
| NodeService | node.proto | /, /settings |
| OperationService | operation.proto | / |
| PackwizService | packwiz.proto | /modpacks/studio/:id |
| PlayerService | player.proto | /players, /players/:key, /servers/:id |
| ProxyService | proxy.proto | /servers/:id |
| RoleService | role.proto | /profile, /settings |
| ServerService | server.proto | /, /servers, /servers/new, /servers/:id |
| StagedConfigService | staged_config.proto | /servers/:id |
| SubuserService | subuser.proto | /servers/:id |
| SupportService | support.proto | /, /docs/api |
| TaskService | task.proto | /servers/:id |
| UploadService | upload.proto | /servers/:id, /library |
| UserService | user.proto | /settings, /profile |
| WorldService | world.proto | /worlds, /worlds/:server/:world, /library |
| WorldViewService | worldview.proto | /worlds/:server/:world, /servers/:id, /library/:id |

## Generated methods

| Method | Stream | Status | Evidence |
| --- | --- | --- | --- |
| `ActivityService.ListActivityLogs` | unary | pending |  |
| `AuthService.ChangePassword` | unary | pending |  |
| `AuthService.CreateAPIToken` | unary | pending |  |
| `AuthService.CreateInvite` | unary | pending |  |
| `AuthService.DeleteAPIToken` | unary | pending |  |
| `AuthService.DeleteInvite` | unary | pending |  |
| `AuthService.GetAuthConfig` | unary | pending |  |
| `AuthService.GetAuthStatus` | unary | pending |  |
| `AuthService.GetCurrentUser` | unary | pending |  |
| `AuthService.GetInvite` | unary | pending |  |
| `AuthService.GetOIDCLoginURL` | unary | pending |  |
| `AuthService.ListAPITokens` | unary | pending |  |
| `AuthService.ListInvites` | unary | pending |  |
| `AuthService.Login` | unary | pending |  |
| `AuthService.Logout` | unary | pending |  |
| `AuthService.Register` | unary | pending |  |
| `AuthService.UpdateAuthSettings` | unary | pending |  |
| `AuthService.UseRecoveryKey` | unary | pending |  |
| `AuthService.ValidateInvite` | unary | pending |  |
| `BackupService.CreateBackup` | unary | pending |  |
| `BackupService.DeleteBackup` | unary | pending |  |
| `BackupService.ListBackups` | unary | pending |  |
| `BackupService.RestoreBackup` | unary | pending |  |
| `BackupService.SetBackupLocked` | unary | pending |  |
| `BlueprintService.GetBlueprint` | unary | pending |  |
| `BlueprintService.ListBlueprints` | unary | pending |  |
| `ConfigService.DiscardUpdateBatch` | unary | pending |  |
| `ConfigService.GetGlobalSettings` | unary | pending |  |
| `ConfigService.GetServerConfig` | unary | pending |  |
| `ConfigService.GetUpdateBatch` | unary | pending |  |
| `ConfigService.SyncGlobalSettingsToServers` | unary | pending |  |
| `ConfigService.UpdateGlobalSettings` | unary | pending |  |
| `ConfigService.UpdateServerConfig` | unary | pending |  |
| `ConfigService.ValidateProviderKey` | unary | pending |  |
| `DatapackService.DeleteDatapack` | unary | pending |  |
| `DatapackService.InstallDatapack` | unary | pending |  |
| `DatapackService.ListDatapacks` | unary | pending |  |
| `DatapackService.SearchDatapacks` | unary | pending |  |
| `DatapackService.UploadDatapack` | unary | pending |  |
| `FileService.CloseStream` | unary | pending |  |
| `FileService.CopyFile` | unary | pending |  |
| `FileService.CreateArchive` | unary | pending |  |
| `FileService.CreateFolder` | unary | pending |  |
| `FileService.DeleteFile` | unary | pending |  |
| `FileService.DownloadArchive` | unary | pending |  |
| `FileService.DownloadRemoteArchive` | unary | pending |  |
| `FileService.ExportWorld` | unary | pending |  |
| `FileService.ExtractArchive` | unary | pending |  |
| `FileService.GetExtractionStatus` | unary | pending |  |
| `FileService.GetFile` | unary | pending |  |
| `FileService.GetRemoteArchiveProgress` | unary | pending |  |
| `FileService.InitFileDownload` | unary | pending |  |
| `FileService.ListFiles` | unary | pending |  |
| `FileService.MoveFile` | unary | pending |  |
| `FileService.OpenStream` | unary | pending |  |
| `FileService.ReadStreamFrame` | unary | pending |  |
| `FileService.RenameFile` | unary | pending |  |
| `FileService.SaveUploadedFile` | unary | pending |  |
| `FileService.UpdateFile` | unary | pending |  |
| `MinecraftService.GetDockerImages` | unary | pending |  |
| `MinecraftService.GetLoaderVersions` | unary | pending |  |
| `MinecraftService.GetMinecraftVersions` | unary | pending |  |
| `MinecraftService.GetModLoaders` | unary | pending |  |
| `ModBrowseService.GetModVersions` | unary | pending |  |
| `ModBrowseService.InstallMods` | unary | pending |  |
| `ModBrowseService.SearchMods` | unary | pending |  |
| `ModService.DeleteMod` | unary | pending |  |
| `ModService.GetFabricOptimizationStack` | unary | pending |  |
| `ModService.GetMod` | unary | pending |  |
| `ModService.ImportUploadedMod` | unary | pending |  |
| `ModService.InstallFabricOptimizationStack` | unary | pending |  |
| `ModService.ListMods` | unary | pending |  |
| `ModService.UpdateMod` | unary | pending |  |
| `ModpackService.DeleteModpack` | unary | pending |  |
| `ModpackService.GetIndexerStatus` | unary | pending |  |
| `ModpackService.GetModpack` | unary | pending |  |
| `ModpackService.GetModpackBySlug` | unary | pending |  |
| `ModpackService.GetModpackByURL` | unary | pending |  |
| `ModpackService.GetModpackConfig` | unary | pending |  |
| `ModpackService.GetModpackFiles` | unary | pending |  |
| `ModpackService.GetModpackVersions` | unary | pending |  |
| `ModpackService.ImportRemoteModpack` | unary | pending |  |
| `ModpackService.ImportUploadedModpack` | unary | pending |  |
| `ModpackService.ListFavorites` | unary | pending |  |
| `ModpackService.SearchModpacks` | unary | pending |  |
| `ModpackService.SyncModpackFiles` | unary | pending |  |
| `ModpackService.SyncModpacks` | unary | pending |  |
| `ModpackService.ToggleFavorite` | unary | pending |  |
| `ModuleService.CreateModule` | unary | pending |  |
| `ModuleService.CreateModuleTemplate` | unary | pending |  |
| `ModuleService.DeleteModule` | unary | pending |  |
| `ModuleService.DeleteModuleTemplate` | unary | pending |  |
| `ModuleService.GetAvailableAliases` | unary | pending |  |
| `ModuleService.GetModule` | unary | pending |  |
| `ModuleService.GetModuleLogs` | unary | pending |  |
| `ModuleService.GetModuleTemplate` | unary | pending |  |
| `ModuleService.GetNextAvailableModulePort` | unary | pending |  |
| `ModuleService.GetResolvedAliases` | unary | pending |  |
| `ModuleService.ListModuleTemplates` | unary | pending |  |
| `ModuleService.ListModules` | unary | pending |  |
| `ModuleService.RecreateModule` | unary | pending |  |
| `ModuleService.RestartModule` | unary | pending |  |
| `ModuleService.StartModule` | unary | pending |  |
| `ModuleService.StopModule` | unary | pending |  |
| `ModuleService.UpdateModule` | unary | pending |  |
| `ModuleService.UpdateModuleTemplate` | unary | pending |  |
| `NodeControlService.AckOperation` | unary | pending |  |
| `NodeControlService.BeginEnrollmentChallenge` | unary | pending |  |
| `NodeControlService.ClaimEnrollment` | unary | pending |  |
| `NodeControlService.CreateEnrollment` | unary | pending |  |
| `NodeControlService.DispatchOperation` | unary | pending |  |
| `NodeControlService.NegotiateVersion` | unary | pending |  |
| `NodeControlService.OpenControlSession` | unary | pending |  |
| `NodeControlService.ReportHealth` | unary | pending |  |
| `NodeControlService.ReportPreflight` | unary | pending |  |
| `NodeControlService.RevokeCredential` | unary | pending |  |
| `NodeService.CreateNode` | unary | pending |  |
| `NodeService.DeleteNode` | unary | pending |  |
| `NodeService.GetNode` | unary | pending |  |
| `NodeService.ListNodes` | unary | pending |  |
| `NodeService.PingNode` | unary | pending |  |
| `NodeService.ScanNodes` | unary | pending |  |
| `NodeService.UpdateNode` | unary | pending |  |
| `OperationService.GetOperation` | unary | pending |  |
| `OperationService.ListOperations` | unary | pending |  |
| `OperationService.ResolveOperation` | unary | pending |  |
| `PackwizService.AddPackMod` | unary | pending |  |
| `PackwizService.AddUrlMod` | unary | pending |  |
| `PackwizService.BatchPackMods` | unary | pending |  |
| `PackwizService.CheckUpdates` | unary | pending |  |
| `PackwizService.ClonePack` | unary | pending |  |
| `PackwizService.DeletePack` | unary | pending |  |
| `PackwizService.DeletePackMod` | unary | pending |  |
| `PackwizService.GetPack` | unary | pending |  |
| `PackwizService.ListPacks` | unary | pending |  |
| `PackwizService.RefreshPack` | unary | pending |  |
| `PackwizService.UpdatePackMod` | unary | pending |  |
| `PlayerService.BanPlayer` | unary | pending |  |
| `PlayerService.BulkPlayerAction` | unary | pending |  |
| `PlayerService.GetPlayer` | unary | pending |  |
| `PlayerService.GetPlayerDeepData` | unary | pending |  |
| `PlayerService.GetPlayerSkin` | unary | pending |  |
| `PlayerService.KickPlayer` | unary | pending |  |
| `PlayerService.ListPlayerAccess` | unary | pending |  |
| `PlayerService.ListPlayerCapabilities` | unary | pending |  |
| `PlayerService.ListPlayerHistory` | unary | pending |  |
| `PlayerService.ListPlayerSessions` | unary | pending |  |
| `PlayerService.ListPlayers` | unary | pending |  |
| `PlayerService.LookupPlayer` | unary | pending |  |
| `PlayerService.PardonPlayer` | unary | pending |  |
| `PlayerService.RefreshPlayerSkin` | unary | pending |  |
| `PlayerService.SetOperator` | unary | pending |  |
| `PlayerService.SetWhitelistEntry` | unary | pending |  |
| `PlayerService.UndoPlayerAction` | unary | pending |  |
| `ProxyService.CreateProxyListener` | unary | pending |  |
| `ProxyService.DeleteProxyListener` | unary | pending |  |
| `ProxyService.GetProxyListeners` | unary | pending |  |
| `ProxyService.GetProxyRoutes` | unary | pending |  |
| `ProxyService.GetProxyStatus` | unary | pending |  |
| `ProxyService.GetServerRouting` | unary | pending |  |
| `ProxyService.GetVelocitySecret` | unary | pending |  |
| `ProxyService.RotateVelocitySecret` | unary | pending |  |
| `ProxyService.SyncVelocitySecretToServer` | unary | pending |  |
| `ProxyService.UpdateProxyConfig` | unary | pending |  |
| `ProxyService.UpdateProxyListener` | unary | pending |  |
| `ProxyService.UpdateServerRouting` | unary | pending |  |
| `RoleService.AssignRole` | unary | pending |  |
| `RoleService.CreateRole` | unary | pending |  |
| `RoleService.DeleteRole` | unary | pending |  |
| `RoleService.GetPermissionMatrix` | unary | pending |  |
| `RoleService.GetRole` | unary | pending |  |
| `RoleService.GetUserRoles` | unary | pending |  |
| `RoleService.ListRoles` | unary | pending |  |
| `RoleService.UnassignRole` | unary | pending |  |
| `RoleService.UpdatePermissions` | unary | pending |  |
| `RoleService.UpdateRole` | unary | pending |  |
| `ServerService.ClearServerLogs` | unary | pending |  |
| `ServerService.CreateServer` | unary | pending |  |
| `ServerService.DeepSleepServer` | unary | pending |  |
| `ServerService.DeleteServer` | unary | pending |  |
| `ServerService.ExportServerArchive` | unary | pending |  |
| `ServerService.GetNextAvailablePort` | unary | pending |  |
| `ServerService.GetServer` | unary | pending |  |
| `ServerService.GetServerLogs` | unary | pending |  |
| `ServerService.ListServerPlayers` | unary | pending |  |
| `ServerService.ListServers` | unary | pending |  |
| `ServerService.MigrateServer` | unary | pending |  |
| `ServerService.PauseServer` | unary | pending |  |
| `ServerService.PreviewServerArchive` | unary | pending |  |
| `ServerService.RecreateServer` | unary | pending |  |
| `ServerService.RestartServer` | unary | pending |  |
| `ServerService.SendCommand` | unary | pending |  |
| `ServerService.StartServer` | unary | pending |  |
| `ServerService.StopServer` | unary | pending |  |
| `ServerService.UpdateServer` | unary | pending |  |
| `ServerService.UploadToMCLogs` | unary | pending |  |
| `StagedConfigService.ApplyStagedChange` | unary | pending |  |
| `StagedConfigService.DiscardStagedChange` | unary | pending |  |
| `StagedConfigService.ListStagedChanges` | unary | pending |  |
| `StagedConfigService.RollbackStagedChange` | unary | pending |  |
| `StagedConfigService.StageConfigChange` | unary | pending |  |
| `SubuserService.ListSubusers` | unary | pending |  |
| `SubuserService.RemoveSubuser` | unary | pending |  |
| `SubuserService.SetSubuser` | unary | pending |  |
| `SupportService.DownloadSupportBundle` | unary | pending |  |
| `SupportService.GenerateSupportBundle` | unary | pending |  |
| `SupportService.GetApplicationLogs` | unary | pending |  |
| `SupportService.UploadSupportBundle` | unary | pending |  |
| `TaskService.CancelExecution` | unary | pending |  |
| `TaskService.CreateTask` | unary | pending |  |
| `TaskService.DeleteTask` | unary | pending |  |
| `TaskService.GetSchedulerStatus` | unary | pending |  |
| `TaskService.GetTask` | unary | pending |  |
| `TaskService.GetTaskExecution` | unary | pending |  |
| `TaskService.ListServerExecutions` | unary | pending |  |
| `TaskService.ListTaskExecutions` | unary | pending |  |
| `TaskService.ListTasks` | unary | pending |  |
| `TaskService.ToggleTask` | unary | pending |  |
| `TaskService.TriggerTask` | unary | pending |  |
| `TaskService.UpdateTask` | unary | pending |  |
| `UploadService.CancelUpload` | unary | pending |  |
| `UploadService.GetUploadStatus` | unary | pending |  |
| `UploadService.InitUpload` | unary | pending |  |
| `UploadService.UploadChunk` | unary | pending |  |
| `UserService.BeginOIDCLink` | unary | pending |  |
| `UserService.CreateUser` | unary | pending |  |
| `UserService.DeleteUser` | unary | pending |  |
| `UserService.GetUser` | unary | pending |  |
| `UserService.ListUsers` | unary | pending |  |
| `UserService.UpdateUser` | unary | pending |  |
| `WorldService.BindWorld` | unary | pending |  |
| `WorldService.CheckCompatibility` | unary | pending |  |
| `WorldService.CreateWorldFromConfig` | unary | pending |  |
| `WorldService.GetBinding` | unary | pending |  |
| `WorldService.GetImportJob` | unary | pending |  |
| `WorldService.GetProviderCapabilities` | unary | pending |  |
| `WorldService.GetRevision` | unary | pending |  |
| `WorldService.GetWorldConfigSchema` | unary | pending |  |
| `WorldService.GetWorldEntry` | unary | pending |  |
| `WorldService.ImportWorld` | unary | pending |  |
| `WorldService.ListBindings` | unary | pending |  |
| `WorldService.ListImportJobs` | unary | pending |  |
| `WorldService.ListRevisions` | unary | pending |  |
| `WorldService.ListWorldEntries` | unary | pending |  |
| `WorldService.PreviewWorldConfig` | unary | pending |  |
| `WorldService.ResolveWorldOperation` | unary | pending |  |
| `WorldService.SearchWorldArtifacts` | unary | pending |  |
| `WorldService.UnbindWorld` | unary | pending |  |
| `WorldViewService.GetWorldViewSession` | unary | pending |  |
| `WorldViewService.GetWorldViewStatus` | unary | pending |  |
| `WorldViewService.ListCapabilities` | unary | pending |  |
| `WorldViewService.ListMapOverlays` | unary | pending |  |
| `WorldViewService.ListWorldViewTargets` | unary | pending |  |
| `WorldViewService.SetMapOverlay` | unary | pending |  |
| `WorldViewService.SetPlayerVisibility` | unary | pending |  |

