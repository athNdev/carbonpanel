// SPDX-License-Identifier: MPL-2.0

import { Code, ConnectError } from '@connectrpc/connect';
import { create } from '@bufbuild/protobuf';
import {
	ConfigApplyWindow,
	type DiscardUpdateBatchRequest,
	DiscardUpdateBatchResponseSchema,
	type GetGlobalSettingsRequest,
	GetGlobalSettingsResponseSchema,
	type GetServerConfigRequest,
	GetServerConfigResponseSchema,
	type GetUpdateBatchRequest,
	type SyncGlobalSettingsToServersRequest,
	SyncGlobalSettingsToServersResponseSchema,
	type UpdateGlobalSettingsRequest,
	UpdateGlobalSettingsResponseSchema,
	type UpdateServerConfigRequest,
	UpdateServerConfigResponseSchema,
	type ValidateProviderKeyRequest,
	ValidateProviderKeyResponseSchema
} from '$lib/proto/carbonpanel/v1/config_pb';
import {
	batchToResponse,
	cloneConfigCategories,
	ensureDemoServerSettings,
	type DemoSettingsSessionState,
	type DemoUpdateBatch,
	type DemoUpdateBatchItem
} from './state';

function normalizeWindow(
	window: ConfigApplyWindow,
	applyAtUnix: bigint,
	idleMinutes: number
): { window: ConfigApplyWindow; applyAtUnix: bigint; idleMinutes: number } {
	if (window === ConfigApplyWindow.AT_TIME) {
		if (applyAtUnix <= 0n) {
			throw new ConnectError('apply time is required', Code.InvalidArgument);
		}
		return { window: ConfigApplyWindow.AT_TIME, applyAtUnix, idleMinutes: 0 };
	}
	if (window === ConfigApplyWindow.IDLE) {
		if (idleMinutes <= 0) {
			throw new ConnectError('idle minutes must be positive', Code.InvalidArgument);
		}
		return { window: ConfigApplyWindow.IDLE, applyAtUnix: 0n, idleMinutes };
	}
	return { window: ConfigApplyWindow.NEXT_RESTART, applyAtUnix: 0n, idleMinutes: 0 };
}

function ensureServerConfig(state: DemoSettingsSessionState, serverId: string) {
	if (!ensureDemoServerSettings(state, serverId)) {
		throw new ConnectError('server not found', Code.NotFound);
	}
	const config = state.serverConfigs.get(serverId);
	if (!config) {
		throw new ConnectError('server not found', Code.NotFound);
	}
	return config;
}

function configDiffSummary(updates: Record<string, string>): string {
	const keys = Object.keys(updates).sort();
	if (keys.length === 0) return 'config update';
	return `config: ${keys.join(', ')}`;
}

function sameWindow(
	batch: DemoUpdateBatch,
	window: ConfigApplyWindow,
	applyAtUnix: bigint,
	idleMinutes: number
): boolean {
	return (
		batch.window === window &&
		batch.applyAtUnix === applyAtUnix &&
		batch.idleMinutes === idleMinutes
	);
}

function requireReviewedBatch(
	state: DemoSettingsSessionState,
	serverId: string,
	expectedBatchId: string,
	expectedRevision: bigint
): DemoUpdateBatch {
	const batch = state.batches.get(serverId);
	if (!batch) {
		throw new ConnectError(`no open update batch for server ${serverId}`, Code.FailedPrecondition);
	}
	if (batch.id !== expectedBatchId) {
		throw new ConnectError(
			`batch ${batch.id} is not the reviewed batch ${expectedBatchId}`,
			Code.FailedPrecondition
		);
	}
	if (batch.revision !== expectedRevision) {
		throw new ConnectError(
			`batch ${batch.id} changed since it was reviewed`,
			Code.FailedPrecondition
		);
	}
	return batch;
}

function requireBatchId(expectedBatchId: string): string {
	const id = expectedBatchId.trim();
	if (!id) {
		throw new ConnectError('a batch id is required', Code.FailedPrecondition);
	}
	return id;
}

function applyUpdatesToCategories(
	categories: ReturnType<typeof cloneConfigCategories>,
	updates: Record<string, string>
) {
	for (const [key, value] of Object.entries(updates)) {
		let found = false;
		for (const category of categories) {
			for (const property of category.properties) {
				if (property.key === key) {
					property.value = value;
					found = true;
				}
			}
		}
		if (!found) {
			throw new ConnectError(`unknown config key: ${key}`, Code.InvalidArgument);
		}
	}
}

function hasDiff(
	categories: ReturnType<typeof cloneConfigCategories>,
	updates: Record<string, string>
): boolean {
	for (const [key, value] of Object.entries(updates)) {
		for (const category of categories) {
			for (const property of category.properties) {
				if (property.key === key && property.value !== value) return true;
			}
		}
	}
	return false;
}

function nextBatchId(state: DemoSettingsSessionState): string {
	const id = `batch-demo-${state.nextBatchSeq}`;
	state.nextBatchSeq += 1;
	return id;
}

function nextItemId(state: DemoSettingsSessionState): string {
	const id = `staged-demo-${state.nextItemSeq}`;
	state.nextItemSeq += 1;
	return id;
}

function upsertConfigBatchItem(batch: DemoUpdateBatch, item: DemoUpdateBatchItem) {
	// A staged config diff is represented as one config item in the batch for demo simplicity.
	const existing = batch.items.find((i) => i.kind === 'config');
	if (existing) {
		existing.summary = item.summary;
		existing.action = item.action;
		return;
	}
	batch.items.push(item);
}

export function createDemoConfigHandlers(state: DemoSettingsSessionState) {
	return {
		async getServerConfig(req: GetServerConfigRequest) {
			const categories = ensureServerConfig(state, req.serverId);
			return create(GetServerConfigResponseSchema, {
				categories: cloneConfigCategories(categories)
			});
		},

		async updateServerConfig(req: UpdateServerConfigRequest) {
			const categories = ensureServerConfig(state, req.serverId);
			if (req.updateBatchWindow) {
				if (Object.keys(req.updates).length !== 0) {
					throw new ConnectError(
						'a schedule edit cannot carry config updates',
						Code.InvalidArgument
					);
				}
				const expectedId = requireBatchId(req.expectedBatchId);
				const normalized = normalizeWindow(req.window, req.applyAtUnix, req.idleMinutes);
				const batch = requireReviewedBatch(
					state,
					req.serverId,
					expectedId,
					req.expectedBatchRevision
				);
				if (batch.legacyCron) {
					throw new ConnectError(
						`batch ${batch.id} has an independently scheduled legacy config row; apply or discard it before changing the window`,
						Code.FailedPrecondition
					);
				}
				batch.window = normalized.window;
				batch.applyAtUnix = normalized.applyAtUnix;
				batch.idleMinutes = normalized.idleMinutes;
				batch.revision += 1n;
				return create(UpdateServerConfigResponseSchema, {
					categories: cloneConfigCategories(categories),
					staged: true
				});
			}

			if (req.stage) {
				const normalized = normalizeWindow(req.window, req.applyAtUnix, req.idleMinutes);
				if (!hasDiff(categories, req.updates)) {
					throw new ConnectError('no differences vs current config', Code.InvalidArgument);
				}
				// Validate keys before mutating batch state.
				applyUpdatesToCategories(cloneConfigCategories(categories), req.updates);

				let batch = state.batches.get(req.serverId);
				if (!batch) {
					if (req.expectedBatchId !== '') {
						throw new ConnectError(
							`reviewed batch ${req.expectedBatchId} is no longer open`,
							Code.FailedPrecondition
						);
					}
					batch = {
						id: nextBatchId(state),
						serverId: req.serverId,
						window: normalized.window,
						applyAtUnix: normalized.applyAtUnix,
						idleMinutes: normalized.idleMinutes,
						revision: 0n,
						legacyCron: false,
						items: []
					};
					state.batches.set(req.serverId, batch);
				} else {
					const expectedId = req.expectedBatchId.trim();
					if (expectedId === '') {
						throw new ConnectError(
							`server ${req.serverId} already has an open batch; refresh the batch before staging`,
							Code.FailedPrecondition
						);
					}
					requireReviewedBatch(state, req.serverId, expectedId, req.expectedBatchRevision);
					if (
						!sameWindow(batch, normalized.window, normalized.applyAtUnix, normalized.idleMinutes)
					) {
						throw new ConnectError(
							`batch ${batch.id} window changed since it was reviewed`,
							Code.FailedPrecondition
						);
					}
				}

				upsertConfigBatchItem(batch, {
					id: batch.items.find((i) => i.kind === 'config')?.id ?? nextItemId(state),
					kind: 'config',
					action: 'update',
					summary: configDiffSummary(req.updates)
				});
				// Store staged values on the item for apply simulation. Keep a simple shadow map.
				(batch as DemoUpdateBatch & { stagedConfig?: Record<string, string> }).stagedConfig = {
					...((batch as DemoUpdateBatch & { stagedConfig?: Record<string, string> }).stagedConfig ??
						{}),
					...req.updates
				};
				batch.revision += 1n;

				return create(UpdateServerConfigResponseSchema, {
					categories: cloneConfigCategories(categories),
					staged: true
				});
			}

			// Live update.
			const next = cloneConfigCategories(categories);
			applyUpdatesToCategories(next, req.updates);
			state.serverConfigs.set(req.serverId, next);
			return create(UpdateServerConfigResponseSchema, {
				categories: cloneConfigCategories(next),
				staged: false
			});
		},

		async getUpdateBatch(req: GetUpdateBatchRequest) {
			ensureServerConfig(state, req.serverId);
			const batch = state.batches.get(req.serverId);
			return batchToResponse(batch);
		},

		async discardUpdateBatch(req: DiscardUpdateBatchRequest) {
			ensureServerConfig(state, req.serverId);
			const expectedId = requireBatchId(req.expectedBatchId);
			const batch = requireReviewedBatch(
				state,
				req.serverId,
				expectedId,
				req.expectedBatchRevision
			);
			if (req.itemId === '') {
				state.batches.delete(req.serverId);
				return create(DiscardUpdateBatchResponseSchema, {});
			}
			const index = batch.items.findIndex((item) => item.id === req.itemId);
			if (index < 0) {
				throw new ConnectError('staged item not found', Code.NotFound);
			}
			const [removed] = batch.items.splice(index, 1);
			if (removed.kind === 'config') {
				delete (batch as DemoUpdateBatch & { stagedConfig?: Record<string, string> }).stagedConfig;
			}
			batch.revision += 1n;
			if (batch.items.length === 0) {
				state.batches.delete(req.serverId);
			}
			return create(DiscardUpdateBatchResponseSchema, {});
		},

		async getGlobalSettings(_req: GetGlobalSettingsRequest) {
			return create(GetGlobalSettingsResponseSchema, {
				categories: cloneConfigCategories(state.globalSettings)
			});
		},

		async updateGlobalSettings(req: UpdateGlobalSettingsRequest) {
			const next = cloneConfigCategories(state.globalSettings);
			applyUpdatesToCategories(next, req.updates);
			state.globalSettings = next;
			return create(UpdateGlobalSettingsResponseSchema, {
				categories: cloneConfigCategories(next)
			});
		},

		async syncGlobalSettingsToServers(req: SyncGlobalSettingsToServersRequest) {
			// Copy matching global keys (all keys, or OPS/whitelist only) into
			// each server's in-memory config. Server-specific keys that do not
			// exist globally are left alone.
			const syncable = (key: string) =>
				!req.opsAndWhitelistOnly || key === 'OPS' || key === 'WHITELIST';
			let updatedServers = 0;
			for (const [serverId, categories] of state.serverConfigs) {
				const next = cloneConfigCategories(categories);
				let changed = false;
				for (const category of state.globalSettings) {
					for (const globalProperty of category.properties) {
						if (!syncable(globalProperty.key)) continue;
						for (const serverCategory of next) {
							for (const property of serverCategory.properties) {
								if (
									property.key === globalProperty.key &&
									property.value !== globalProperty.value
								) {
									property.value = globalProperty.value;
									changed = true;
								}
							}
						}
					}
				}
				if (changed) {
					state.serverConfigs.set(serverId, next);
					updatedServers += 1;
				}
			}
			return create(SyncGlobalSettingsToServersResponseSchema, {
				updatedServersCount: updatedServers,
				message:
					updatedServers > 0
						? `Demo sync updated ${updatedServers} server(s).`
						: 'Demo sync found no changed server settings.'
			});
		},

		async validateProviderKey(req: ValidateProviderKeyRequest) {
			const provider = req.provider.trim().toLowerCase();
			if (provider !== 'curseforge' && provider !== 'modrinth') {
				return create(ValidateProviderKeyResponseSchema, {
					valid: false,
					message: 'Unsupported provider.'
				});
			}
			// There is no provider egress in the demo, so claiming a key works
			// would be a success without doing the work.
			return create(ValidateProviderKeyResponseSchema, {
				valid: false,
				message: `${provider} key validation is unavailable in the public demo.`
			});
		}
	};
}

export type DemoConfigHandlers = ReturnType<typeof createDemoConfigHandlers>;

function commitDemoUpdateBatch(state: DemoSettingsSessionState, serverId: string): boolean {
	const batch = state.batches.get(serverId);
	if (!batch) return false;
	if (batch.stagedConfig) {
		const categories = ensureServerConfig(state, serverId);
		const next = cloneConfigCategories(categories);
		applyUpdatesToCategories(next, batch.stagedConfig);
		state.serverConfigs.set(serverId, next);
	}
	state.batches.delete(serverId);
	return true;
}

/** Apply-now: commit the open batch regardless of its reviewed window. */
export function applyDemoUpdateBatch(state: DemoSettingsSessionState, serverId: string): boolean {
	return commitDemoUpdateBatch(state, serverId);
}

/**
 * Apply on a fleet start/restart. Only NEXT_RESTART batches are committed;
 * AT_TIME and IDLE stay staged so the demo never claims an early apply.
 */
export function applyDemoNextRestartBatch(
	state: DemoSettingsSessionState,
	serverId: string
): boolean {
	const batch = state.batches.get(serverId);
	if (!batch || batch.window !== ConfigApplyWindow.NEXT_RESTART) return false;
	return commitDemoUpdateBatch(state, serverId);
}
