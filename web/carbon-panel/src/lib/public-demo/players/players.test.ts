// SPDX-License-Identifier: MPL-2.0
// Focused contract for the public demo's read-only PlayerService surface.
// These exercise the same typed handlers the demo runtime mounts, including
// the fleet player sample and the typed refusal of every mutation.

import test from 'node:test';
import assert from 'node:assert/strict';
import { create } from '@bufbuild/protobuf';
import { Code, ConnectError, createClient, createRouterTransport } from '@connectrpc/connect';
import {
	BanPlayerRequestSchema,
	BulkPlayerActionRequestSchema,
	GetPlayerDeepDataRequestSchema,
	GetPlayerRequestSchema,
	GetPlayerSkinRequestSchema,
	KickPlayerRequestSchema,
	ListPlayerAccessRequestSchema,
	ListPlayerCapabilitiesRequestSchema,
	ListPlayerHistoryRequestSchema,
	ListPlayerSessionsRequestSchema,
	ListPlayersRequestSchema,
	LookupPlayerRequestSchema,
	PardonPlayerRequestSchema,
	PlayerCapability,
	PlayerDataSource,
	PlayerLookupStatus,
	PlayerPresence,
	PlayerService,
	PlayerSupportState,
	RefreshPlayerSkinRequestSchema,
	SetOperatorRequestSchema,
	SetWhitelistEntryRequestSchema,
	UndoPlayerActionRequestSchema
} from '../../proto/carbonpanel/v1/player_pb';
import {
	ListServerPlayersRequestSchema,
	StopServerRequestSchema
} from '../../proto/carbonpanel/v1/server_pb';
import type { DemoServerServiceHandlers } from '../fleet/types';
import { registerPublicDemoFleet } from '../fleet/register';
import { PublicDemoRuntime } from '../runtime';
import { DEMO_PLAYER_IDENTITY_KEYS } from './fixtures';
import { registerPublicDemoPlayers } from './register';
import { createDemoPlayerService, type DemoPlayerService } from './service';

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];

function playerImplementation(runtime: PublicDemoRuntime): DemoPlayerService {
	const registration = runtime
		.getServiceRegistrations()
		.find((entry) => entry.service.typeName === PlayerService.typeName);
	assert.ok(registration, 'PlayerService is registered');
	return registration.implementation as unknown as DemoPlayerService;
}

function summarySnapshot(service: DemoPlayerService) {
	return service
		.listPlayers(create(ListPlayersRequestSchema, { sortBy: 'name' }))
		.players.map((player) => ({
			identityKey: player.ref?.identityKey,
			name: player.ref?.name,
			uuid: player.ref?.uuid,
			serverId: player.serverId,
			presence: player.presence,
			whitelisted: player.whitelisted,
			operator: player.operator,
			banned: player.banned,
			skinRef: player.skinRef
		}));
}

test('player fixtures are deterministic and use the demo server identities', () => {
	const first = createDemoPlayerService();
	const second = createDemoPlayerService();
	assert.deepEqual(summarySnapshot(first), summarySnapshot(second));

	const players = first.listPlayers(create(ListPlayersRequestSchema, {})).players;
	assert.deepEqual(
		players.map((player) => player.ref?.identityKey).sort(),
		[...DEMO_PLAYER_IDENTITY_KEYS].sort()
	);
	for (const player of players) {
		assert.equal(player.serverId, 'demo-server-vanilla');
		assert.match(
			player.ref?.uuid ?? '',
			/^[0-9a-f]{8}-[0-9a-f]{4}-3[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
		);
		assert.equal(player.skinAvailable, true);
		assert.equal(player.skinRef, `demo-skin-${player.ref?.identityKey}`);
	}
});

test('ListPlayers, LookupPlayer and GetPlayer read back one coherent identity', () => {
	const service = createDemoPlayerService();
	const roster = service.listPlayers(create(ListPlayersRequestSchema, { query: 'demo_ada' }));
	assert.equal(roster.players.length, 1);
	const summary = roster.players[0]!;
	assert.equal(summary.ref?.name, 'demo_ada');
	assert.equal(summary.presence, PlayerPresence.RECENTLY_SEEN);
	assert.equal(summary.whitelisted, true);

	const lookup = service.lookupPlayer(
		create(LookupPlayerRequestSchema, { query: 'demo_ada', includeSkin: true })
	);
	assert.equal(lookup.status, PlayerLookupStatus.FOUND);
	assert.equal(lookup.name, 'demo_ada');
	assert.equal(lookup.uuid, summary.ref?.uuid);
	assert.equal(lookup.observedIdentityKey, 'demo_ada');
	assert.equal(lookup.observation?.source, PlayerDataSource.PANEL_DB);
	assert.equal(lookup.skin?.contentType, 'image/png');
	assert.ok((lookup.skin?.data.length ?? 0) > 0);

	const byUuid = service.lookupPlayer(
		create(LookupPlayerRequestSchema, { query: summary.ref?.uuid ?? '' })
	);
	assert.equal(byUuid.status, PlayerLookupStatus.FOUND);
	assert.equal(byUuid.observedIdentityKey, 'demo_ada');

	const detail = service.getPlayer(
		create(GetPlayerRequestSchema, { identityKey: 'demo_ada' })
	).detail;
	assert.equal(detail?.ref?.identityKey, 'demo_ada');
	assert.equal(detail?.ref?.name, 'demo_ada');
	assert.equal(detail?.primaryServerId, 'demo-server-vanilla');
	assert.ok((detail?.character.length ?? 0) > 0);
	assert.ok((detail?.progress.length ?? 0) > 0);

	const unknown = service.lookupPlayer(
		create(LookupPlayerRequestSchema, { query: 'missing_player' })
	);
	assert.equal(unknown.status, PlayerLookupStatus.NOT_FOUND);
	assert.equal(unknown.name, '');
	assert.equal(unknown.uuid, '');
	assert.equal(unknown.observedIdentityKey, '');
	assert.throws(
		() => service.getPlayer(create(GetPlayerRequestSchema, { identityKey: 'missing_player' })),
		(error: unknown) => error instanceof ConnectError && error.code === Code.NotFound
	);
});

test('sessions, access, history, capabilities and deep data are modeled honestly', () => {
	const service = createDemoPlayerService();
	const sessions = service.listPlayerSessions(
		create(ListPlayerSessionsRequestSchema, {
			identityKey: 'demo_ada',
			serverId: 'demo-server-vanilla'
		})
	).sessions;
	assert.ok(sessions.length >= 1);
	assert.ok(sessions.every((session) => session.identityKey === 'demo_ada'));

	const access = service.listPlayerAccess(
		create(ListPlayerAccessRequestSchema, {
			identityKey: 'demo_bren',
			serverId: 'demo-server-vanilla'
		})
	).states;
	assert.equal(access[0]?.banned, true);
	assert.match(access[0]?.banReason ?? '', /griefing/);

	const history = service.listPlayerHistory(
		create(ListPlayerHistoryRequestSchema, {
			identityKey: 'demo_bren',
			serverId: 'demo-server-vanilla',
			limit: 10
		})
	).entries;
	assert.equal(history[0]?.action, 'ban');

	const capabilities = service.listPlayerCapabilities(
		create(ListPlayerCapabilitiesRequestSchema, { serverId: 'demo-server-vanilla' })
	).capabilities;
	const management = capabilities.find(
		(entry) => entry.capability === PlayerCapability.MANAGEMENT_PROTOCOL
	);
	const bridge = capabilities.find((entry) => entry.capability === PlayerCapability.BRIDGE_VITALS);
	assert.equal(management?.state, PlayerSupportState.SUPPORTED);
	assert.equal(bridge?.state, PlayerSupportState.DECISION_PENDING);

	const deep = service.getPlayerDeepData(
		create(GetPlayerDeepDataRequestSchema, {
			identityKey: 'demo_alex',
			serverId: 'demo-server-vanilla',
			kind: 'stats'
		})
	);
	assert.ok(deep.fields.length > 0);
	assert.ok(deep.snapshotNote.length > 0);
});

test('the roster and fleet player sample agree while a server runs and stops', () => {
	const runtime = new PublicDemoRuntime();
	registerPublicDemoFleet(runtime);
	registerPublicDemoPlayers(runtime);
	const service = playerImplementation(runtime);
	const serverRegistration = runtime
		.getServiceRegistrations()
		.find((entry) => entry.service.typeName === 'carbonpanel.v1.ServerService');
	assert.ok(serverRegistration);
	const serverService = serverRegistration.implementation as unknown as DemoServerServiceHandlers;

	const online = service
		.listPlayers(create(ListPlayersRequestSchema, { stateFilter: 'online' }))
		.players.map((player) => player.ref?.name)
		.sort();
	const sample = serverService
		.listServerPlayers(create(ListServerPlayersRequestSchema, { serverId: 'demo-server-vanilla' }))
		.players.sort();
	assert.deepEqual(online, sample);
	assert.deepEqual(online, ['Alex', 'River', 'Sam']);

	assert.equal(
		service.listPlayers(create(ListPlayersRequestSchema, { serverId: 'demo-server-paper' })).players
			.length,
		0
	);
	assert.equal(
		serverService.listServerPlayers(
			create(ListServerPlayersRequestSchema, { serverId: 'demo-server-paper' })
		).players.length,
		0
	);

	serverService.stopServer(create(StopServerRequestSchema, { id: 'demo-server-vanilla' }));
	assert.equal(
		service.listPlayers(create(ListPlayersRequestSchema, { stateFilter: 'online' })).players.length,
		0
	);
	assert.equal(
		serverService.listServerPlayers(
			create(ListServerPlayersRequestSchema, { serverId: 'demo-server-vanilla' })
		).players.length,
		0
	);
});

test('skin assets are bundled PNG bytes with no external URL', () => {
	const service = createDemoPlayerService();
	for (const identityKey of DEMO_PLAYER_IDENTITY_KEYS) {
		const skinRef = `demo-skin-${identityKey}`;
		for (const kind of ['face', 'skin']) {
			const asset = service.getPlayerSkin(
				create(GetPlayerSkinRequestSchema, {
					identityKey,
					skinRef,
					kind,
					serverId: 'demo-server-vanilla'
				})
			).asset;
			assert.ok(asset);
			assert.equal(asset.contentType, 'image/png');
			assert.equal(asset.fromCache, true);
			assert.deepEqual([...asset.data.slice(0, 8)], PNG_SIGNATURE);
			assert.ok(asset.data.length > 0 && asset.data.length <= 4096);
			const text = new TextDecoder().decode(asset.data);
			assert.doesNotMatch(text, /https?:\/\//i);
		}
	}
	const lookup = service.lookupPlayer(
		create(LookupPlayerRequestSchema, { query: 'Alex', includeSkin: true })
	);
	assert.deepEqual([...(lookup.skin?.data.slice(0, 8) ?? [])], PNG_SIGNATURE);
	assert.ok((lookup.skin?.data.length ?? 0) <= 4096);
});

test('mutating player procedures stay typed Unimplemented', async () => {
	const runtime = new PublicDemoRuntime();
	registerPublicDemoPlayers(runtime);
	const registration = runtime
		.getServiceRegistrations()
		.find((entry) => entry.service.typeName === PlayerService.typeName);
	assert.ok(registration);
	const transport = createRouterTransport((router) => {
		router.service(
			PlayerService,
			registration.implementation as Parameters<typeof router.service>[1]
		);
	});
	const client = createClient(PlayerService, transport);
	const unimplemented = (error: unknown) =>
		error instanceof ConnectError && error.code === Code.Unimplemented;

	await assert.rejects(
		() =>
			client.banPlayer(
				create(BanPlayerRequestSchema, {
					serverId: 'demo-server-vanilla',
					identityKey: 'demo_bren'
				})
			),
		unimplemented
	);
	await assert.rejects(
		() =>
			client.kickPlayer(
				create(KickPlayerRequestSchema, {
					serverId: 'demo-server-vanilla',
					identityKey: 'demo_alex'
				})
			),
		unimplemented
	);
	await assert.rejects(
		() =>
			client.pardonPlayer(
				create(PardonPlayerRequestSchema, {
					serverId: 'demo-server-vanilla',
					identityKey: 'demo_bren'
				})
			),
		unimplemented
	);
	await assert.rejects(
		() =>
			client.setOperator(
				create(SetOperatorRequestSchema, {
					serverId: 'demo-server-vanilla',
					identityKey: 'demo_alex'
				})
			),
		unimplemented
	);
	await assert.rejects(
		() =>
			client.setWhitelistEntry(
				create(SetWhitelistEntryRequestSchema, {
					serverId: 'demo-server-vanilla',
					playerQuery: 'NewName'
				})
			),
		unimplemented
	);
	await assert.rejects(
		() =>
			client.bulkPlayerAction(
				create(BulkPlayerActionRequestSchema, { serverId: 'demo-server-vanilla', kind: 'ban' })
			),
		unimplemented
	);
	await assert.rejects(
		() =>
			client.undoPlayerAction(
				create(UndoPlayerActionRequestSchema, {
					serverId: 'demo-server-vanilla',
					undoToken: 'demo-token'
				})
			),
		unimplemented
	);
	await assert.rejects(
		() =>
			client.refreshPlayerSkin(
				create(RefreshPlayerSkinRequestSchema, {
					serverId: 'demo-server-vanilla',
					identityKey: 'demo_alex'
				})
			),
		unimplemented
	);

	const implemented = runtime
		.properties()
		.services.find((entry) => entry.typeName === PlayerService.typeName)?.implemented;
	for (const method of [
		'banPlayer',
		'kickPlayer',
		'pardonPlayer',
		'setOperator',
		'setWhitelistEntry',
		'bulkPlayerAction',
		'undoPlayerAction',
		'refreshPlayerSkin'
	]) {
		assert.ok(!implemented?.includes(method), `${method} must not be registered`);
	}
});

test('player reads and bundled skins are isolated between demo visitors', () => {
	const runtimeA = new PublicDemoRuntime();
	const runtimeB = new PublicDemoRuntime();
	registerPublicDemoPlayers(runtimeA);
	registerPublicDemoPlayers(runtimeB);
	const serviceA = playerImplementation(runtimeA);
	const serviceB = playerImplementation(runtimeB);

	const first = serviceA.listPlayers(create(ListPlayersRequestSchema, { sortBy: 'name' }));
	const firstB = serviceB.listPlayers(create(ListPlayersRequestSchema, { sortBy: 'name' }));
	assert.notEqual(first.players, firstB.players);
	const original = first.players[0]?.ref?.name;
	assert.ok(original);
	if (first.players[0]?.ref) first.players[0].ref.name = 'tampered';

	const reread = serviceA.listPlayers(create(ListPlayersRequestSchema, { sortBy: 'name' }));
	assert.notEqual(reread.players[0]?.ref?.name, 'tampered');
	assert.equal(reread.players[0]?.ref?.name, original);
	assert.equal(
		serviceB.listPlayers(create(ListPlayersRequestSchema, { sortBy: 'name' })).players[0]?.ref
			?.name,
		original
	);

	const skinA = serviceA.getPlayerSkin(
		create(GetPlayerSkinRequestSchema, {
			identityKey: 'demo_alex',
			skinRef: 'demo-skin-demo_alex',
			kind: 'face',
			serverId: 'demo-server-vanilla'
		})
	).asset;
	assert.ok(skinA);
	skinA.data[0] = 0;
	const skinB = serviceB.getPlayerSkin(
		create(GetPlayerSkinRequestSchema, {
			identityKey: 'demo_alex',
			skinRef: 'demo-skin-demo_alex',
			kind: 'face',
			serverId: 'demo-server-vanilla'
		})
	).asset;
	assert.equal(skinB?.data[0], PNG_SIGNATURE[0]);
	const rereadSkin = serviceA.getPlayerSkin(
		create(GetPlayerSkinRequestSchema, {
			identityKey: 'demo_alex',
			skinRef: 'demo-skin-demo_alex',
			kind: 'face',
			serverId: 'demo-server-vanilla'
		})
	).asset;
	assert.equal(rereadSkin?.data[0], PNG_SIGNATURE[0]);

	runtimeA.reset();
	assert.ok(
		serviceB.listPlayers(create(ListPlayersRequestSchema, {})).players.length > 0,
		'resetting one demo visitor must not clear another'
	);
});
