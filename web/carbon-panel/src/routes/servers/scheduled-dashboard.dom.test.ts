// SPDX-License-Identifier: MPL-2.0
// Route-level placement proof for the compact scheduled-update dashboard card:
// it sits in the top split with resource telemetry, outside the tab panels,
// survives tab switches, and with no batch leaves telemetry at full width.
import test, { after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error -- Bun supplies this test-only module; the app tsconfig omits Bun types.
import { mock } from 'bun:test';
import { create } from '@bufbuild/protobuf';
import { derived, writable } from 'svelte/store';
import {
	GetDockerImagesResponseSchema,
	GetLoaderVersionsResponseSchema,
	GetMinecraftVersionsResponseSchema,
	GetModLoadersResponseSchema
} from '$lib/proto/carbonpanel/v1/minecraft_pb';
import { ListNodesResponseSchema } from '$lib/proto/carbonpanel/v1/node_pb';
import { GetProxyStatusResponseSchema } from '$lib/proto/carbonpanel/v1/proxy_pb';
import { ConfigApplyWindow } from '$lib/proto/carbonpanel/v1/config_pb';
import '../../../test/dom-setup.mjs';

mock.module('paneforge', () => ({
	Pane: function Pane() {},
	PaneGroup: function PaneGroup() {},
	PaneResizer: function PaneResizer() {}
}));
mock.module('$app/navigation', () => ({
	goto: () => Promise.resolve(),
	invalidateAll: () => Promise.resolve(),
	onNavigate: () => {},
	beforeNavigate: () => {},
	afterNavigate: () => {},
	pushState: () => {},
	replaceState: () => {},
	preloadData: () => Promise.resolve()
}));
mock.module('$app/paths', () => ({
	resolve: (path: string) => path,
	asset: (path: string) => path
}));
mock.module('$app/env', () => ({ browser: true }));
mock.module('$app/state', () => ({
	page: {
		url: new URL('http://localhost/servers/srv-dash'),
		params: { id: 'srv-dash' },
		data: {},
		state: {}
	}
}));
mock.module('svelte-sonner', () => ({
	toast: {
		success: () => {},
		error: () => {},
		info: () => {},
		warning: () => {},
		message: () => {},
		loading: () => {},
		dismiss: () => {},
		promise: () => {}
	}
}));

const { ServerStatus, ModLoader } = await import('$lib/proto/carbonpanel/v1/common_pb');
const server = {
	id: 'srv-dash',
	name: 'Dashboard',
	description: 'Scheduled card placement',
	createdAt: { seconds: 1n, nanos: 0 },
	status: ServerStatus.STOPPED,
	modLoader: ModLoader.VANILLA,
	containerId: 'container-1',
	port: 25565,
	maxPlayers: 20,
	memory: 4096,
	playersOnline: 0,
	tps: 0,
	joinObservationKind: 'live',
	resourceEnforcement: undefined
};

const originalStoresModule = { ...(await import('$lib/stores/servers')) };
const serversStore = writable([server]);
mock.module('$lib/stores/servers', () => ({
	serversStore,
	runningServers: derived(serversStore, () => []),
	stoppedServers: derived(serversStore, (entries) => entries),
	pausedServers: derived(serversStore, () => []),
	deepsleepServers: derived(serversStore, () => []),
	activitySortedServers: serversStore,
	sortServersByActivity: (entries: unknown[]) => entries,
	serverInventory: {
		watch: () => () => {},
		load: async () => server,
		generation: () => 1
	},
	serverActions: { perform: async () => ({ kind: 'applied' }) }
}));

const { mount, unmount } = await import('svelte');
const { rpcClient } = await import('$lib/api/rpc-client');
const { displayPreferences } = await import('$lib/display-preferences.svelte');
const { loadScheduledBatch, resetScheduledBatch } = await import('$lib/stores/scheduled-batch');
const { default: ServerDetailPage } = await import('./[id]/+page.svelte');

let batchMode: 'open' | 'closed' | 'error' = 'open';
const originalConfig = rpcClient.config;
const originalProxyGetProxyStatus = rpcClient.proxy.getProxyStatus;
const originalNodeListNodes = rpcClient.node.listNodes;
const originalMinecraft = {
	getMinecraftVersions: rpcClient.minecraft.getMinecraftVersions,
	getModLoaders: rpcClient.minecraft.getModLoaders,
	getDockerImages: rpcClient.minecraft.getDockerImages,
	getLoaderVersions: rpcClient.minecraft.getLoaderVersions
};

rpcClient.proxy.getProxyStatus = async () =>
	create(GetProxyStatusResponseSchema, { enabled: false, baseUrl: '' });
rpcClient.node.listNodes = async () => create(ListNodesResponseSchema, { nodes: [] });
rpcClient.minecraft.getMinecraftVersions = async () =>
	create(GetMinecraftVersionsResponseSchema, { versions: [], latest: '1.21.1' });
rpcClient.minecraft.getModLoaders = async () =>
	create(GetModLoadersResponseSchema, { modloaders: [] });
rpcClient.minecraft.getDockerImages = async () =>
	create(GetDockerImagesResponseSchema, { images: [] });
rpcClient.minecraft.getLoaderVersions = async () =>
	create(GetLoaderVersionsResponseSchema, { versions: [] });
(rpcClient as unknown as { config: Record<string, unknown> }).config = {
	getServerConfig: async () => ({ categories: [] }),
	getUpdateBatch: async () => {
		if (batchMode === 'error') throw new Error('batch read unavailable');
		if (batchMode === 'closed') {
			return {
				open: false,
				batchId: '',
				window: ConfigApplyWindow.UNSPECIFIED,
				applyAtUnix: 0n,
				idleMinutes: 0,
				revision: 0n,
				items: []
			};
		}
		const applyAt = BigInt(Math.floor(Date.now() / 1000) + 86_400);
		return {
			open: true,
			batchId: 'batch-1',
			window: ConfigApplyWindow.AT_TIME,
			applyAtUnix: applyAt,
			idleMinutes: 0,
			revision: 1n,
			items: [{ id: 'item-1', kind: 'config', action: 'update', summary: 'config: motd' }]
		};
	},
	updateServerConfig: async () => ({ categories: [] }),
	discardUpdateBatch: async () => ({})
};
displayPreferences.setMetricsExpanded(false);

const flush = async (ms = 100) => {
	await new Promise((resolve) => setTimeout(resolve, ms));
};

let mounted: ReturnType<typeof mount> | null = null;
let target: HTMLElement | null = null;

async function mountPage() {
	target = document.createElement('div');
	document.body.appendChild(target);
	mounted = mount(ServerDetailPage, { target });
	await flush(160);
	assert.ok(
		target.querySelector('[data-testid="showcase-server-detail"]'),
		'the server route renders'
	);
	return target;
}

afterEach(async () => {
	if (mounted) {
		await unmount(mounted);
		mounted = null;
	}
	target?.remove();
	target = null;
	serversStore.set([server]);
	batchMode = 'open';
	resetScheduledBatch();
});

after(() => {
	mock.module('$lib/stores/servers', () => originalStoresModule);
	(rpcClient as unknown as { config: typeof originalConfig }).config = originalConfig;
	rpcClient.proxy.getProxyStatus = originalProxyGetProxyStatus;
	rpcClient.node.listNodes = originalNodeListNodes;
	rpcClient.minecraft.getMinecraftVersions = originalMinecraft.getMinecraftVersions;
	rpcClient.minecraft.getModLoaders = originalMinecraft.getModLoaders;
	rpcClient.minecraft.getDockerImages = originalMinecraft.getDockerImages;
	rpcClient.minecraft.getLoaderVersions = originalMinecraft.getLoaderVersions;
});

test('the card shares the top split with telemetry and sits outside the tab panels', async () => {
	const root = await mountPage();
	const split = root.querySelector<HTMLElement>('[data-testid="scheduled-dashboard-split"]');
	assert.ok(split, 'the dashboard split renders');
	const card = split.querySelector<HTMLElement>('[data-schedule-card]');
	const telemetry = split.querySelector<HTMLElement>('[data-testid="resource-telemetry-heading"]');
	assert.ok(card, 'the scheduled card is in the split');
	assert.ok(telemetry, 'resource telemetry is in the same split');
	assert.equal(split.contains(card), true);
	assert.equal(split.contains(telemetry), true);
	assert.ok(
		card.compareDocumentPosition(telemetry) & Node.DOCUMENT_POSITION_FOLLOWING,
		'the card precedes telemetry in the paired row'
	);
	assert.match(split.className, /xl:grid-cols-\[minmax\(0,2fr\)_minmax\(0,3fr\)\]/);
	assert.match(card.textContent ?? '', /Scheduled update/);
	assert.match(card.textContent ?? '', /1\s+change waiting/);
	assert.ok(card.textContent?.includes('Apply window'));
	// The dated-at-time fact carries a local timezone with it.
	assert.notEqual(
		card.querySelector('[data-testid="scheduled-window"]')?.textContent?.trim(),
		'Next restart'
	);
	assert.ok(root.querySelector('[data-testid="scheduled-changes"]'));
	assert.equal(
		root.querySelector('[role="tabpanel"] [data-testid="scheduled-changes"]'),
		null,
		'the card is not inside a tab panel'
	);
	assert.equal(
		Array.from(root.querySelectorAll('button')).some(
			(candidate) => candidate.textContent?.trim() === 'Add unsaved changes'
		),
		false,
		'the old Overview add action is gone'
	);
});

test('the card survives tab switches because it is dashboard chrome', async () => {
	const root = await mountPage();
	const configuration = Array.from(root.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
		(candidate) => candidate.textContent?.trim() === 'Configuration'
	);
	assert.ok(configuration, 'the configuration tab renders');
	configuration.focus();
	configuration.click();
	await flush(120);
	assert.equal(
		root.querySelector('[role="tab"][aria-selected="true"]')?.textContent?.trim(),
		'Configuration'
	);
	assert.ok(
		root.querySelector('[data-testid="scheduled-changes"]'),
		'the card stays on other tabs'
	);

	const overview = Array.from(root.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find(
		(candidate) => candidate.textContent?.trim() === 'Overview'
	);
	assert.ok(overview);
	overview.click();
	await flush(120);
	assert.ok(
		root.querySelector('[data-testid="scheduled-changes"]'),
		'the card returns with Overview'
	);
	assert.ok(root.querySelector('[data-testid="resource-telemetry-heading"]'));
});

test('no pending batch hides the card and keeps telemetry at full width', async () => {
	batchMode = 'closed';
	const root = await mountPage();
	await loadScheduledBatch(server.id);
	await flush(120);
	const split = root.querySelector<HTMLElement>('[data-testid="scheduled-dashboard-split"]');
	assert.ok(split);
	assert.equal(split.querySelector('[data-schedule-card]'), null, 'no card without a batch');
	assert.ok(split.querySelector('[data-testid="resource-telemetry-heading"]'));
	assert.doesNotMatch(split.className, /xl:grid-cols-\[minmax\(0,2fr\)_minmax\(0,3fr\)\]/);
});

test('a read error renders a retry card instead of a stale schedule', async () => {
	batchMode = 'error';
	const root = await mountPage();
	await loadScheduledBatch(server.id);
	await flush(120);
	const card = root.querySelector<HTMLElement>('[data-schedule-card]');
	assert.ok(card, 'the error keeps a card slot');
	assert.match(card.textContent ?? '', /Could not read the scheduled changes/);
	assert.ok(
		Array.from(card.querySelectorAll('button')).some(
			(candidate) => candidate.textContent?.trim() === 'Retry'
		)
	);
	assert.equal(
		card.querySelector('[data-testid="scheduled-window"]'),
		null,
		'no stale window is shown'
	);
	assert.equal(root.querySelector('[data-testid="scheduled-changes"]'), null);
});

test('stale player telemetry shows Unavailable without an explanatory sentence', async () => {
	serversStore.set([
		{
			...server,
			status: ServerStatus.RUNNING,
			joinObservationKind: 'stale',
			playersOnline: 27
		}
	]);
	const root = await mountPage();
	const card = root.querySelector<HTMLElement>('[data-testid="resource-telemetry-heading"]')
		?.parentElement?.parentElement;
	assert.ok(card, 'the telemetry card renders');
	const playersLabel = Array.from(card.querySelectorAll('dt')).find(
		(candidate) => candidate.textContent?.trim() === 'Players'
	);
	assert.ok(playersLabel, 'the Players row renders');
	assert.equal(
		playersLabel.nextElementSibling?.textContent?.trim(),
		'Unavailable',
		'a stale reading has no current count'
	);
	assert.doesNotMatch(
		card.textContent ?? '',
		/last server reading is too old/i,
		'the row value carries the state without a second explanation'
	);
});
