// SPDX-License-Identifier: MPL-2.0

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { create } from '@bufbuild/protobuf';
import {
	SearchDatapacksRequestSchema,
	InstallDatapackRequestSchema,
	UploadDatapackRequestSchema,
	ListDatapacksRequestSchema,
	DeleteDatapackRequestSchema
} from '../../proto/carbonpanel/v1/datapack_pb';
import {
	SearchModsRequestSchema,
	GetModVersionsRequestSchema,
	InstallModsRequestSchema
} from '../../proto/carbonpanel/v1/mod_browse_pb';
import {
	GetWorldViewSessionRequestSchema,
	ListMapOverlaysRequestSchema,
	ListWorldViewTargetsRequestSchema,
	SetMapOverlayRequestSchema,
	WorldRefSchema,
	WorldRef_Kind,
	MapOverlaySchema
} from '../../proto/carbonpanel/v1/worldview_pb';
import { resolveEmbedSrc } from '../../features/worldview/session';
import {
	createDemoCatalogService,
	createDemoContentBundle,
	createDemoWorldLibraryService,
	createDemoWorldViewService,
	MemoryDemoFileStore,
	DEMO_DATAPACK_CATALOG,
	DEMO_MAP_IMAGE_SVG
} from './index';

test('datapack catalog search is deterministic and filterable', async () => {
	const svc = createDemoCatalogService();
	const res = await svc.searchDatapacks(
		create(SearchDatapacksRequestSchema, {
			query: 'terrain',
			gameVersion: '1.21.1',
			limit: 10,
			offset: 0
		})
	);
	assert.equal(res.totalCount, 1);
	assert.equal(res.datapacks[0]?.name, 'Terra Sample');
	assert.deepEqual(res.warnings, []);
});

test('datapack install/list/delete mutates in-memory state and reset restores seed', async () => {
	const svc = createDemoCatalogService();
	await svc.installDatapack(
		create(InstallDatapackRequestSchema, {
			serverId: 'srv-demo-survival',
			datapackId: 'demo-villager-tweaks',
			gameVersion: '1.21.1'
		})
	);
	let list = await svc.listDatapacks(
		create(ListDatapacksRequestSchema, { serverId: 'srv-demo-survival' })
	);
	assert.ok(list.datapacks.some((d) => d.fileName === 'villager-tweaks.zip'));

	await svc.deleteDatapack(
		create(DeleteDatapackRequestSchema, {
			serverId: 'srv-demo-survival',
			fileName: 'villager-tweaks.zip'
		})
	);
	list = await svc.listDatapacks(
		create(ListDatapacksRequestSchema, { serverId: 'srv-demo-survival' })
	);
	assert.ok(!list.datapacks.some((d) => d.fileName === 'villager-tweaks.zip'));

	svc.reset();
	list = await svc.listDatapacks(
		create(ListDatapacksRequestSchema, { serverId: 'srv-demo-survival' })
	);
	assert.ok(list.datapacks.some((d) => d.fileName === 'terra-sample.zip'));
});

test('datapack upload is bounded to demo fixture store and can be staged', async () => {
	const svc = createDemoCatalogService();
	const res = await svc.uploadDatapack(
		create(UploadDatapackRequestSchema, {
			serverId: 'srv-demo-survival',
			uploadSessionId: 'up-1',
			fileName: 'custom-pack.zip',
			stage: true
		})
	);
	assert.equal(res.staged, true);
	assert.equal(res.datapack?.fileName, 'custom-pack.zip');
	const list = await svc.listDatapacks(
		create(ListDatapacksRequestSchema, { serverId: 'srv-demo-survival' })
	);
	assert.ok(!list.datapacks.some((d) => d.fileName === 'custom-pack.zip'));
});

test('mod browse provides deterministic search, versions and install response', async () => {
	const svc = createDemoCatalogService();
	const search = await svc.searchMods(
		create(SearchModsRequestSchema, { query: 'lumen', serverId: 'srv-demo-survival' })
	);
	assert.equal(search.count, 1);
	assert.equal(search.results[0]?.slug, 'lumen-perf');

	const versions = await svc.getModVersions(
		create(GetModVersionsRequestSchema, {
			serverId: 'srv-demo-survival',
			project: 'demo-sodium-like',
			platform: 'modrinth'
		})
	);
	assert.equal(versions.count, 1);
	assert.equal(versions.versions[0]?.fileName, 'lumen-perf-1.2.0.jar');

	const install = await svc.installMods(
		create(InstallModsRequestSchema, {
			serverId: 'srv-demo-survival',
			items: [
				{
					name: 'Lumen Perf',
					fileName: 'lumen-perf-1.2.0.jar',
					downloadUrl: 'demo://mods/lumen-perf-1.2.0.jar'
				}
			]
		})
	);
	assert.equal(install.success, true);
	assert.deepEqual(install.errors, []);
});

test('memory file store enforces bounds and prevents traversal', () => {
	const store = new MemoryDemoFileStore({ maxBytes: 256, maxEntries: 8, maxFileBytes: 128 });
	store.mkdir('/safe');
	store.writeText('/safe/a.txt', 'hello');
	assert.equal(store.readText('/safe/a.txt'), 'hello');

	assert.throws(() => store.readText('/safe/../../etc/passwd'), /Invalid path|File not found/);
	assert.throws(() => store.writeText('/safe/big.txt', 'x'.repeat(200)), /size limit|memory limit/);
});

test('world library service supports import/list/revision/reset contract', async () => {
	const svc = createDemoWorldLibraryService();
	const imported = await svc.importWorld({
		source: 'url',
		url: 'demo://imports/new-world.zip',
		displayName: 'New Demo World',
		requestId: 'import-test-1'
	});
	assert.equal(imported.job?.phase, 'complete');
	assert.ok(imported.revision?.id);

	const revisions = await svc.listRevisions(imported.job!.worldEntryId);
	assert.ok(revisions.length >= 1);
	const fetched = await svc.getRevision(revisions[0]!.id);
	assert.equal(fetched?.id, revisions[0]?.id);

	svc.reset();
	const afterReset = await svc.getRevision(revisions[0]!.id);
	assert.equal(afterReset, undefined);
});

test('worldview service returns safe same-origin session paths and mutable overlays', async () => {
	const svc = createDemoWorldViewService();
	const targets = await svc.listWorldViewTargets(create(ListWorldViewTargetsRequestSchema, {}));
	assert.ok(targets.targets.length >= 1);

	const session = await svc.getWorldViewSession(
		create(GetWorldViewSessionRequestSchema, {
			serverId: 'srv-demo-survival',
			worldRef: create(WorldRefSchema, {
				kind: WorldRef_Kind.SERVER_LOCAL,
				serverId: 'srv-demo-survival',
				levelName: 'world'
			})
		})
	);
	assert.equal(resolveEmbedSrc(session.proxyPath), session.proxyPath);
	assert.ok(session.proxyPath.startsWith('/demo/maps/'));

	await svc.setMapOverlay(
		create(SetMapOverlayRequestSchema, {
			serverId: 'srv-demo-survival',
			overlay: create(MapOverlaySchema, {
				id: 'ov-test',
				serverId: 'srv-demo-survival',
				worldRef: create(WorldRefSchema, {
					kind: WorldRef_Kind.SERVER_LOCAL,
					serverId: 'srv-demo-survival',
					levelName: 'world'
				}),
				dimension: 'minecraft:overworld',
				kind: 'poi',
				x: 1,
				z: 2,
				label: 'Test Pin',
				style: 'green',
				owner: 'demo-operator'
			})
		})
	);
	const overlays = await svc.listMapOverlays(
		create(ListMapOverlaysRequestSchema, {
			serverId: 'srv-demo-survival',
			dimension: 'minecraft:overworld'
		})
	);
	assert.ok(overlays.overlays.some((o) => o.id === 'ov-test'));
});

test('content bundle seeds bounded files and resets as a unit', async () => {
	const bundle = createDemoContentBundle();
	assert.ok(DEMO_DATAPACK_CATALOG.length >= 3);
	assert.ok(DEMO_MAP_IMAGE_SVG.includes('<svg'));
	assert.equal(
		bundle.files.readText('/config/server.properties').includes('Carbon Panel Demo'),
		true
	);
	assert.ok(bundle.files.stat('/world/demo-map-preview.svg'));

	bundle.files.writeText('/config/server.properties', 'motd=changed\n');
	bundle.reset();
	assert.equal(
		bundle.files.readText('/config/server.properties').includes('Carbon Panel Demo'),
		true
	);
});
