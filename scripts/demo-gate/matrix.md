# Public demo coverage matrix

Generated from `proto/carbonpanel/v1` and `web/carbon-panel/src/routes` by
`node scripts/demo-gate/run.mjs --update-matrix`. Do not edit by hand.

Design baseline: `40bc3a0e09675299195bda5a9083c84289c3cfac`

- Routes: 21
- Services: 28
- Generated methods: 256 (80 modeled, 176 unavailable, 0 pending)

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
| `ActivityService.ListActivityLogs` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (audit log history is not seeded in the synthetic session) |
| `AuthService.ChangePassword` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (credential, invite, token, OIDC and recovery flows are outside the synthetic session) |
| `AuthService.CreateAPIToken` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (credential, invite, token, OIDC and recovery flows are outside the synthetic session) |
| `AuthService.CreateInvite` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (credential, invite, token, OIDC and recovery flows are outside the synthetic session) |
| `AuthService.DeleteAPIToken` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (credential, invite, token, OIDC and recovery flows are outside the synthetic session) |
| `AuthService.DeleteInvite` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (credential, invite, token, OIDC and recovery flows are outside the synthetic session) |
| `AuthService.GetAuthConfig` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (credential, invite, token, OIDC and recovery flows are outside the synthetic session) |
| `AuthService.GetAuthStatus` | unary | modeled | web/carbon-panel/src/lib/public-demo/boot.ts#AuthService.getAuthStatus |
| `AuthService.GetCurrentUser` | unary | modeled | web/carbon-panel/src/lib/public-demo/boot.ts#AuthService.getCurrentUser |
| `AuthService.GetInvite` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (credential, invite, token, OIDC and recovery flows are outside the synthetic session) |
| `AuthService.GetOIDCLoginURL` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (credential, invite, token, OIDC and recovery flows are outside the synthetic session) |
| `AuthService.ListAPITokens` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (credential, invite, token, OIDC and recovery flows are outside the synthetic session) |
| `AuthService.ListInvites` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (credential, invite, token, OIDC and recovery flows are outside the synthetic session) |
| `AuthService.Login` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (credential, invite, token, OIDC and recovery flows are outside the synthetic session) |
| `AuthService.Logout` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (credential, invite, token, OIDC and recovery flows are outside the synthetic session) |
| `AuthService.Register` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (credential, invite, token, OIDC and recovery flows are outside the synthetic session) |
| `AuthService.UpdateAuthSettings` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (credential, invite, token, OIDC and recovery flows are outside the synthetic session) |
| `AuthService.UseRecoveryKey` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (credential, invite, token, OIDC and recovery flows are outside the synthetic session) |
| `AuthService.ValidateInvite` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (credential, invite, token, OIDC and recovery flows are outside the synthetic session) |
| `BackupService.CreateBackup` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no backup store is modeled) |
| `BackupService.DeleteBackup` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no backup store is modeled) |
| `BackupService.ListBackups` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no backup store is modeled) |
| `BackupService.RestoreBackup` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no backup store is modeled) |
| `BackupService.SetBackupLocked` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no backup store is modeled) |
| `BlueprintService.GetBlueprint` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no blueprint fixtures are modeled) |
| `BlueprintService.ListBlueprints` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no blueprint fixtures are modeled) |
| `ConfigService.DiscardUpdateBatch` | unary | modeled | web/carbon-panel/src/lib/public-demo/settings/config.ts#createDemoConfigHandlers.discardUpdateBatch |
| `ConfigService.GetGlobalSettings` | unary | modeled | web/carbon-panel/src/lib/public-demo/settings/config.ts#createDemoConfigHandlers.getGlobalSettings |
| `ConfigService.GetServerConfig` | unary | modeled | web/carbon-panel/src/lib/public-demo/settings/config.ts#createDemoConfigHandlers.getServerConfig |
| `ConfigService.GetUpdateBatch` | unary | modeled | web/carbon-panel/src/lib/public-demo/settings/config.ts#createDemoConfigHandlers.getUpdateBatch |
| `ConfigService.SyncGlobalSettingsToServers` | unary | modeled | web/carbon-panel/src/lib/public-demo/settings/config.ts#createDemoConfigHandlers.syncGlobalSettingsToServers |
| `ConfigService.UpdateGlobalSettings` | unary | modeled | web/carbon-panel/src/lib/public-demo/settings/config.ts#createDemoConfigHandlers.updateGlobalSettings |
| `ConfigService.UpdateServerConfig` | unary | modeled | web/carbon-panel/src/lib/public-demo/settings/config.ts#createDemoConfigHandlers.updateServerConfig |
| `ConfigService.ValidateProviderKey` | unary | modeled | web/carbon-panel/src/lib/public-demo/settings/config.ts#createDemoConfigHandlers.validateProviderKey |
| `DatapackService.DeleteDatapack` | unary | modeled | web/carbon-panel/src/lib/public-demo/content/catalog-service.ts#DemoCatalogService.deleteDatapack |
| `DatapackService.InstallDatapack` | unary | modeled | web/carbon-panel/src/lib/public-demo/content/catalog-service.ts#DemoCatalogService.installDatapack |
| `DatapackService.ListDatapacks` | unary | modeled | web/carbon-panel/src/lib/public-demo/content/catalog-service.ts#DemoCatalogService.listDatapacks |
| `DatapackService.SearchDatapacks` | unary | modeled | web/carbon-panel/src/lib/public-demo/content/catalog-service.ts#DemoCatalogService.searchDatapacks |
| `DatapackService.UploadDatapack` | unary | modeled | web/carbon-panel/src/lib/public-demo/content/catalog-service.ts#DemoCatalogService.uploadDatapack |
| `FileService.CloseStream` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no FileService handler is registered; the in-memory file store is not wired to RPC) |
| `FileService.CopyFile` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no FileService handler is registered; the in-memory file store is not wired to RPC) |
| `FileService.CreateArchive` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no FileService handler is registered; the in-memory file store is not wired to RPC) |
| `FileService.CreateFolder` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no FileService handler is registered; the in-memory file store is not wired to RPC) |
| `FileService.DeleteFile` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no FileService handler is registered; the in-memory file store is not wired to RPC) |
| `FileService.DownloadArchive` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no FileService handler is registered; the in-memory file store is not wired to RPC) |
| `FileService.DownloadRemoteArchive` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no FileService handler is registered; the in-memory file store is not wired to RPC) |
| `FileService.ExportWorld` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no FileService handler is registered; the in-memory file store is not wired to RPC) |
| `FileService.ExtractArchive` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no FileService handler is registered; the in-memory file store is not wired to RPC) |
| `FileService.GetExtractionStatus` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no FileService handler is registered; the in-memory file store is not wired to RPC) |
| `FileService.GetFile` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no FileService handler is registered; the in-memory file store is not wired to RPC) |
| `FileService.GetRemoteArchiveProgress` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no FileService handler is registered; the in-memory file store is not wired to RPC) |
| `FileService.InitFileDownload` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no FileService handler is registered; the in-memory file store is not wired to RPC) |
| `FileService.ListFiles` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no FileService handler is registered; the in-memory file store is not wired to RPC) |
| `FileService.MoveFile` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no FileService handler is registered; the in-memory file store is not wired to RPC) |
| `FileService.OpenStream` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no FileService handler is registered; the in-memory file store is not wired to RPC) |
| `FileService.ReadStreamFrame` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no FileService handler is registered; the in-memory file store is not wired to RPC) |
| `FileService.RenameFile` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no FileService handler is registered; the in-memory file store is not wired to RPC) |
| `FileService.SaveUploadedFile` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no FileService handler is registered; the in-memory file store is not wired to RPC) |
| `FileService.UpdateFile` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no FileService handler is registered; the in-memory file store is not wired to RPC) |
| `MinecraftService.GetDockerImages` | unary | modeled | web/carbon-panel/src/lib/public-demo/fleet/minecraft.ts#demoMinecraftHandlers.getDockerImages |
| `MinecraftService.GetLoaderVersions` | unary | modeled | web/carbon-panel/src/lib/public-demo/fleet/minecraft.ts#demoMinecraftHandlers.getLoaderVersions |
| `MinecraftService.GetMinecraftVersions` | unary | modeled | web/carbon-panel/src/lib/public-demo/fleet/minecraft.ts#demoMinecraftHandlers.getMinecraftVersions |
| `MinecraftService.GetModLoaders` | unary | modeled | web/carbon-panel/src/lib/public-demo/fleet/minecraft.ts#demoMinecraftHandlers.getModLoaders |
| `ModBrowseService.GetModVersions` | unary | modeled | web/carbon-panel/src/lib/public-demo/content/catalog-service.ts#DemoCatalogService.getModVersions |
| `ModBrowseService.InstallMods` | unary | modeled | web/carbon-panel/src/lib/public-demo/content/catalog-service.ts#DemoCatalogService.installMods |
| `ModBrowseService.SearchMods` | unary | modeled | web/carbon-panel/src/lib/public-demo/content/catalog-service.ts#DemoCatalogService.searchMods |
| `ModService.DeleteMod` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no installed-mod service is modeled) |
| `ModService.GetFabricOptimizationStack` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no installed-mod service is modeled) |
| `ModService.GetMod` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no installed-mod service is modeled) |
| `ModService.ImportUploadedMod` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no installed-mod service is modeled) |
| `ModService.InstallFabricOptimizationStack` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no installed-mod service is modeled) |
| `ModService.ListMods` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no installed-mod service is modeled) |
| `ModService.UpdateMod` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no installed-mod service is modeled) |
| `ModpackService.DeleteModpack` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (remote indexer, import and sync operations are outside the synthetic catalog) |
| `ModpackService.GetIndexerStatus` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (remote indexer, import and sync operations are outside the synthetic catalog) |
| `ModpackService.GetModpack` | unary | modeled | web/carbon-panel/src/lib/public-demo/fleet/minecraft.ts#demoModpackHandlers.getModpack |
| `ModpackService.GetModpackBySlug` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (remote indexer, import and sync operations are outside the synthetic catalog) |
| `ModpackService.GetModpackByURL` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (remote indexer, import and sync operations are outside the synthetic catalog) |
| `ModpackService.GetModpackConfig` | unary | modeled | web/carbon-panel/src/lib/public-demo/fleet/minecraft.ts#demoModpackHandlers.getModpackConfig |
| `ModpackService.GetModpackFiles` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (remote indexer, import and sync operations are outside the synthetic catalog) |
| `ModpackService.GetModpackVersions` | unary | modeled | web/carbon-panel/src/lib/public-demo/fleet/minecraft.ts#demoModpackHandlers.getModpackVersions |
| `ModpackService.ImportRemoteModpack` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (remote indexer, import and sync operations are outside the synthetic catalog) |
| `ModpackService.ImportUploadedModpack` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (remote indexer, import and sync operations are outside the synthetic catalog) |
| `ModpackService.ListFavorites` | unary | modeled | web/carbon-panel/src/lib/public-demo/fleet/minecraft.ts#demoModpackHandlers.listFavorites |
| `ModpackService.SearchModpacks` | unary | modeled | web/carbon-panel/src/lib/public-demo/fleet/minecraft.ts#demoModpackHandlers.searchModpacks |
| `ModpackService.SyncModpackFiles` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (remote indexer, import and sync operations are outside the synthetic catalog) |
| `ModpackService.SyncModpacks` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (remote indexer, import and sync operations are outside the synthetic catalog) |
| `ModpackService.ToggleFavorite` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (remote indexer, import and sync operations are outside the synthetic catalog) |
| `ModuleService.CreateModule` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (modules are not modeled) |
| `ModuleService.CreateModuleTemplate` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (modules are not modeled) |
| `ModuleService.DeleteModule` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (modules are not modeled) |
| `ModuleService.DeleteModuleTemplate` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (modules are not modeled) |
| `ModuleService.GetAvailableAliases` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (modules are not modeled) |
| `ModuleService.GetModule` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (modules are not modeled) |
| `ModuleService.GetModuleLogs` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (modules are not modeled) |
| `ModuleService.GetModuleTemplate` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (modules are not modeled) |
| `ModuleService.GetNextAvailableModulePort` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (modules are not modeled) |
| `ModuleService.GetResolvedAliases` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (modules are not modeled) |
| `ModuleService.ListModuleTemplates` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (modules are not modeled) |
| `ModuleService.ListModules` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (modules are not modeled) |
| `ModuleService.RecreateModule` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (modules are not modeled) |
| `ModuleService.RestartModule` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (modules are not modeled) |
| `ModuleService.StartModule` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (modules are not modeled) |
| `ModuleService.StopModule` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (modules are not modeled) |
| `ModuleService.UpdateModule` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (modules are not modeled) |
| `ModuleService.UpdateModuleTemplate` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (modules are not modeled) |
| `NodeControlService.AckOperation` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (node enrollment and control belong to a live cluster) |
| `NodeControlService.BeginEnrollmentChallenge` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (node enrollment and control belong to a live cluster) |
| `NodeControlService.ClaimEnrollment` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (node enrollment and control belong to a live cluster) |
| `NodeControlService.CreateEnrollment` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (node enrollment and control belong to a live cluster) |
| `NodeControlService.DispatchOperation` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (node enrollment and control belong to a live cluster) |
| `NodeControlService.NegotiateVersion` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (node enrollment and control belong to a live cluster) |
| `NodeControlService.OpenControlSession` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (node enrollment and control belong to a live cluster) |
| `NodeControlService.ReportHealth` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (node enrollment and control belong to a live cluster) |
| `NodeControlService.ReportPreflight` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (node enrollment and control belong to a live cluster) |
| `NodeControlService.RevokeCredential` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (node enrollment and control belong to a live cluster) |
| `NodeService.CreateNode` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (node registry writes and scanning are not modeled) |
| `NodeService.DeleteNode` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (node registry writes and scanning are not modeled) |
| `NodeService.GetNode` | unary | modeled | web/carbon-panel/src/lib/public-demo/fleet/fleet.ts#nodeService.getNode |
| `NodeService.ListNodes` | unary | modeled | web/carbon-panel/src/lib/public-demo/fleet/fleet.ts#nodeService.listNodes |
| `NodeService.PingNode` | unary | modeled | web/carbon-panel/src/lib/public-demo/fleet/fleet.ts#nodeService.pingNode |
| `NodeService.ScanNodes` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (node registry writes and scanning are not modeled) |
| `NodeService.UpdateNode` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (node registry writes and scanning are not modeled) |
| `OperationService.GetOperation` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no operation journal is modeled) |
| `OperationService.ListOperations` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no operation journal is modeled) |
| `OperationService.ResolveOperation` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (no operation journal is modeled) |
| `PackwizService.AddPackMod` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (packwiz pack editing is not modeled) |
| `PackwizService.AddUrlMod` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (packwiz pack editing is not modeled) |
| `PackwizService.BatchPackMods` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (packwiz pack editing is not modeled) |
| `PackwizService.CheckUpdates` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (packwiz pack editing is not modeled) |
| `PackwizService.ClonePack` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (packwiz pack editing is not modeled) |
| `PackwizService.DeletePack` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (packwiz pack editing is not modeled) |
| `PackwizService.DeletePackMod` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (packwiz pack editing is not modeled) |
| `PackwizService.GetPack` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (packwiz pack editing is not modeled) |
| `PackwizService.ListPacks` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (packwiz pack editing is not modeled) |
| `PackwizService.RefreshPack` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (packwiz pack editing is not modeled) |
| `PackwizService.UpdatePackMod` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (packwiz pack editing is not modeled) |
| `PlayerService.BanPlayer` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (player administration is not modeled) |
| `PlayerService.BulkPlayerAction` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (player administration is not modeled) |
| `PlayerService.GetPlayer` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (player administration is not modeled) |
| `PlayerService.GetPlayerDeepData` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (player administration is not modeled) |
| `PlayerService.GetPlayerSkin` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (player administration is not modeled) |
| `PlayerService.KickPlayer` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (player administration is not modeled) |
| `PlayerService.ListPlayerAccess` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (player administration is not modeled) |
| `PlayerService.ListPlayerCapabilities` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (player administration is not modeled) |
| `PlayerService.ListPlayerHistory` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (player administration is not modeled) |
| `PlayerService.ListPlayerSessions` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (player administration is not modeled) |
| `PlayerService.ListPlayers` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (player administration is not modeled) |
| `PlayerService.LookupPlayer` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (player administration is not modeled) |
| `PlayerService.PardonPlayer` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (player administration is not modeled) |
| `PlayerService.RefreshPlayerSkin` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (player administration is not modeled) |
| `PlayerService.SetOperator` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (player administration is not modeled) |
| `PlayerService.SetWhitelistEntry` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (player administration is not modeled) |
| `PlayerService.UndoPlayerAction` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (player administration is not modeled) |
| `ProxyService.CreateProxyListener` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (proxy configuration is not modeled) |
| `ProxyService.DeleteProxyListener` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (proxy configuration is not modeled) |
| `ProxyService.GetProxyListeners` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (proxy configuration is not modeled) |
| `ProxyService.GetProxyRoutes` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (proxy configuration is not modeled) |
| `ProxyService.GetProxyStatus` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (proxy configuration is not modeled) |
| `ProxyService.GetServerRouting` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (proxy configuration is not modeled) |
| `ProxyService.GetVelocitySecret` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (proxy configuration is not modeled) |
| `ProxyService.RotateVelocitySecret` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (proxy configuration is not modeled) |
| `ProxyService.SyncVelocitySecretToServer` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (proxy configuration is not modeled) |
| `ProxyService.UpdateProxyConfig` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (proxy configuration is not modeled) |
| `ProxyService.UpdateProxyListener` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (proxy configuration is not modeled) |
| `ProxyService.UpdateServerRouting` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (proxy configuration is not modeled) |
| `RoleService.AssignRole` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (role administration is not modeled) |
| `RoleService.CreateRole` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (role administration is not modeled) |
| `RoleService.DeleteRole` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (role administration is not modeled) |
| `RoleService.GetPermissionMatrix` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (role administration is not modeled) |
| `RoleService.GetRole` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (role administration is not modeled) |
| `RoleService.GetUserRoles` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (role administration is not modeled) |
| `RoleService.ListRoles` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (role administration is not modeled) |
| `RoleService.UnassignRole` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (role administration is not modeled) |
| `RoleService.UpdatePermissions` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (role administration is not modeled) |
| `RoleService.UpdateRole` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (role administration is not modeled) |
| `ServerService.ClearServerLogs` | unary | modeled | web/carbon-panel/src/lib/public-demo/fleet/fleet.ts#serverService.clearServerLogs |
| `ServerService.CreateServer` | unary | modeled | web/carbon-panel/src/lib/public-demo/fleet/fleet.ts#serverService.createServer |
| `ServerService.DeepSleepServer` | unary | modeled | web/carbon-panel/src/lib/public-demo/fleet/fleet.ts#serverService.deepSleepServer |
| `ServerService.DeleteServer` | unary | modeled | web/carbon-panel/src/lib/public-demo/fleet/fleet.ts#serverService.deleteServer |
| `ServerService.ExportServerArchive` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (archive, migration, update and MCLogs writes are outside the synthetic fleet) |
| `ServerService.GetNextAvailablePort` | unary | modeled | web/carbon-panel/src/lib/public-demo/fleet/fleet.ts#serverService.getNextAvailablePort |
| `ServerService.GetServer` | unary | modeled | web/carbon-panel/src/lib/public-demo/fleet/fleet.ts#serverService.getServer |
| `ServerService.GetServerLogs` | unary | modeled | web/carbon-panel/src/lib/public-demo/fleet/fleet.ts#serverService.getServerLogs |
| `ServerService.ListServerPlayers` | unary | modeled | web/carbon-panel/src/lib/public-demo/fleet/fleet.ts#serverService.listServerPlayers |
| `ServerService.ListServers` | unary | modeled | web/carbon-panel/src/lib/public-demo/fleet/fleet.ts#serverService.listServers |
| `ServerService.MigrateServer` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (archive, migration, update and MCLogs writes are outside the synthetic fleet) |
| `ServerService.PauseServer` | unary | modeled | web/carbon-panel/src/lib/public-demo/fleet/fleet.ts#serverService.pauseServer |
| `ServerService.PreviewServerArchive` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (archive, migration, update and MCLogs writes are outside the synthetic fleet) |
| `ServerService.RecreateServer` | unary | modeled | web/carbon-panel/src/lib/public-demo/fleet/fleet.ts#serverService.recreateServer |
| `ServerService.RestartServer` | unary | modeled | web/carbon-panel/src/lib/public-demo/fleet/fleet.ts#serverService.restartServer |
| `ServerService.SendCommand` | unary | modeled | web/carbon-panel/src/lib/public-demo/fleet/fleet.ts#serverService.sendCommand |
| `ServerService.StageServerRuntimeUpdate` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — StageServerRuntimeUpdate is not registered by the post-restack demo runtime; the Connect router fails closed with Code.Unimplemented (timed/idle runtime staging is not simulated; NEXT_RESTART batches use ConfigService.UpdateServerConfig) |
| `ServerService.StartServer` | unary | modeled | web/carbon-panel/src/lib/public-demo/fleet/fleet.ts#serverService.startServer |
| `ServerService.StopServer` | unary | modeled | web/carbon-panel/src/lib/public-demo/fleet/fleet.ts#serverService.stopServer |
| `ServerService.UpdateServer` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (archive, migration, update and MCLogs writes are outside the synthetic fleet) |
| `ServerService.UploadToMCLogs` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (archive, migration, update and MCLogs writes are outside the synthetic fleet) |
| `StagedConfigService.ApplyStagedChange` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (staged changes use ConfigService batches; no StagedConfigService handler is registered) |
| `StagedConfigService.DiscardStagedChange` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (staged changes use ConfigService batches; no StagedConfigService handler is registered) |
| `StagedConfigService.ListStagedChanges` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (staged changes use ConfigService batches; no StagedConfigService handler is registered) |
| `StagedConfigService.RollbackStagedChange` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (staged changes use ConfigService batches; no StagedConfigService handler is registered) |
| `StagedConfigService.StageConfigChange` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (staged changes use ConfigService batches; no StagedConfigService handler is registered) |
| `SubuserService.ListSubusers` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (subuser management is not modeled) |
| `SubuserService.RemoveSubuser` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (subuser management is not modeled) |
| `SubuserService.SetSubuser` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (subuser management is not modeled) |
| `SupportService.DownloadSupportBundle` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (support bundle and log export are not modeled) |
| `SupportService.GenerateSupportBundle` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (support bundle and log export are not modeled) |
| `SupportService.GetApplicationLogs` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (support bundle and log export are not modeled) |
| `SupportService.UploadSupportBundle` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (support bundle and log export are not modeled) |
| `TaskService.CancelExecution` | unary | modeled | web/carbon-panel/src/lib/public-demo/settings/tasks.ts#createDemoTaskHandlers.cancelExecution |
| `TaskService.CreateTask` | unary | modeled | web/carbon-panel/src/lib/public-demo/settings/tasks.ts#createDemoTaskHandlers.createTask |
| `TaskService.DeleteTask` | unary | modeled | web/carbon-panel/src/lib/public-demo/settings/tasks.ts#createDemoTaskHandlers.deleteTask |
| `TaskService.GetSchedulerStatus` | unary | modeled | web/carbon-panel/src/lib/public-demo/settings/tasks.ts#createDemoTaskHandlers.getSchedulerStatus |
| `TaskService.GetTask` | unary | modeled | web/carbon-panel/src/lib/public-demo/settings/tasks.ts#createDemoTaskHandlers.getTask |
| `TaskService.GetTaskExecution` | unary | modeled | web/carbon-panel/src/lib/public-demo/settings/tasks.ts#createDemoTaskHandlers.getTaskExecution |
| `TaskService.ListServerExecutions` | unary | modeled | web/carbon-panel/src/lib/public-demo/settings/tasks.ts#createDemoTaskHandlers.listServerExecutions |
| `TaskService.ListTaskExecutions` | unary | modeled | web/carbon-panel/src/lib/public-demo/settings/tasks.ts#createDemoTaskHandlers.listTaskExecutions |
| `TaskService.ListTasks` | unary | modeled | web/carbon-panel/src/lib/public-demo/settings/tasks.ts#createDemoTaskHandlers.listTasks |
| `TaskService.ToggleTask` | unary | modeled | web/carbon-panel/src/lib/public-demo/settings/tasks.ts#createDemoTaskHandlers.toggleTask |
| `TaskService.TriggerTask` | unary | modeled | web/carbon-panel/src/lib/public-demo/settings/tasks.ts#createDemoTaskHandlers.triggerTask |
| `TaskService.UpdateTask` | unary | modeled | web/carbon-panel/src/lib/public-demo/settings/tasks.ts#createDemoTaskHandlers.updateTask |
| `UploadService.CancelUpload` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (upload sessions are not modeled) |
| `UploadService.GetUploadStatus` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (upload sessions are not modeled) |
| `UploadService.InitUpload` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (upload sessions are not modeled) |
| `UploadService.UploadChunk` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (upload sessions are not modeled) |
| `UserService.BeginOIDCLink` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (user administration is not modeled) |
| `UserService.CreateUser` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (user administration is not modeled) |
| `UserService.DeleteUser` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (user administration is not modeled) |
| `UserService.GetUser` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (user administration is not modeled) |
| `UserService.ListUsers` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (user administration is not modeled) |
| `UserService.UpdateUser` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (user administration is not modeled) |
| `WorldService.BindWorld` | unary | modeled | web/carbon-panel/src/lib/public-demo/content/register.ts#createWorldService.bindWorld |
| `WorldService.CheckCompatibility` | unary | modeled | web/carbon-panel/src/lib/public-demo/content/register.ts#createWorldService.checkCompatibility |
| `WorldService.CreateWorldFromConfig` | unary | modeled | web/carbon-panel/src/lib/public-demo/content/register.ts#createWorldService.createWorldFromConfig |
| `WorldService.GetBinding` | unary | modeled | web/carbon-panel/src/lib/public-demo/content/register.ts#createWorldService.getBinding |
| `WorldService.GetImportJob` | unary | modeled | web/carbon-panel/src/lib/public-demo/content/register.ts#createWorldService.getImportJob |
| `WorldService.GetProviderCapabilities` | unary | modeled | web/carbon-panel/src/lib/public-demo/content/register.ts#createWorldService.getProviderCapabilities |
| `WorldService.GetRevision` | unary | modeled | web/carbon-panel/src/lib/public-demo/content/register.ts#createWorldService.getRevision |
| `WorldService.GetWorldConfigSchema` | unary | modeled | web/carbon-panel/src/lib/public-demo/content/register.ts#createWorldService.getWorldConfigSchema |
| `WorldService.GetWorldEntry` | unary | modeled | web/carbon-panel/src/lib/public-demo/content/register.ts#createWorldService.getWorldEntry |
| `WorldService.ImportWorld` | unary | modeled | web/carbon-panel/src/lib/public-demo/content/register.ts#createWorldService.importWorld |
| `WorldService.ListBindings` | unary | modeled | web/carbon-panel/src/lib/public-demo/content/register.ts#createWorldService.listBindings |
| `WorldService.ListImportJobs` | unary | modeled | web/carbon-panel/src/lib/public-demo/content/register.ts#createWorldService.listImportJobs |
| `WorldService.ListRevisions` | unary | modeled | web/carbon-panel/src/lib/public-demo/content/register.ts#createWorldService.listRevisions |
| `WorldService.ListWorldEntries` | unary | modeled | web/carbon-panel/src/lib/public-demo/content/register.ts#createWorldService.listWorldEntries |
| `WorldService.PreviewWorldConfig` | unary | modeled | web/carbon-panel/src/lib/public-demo/content/register.ts#createWorldService.previewWorldConfig |
| `WorldService.ResolveWorldOperation` | unary | unavailable | web/carbon-panel/src/lib/public-demo/content/world-library-service.ts#DemoWorldLibraryServiceImpl.resolveWorldOperation — explicit Code.Unimplemented guard; the demo has no operation journal |
| `WorldService.SearchWorldArtifacts` | unary | modeled | web/carbon-panel/src/lib/public-demo/content/register.ts#createWorldService.searchWorldArtifacts |
| `WorldService.UnbindWorld` | unary | modeled | web/carbon-panel/src/lib/public-demo/content/register.ts#createWorldService.unbindWorld |
| `WorldViewService.GetWorldViewSession` | unary | modeled | web/carbon-panel/src/lib/public-demo/content/worldview-service.ts#DemoWorldViewServiceImpl.getWorldViewSession |
| `WorldViewService.GetWorldViewStatus` | unary | modeled | web/carbon-panel/src/lib/public-demo/content/worldview-service.ts#DemoWorldViewServiceImpl.getWorldViewStatus |
| `WorldViewService.ListCapabilities` | unary | modeled | web/carbon-panel/src/lib/public-demo/content/worldview-service.ts#DemoWorldViewServiceImpl.listCapabilities |
| `WorldViewService.ListMapOverlays` | unary | modeled | web/carbon-panel/src/lib/public-demo/content/worldview-service.ts#DemoWorldViewServiceImpl.listMapOverlays |
| `WorldViewService.ListWorldViewTargets` | unary | modeled | web/carbon-panel/src/lib/public-demo/content/worldview-service.ts#DemoWorldViewServiceImpl.listWorldViewTargets |
| `WorldViewService.SetMapOverlay` | unary | modeled | web/carbon-panel/src/lib/public-demo/content/worldview-service.ts#DemoWorldViewServiceImpl.setMapOverlay |
| `WorldViewService.SetPlayerVisibility` | unary | unavailable | web/carbon-panel/src/lib/public-demo/transport.ts — no typed handler is registered; the Connect router fails closed with Code.Unimplemented (player visibility is not modeled by the demo world-view workspace) |

