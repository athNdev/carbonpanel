// SPDX-License-Identifier: MPL-2.0
// Real-DOM coverage for the mod browser dialog's async ownership: a version
// lookup that resolves after a newer selection must not discard the newer
// raw version the wizard installs from (idx 29), and reopening must search
// with the active filter chips instead of the target defaults (idx 30).
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { Code, ConnectError } from '@connectrpc/connect';
// @ts-expect-error -- Bun supplies this test-only module; the app tsconfig omits Bun types.
import { mock } from 'bun:test';
import '../../../test/dom-setup.mjs';

// The shared DOM harness compiles `.svelte` components and `.svelte.ts` runes
// modules, so the dialog's store evaluates with real `$state` whichever test
// file Bun discovers first.

mock.module('$app/navigation', () => ({
	goto: () => Promise.resolve(),
	invalidateAll: () => Promise.resolve(),
	onNavigate: () => {},
	beforeNavigate: () => {},
	afterNavigate: () => {}
}));
mock.module('$app/paths', () => ({
	resolve: (path: string) => path,
	asset: (path: string) => path
}));
mock.module('$app/env', () => ({ browser: true }));
mock.module('$app/state', () => ({
	page: { url: new URL('http://localhost/servers/srv-1'), params: { id: 'srv-1' }, data: {} }
}));
mock.module('svelte-sonner', () => ({
	toast: {
		error: () => {},
		success: () => {},
		info: () => {}
	}
}));

const { createClassComponent } = await import('svelte/legacy');
const { rpcClient } = await import('$lib/api/rpc-client');
const { ModLoader } = await import('$lib/proto/carbonpanel/v1/common_pb');
const { default: ModBrowserDialog } = await import('./mod-browser-dialog.svelte');

const originalModBrowse = rpcClient.modBrowse;
afterEach(() => {
	(rpcClient as unknown as { modBrowse: typeof originalModBrowse }).modBrowse = originalModBrowse;
	document.body.innerHTML = '';
});

const flush = async (ms = 80) => {
	await new Promise((resolve) => setTimeout(resolve, ms));
};

type Deferred<T> = {
	promise: Promise<T>;
	resolve: (value: T) => void;
	reject: (error: unknown) => void;
};

function deferred<T>(): Deferred<T> {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
}

const server = { id: 'srv-1', mcVersion: '1.21.1', modLoader: ModLoader.FABRIC };

function catalogResult(slug: string) {
	return {
		id: `${slug}-id`,
		slug,
		title: slug,
		description: `${slug} description`,
		iconUrl: '',
		author: 'author',
		downloads: 10,
		categories: [],
		platform: 'modrinth',
		clientSide: 'optional',
		serverSide: 'required',
		installed: false
	};
}

function rawVersion(id: string) {
	return {
		id,
		versionNumber: id,
		name: id,
		versionType: 'release',
		fileName: `${id}.jar`,
		downloadUrl: `https://cdn/${id}.jar`,
		fileSize: 1,
		dependencies: []
	};
}

function stubModBrowse(overrides: Record<string, unknown>) {
	(rpcClient as unknown as { modBrowse: Record<string, unknown> }).modBrowse = {
		installMods: async () => ({ success: true, installed: [], errors: [], message: '' }),
		...overrides
	};
}

function buttons(): HTMLButtonElement[] {
	return Array.from(document.body.querySelectorAll('button'));
}

function buttonContaining(text: string): HTMLButtonElement {
	const button = buttons().find((candidate) => candidate.textContent?.includes(text));
	assert.ok(button, `expected a button containing ${JSON.stringify(text)}`);
	return button;
}

function selectVersionButtons(): HTMLButtonElement[] {
	return buttons().filter((candidate) => candidate.textContent?.trim() === 'Select Version');
}

function mountDialog(props: Record<string, unknown>) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const ui = createClassComponent({
		component: ModBrowserDialog as never,
		target,
		props
	});
	return {
		target,
		ui,
		destroy() {
			ui.$destroy();
			target.remove();
		}
	};
}

test('reopening the dialog searches with the active loader chip (idx 30)', async () => {
	const searches: Array<{ loader: string; mcVersion: string }> = [];
	stubModBrowse({
		searchMods: async (request: { loader: string; mcVersion: string }) => {
			searches.push({ loader: request.loader, mcVersion: request.mcVersion });
			return { results: [catalogResult('alpha')] };
		},
		getModVersions: async () => ({ versions: [] })
	});

	const dialog = mountDialog({ open: false, server });
	try {
		dialog.ui.$set({ open: true });
		await flush();
		assert.equal(searches.length, 1, 'opening runs one search');
		assert.equal(searches[0].loader, 'fabric', 'the open uses the target loader');

		// A custom loader chip is component state, not target state.
		const filterInput = document.querySelector<HTMLInputElement>(
			'input[placeholder^="+ Add filter"]'
		);
		assert.ok(filterInput, 'the filter bar renders its input');
		filterInput.value = 'loader:forge';
		filterInput.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }));
		filterInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
		await flush();
		assert.equal(searches.at(-1)?.loader, 'forge', 'the custom chip drives the next search');

		dialog.ui.$set({ open: false });
		await flush();
		dialog.ui.$set({ open: true });
		await flush();
		assert.equal(
			searches.at(-1)?.loader,
			'forge',
			'closing and reopening must not fall back to the target loader defaults'
		);
	} finally {
		dialog.destroy();
	}
});

test('an older version lookup resolving last keeps the newer raw version (idx 29)', async () => {
	const lookups = new Map<string, Deferred<{ versions: unknown[] }>>();
	stubModBrowse({
		searchMods: async () => ({ results: [catalogResult('alpha'), catalogResult('bravo')] }),
		getModVersions: (request: { project: string }) => {
			const pending = deferred<{ versions: unknown[] }>();
			lookups.set(request.project, pending);
			return pending.promise;
		}
	});

	const queued: Array<{ selection: { version: { id: string } } }> = [];
	const dialog = mountDialog({
		open: true,
		server,
		onQueue: (mods: Array<{ selection: { version: { id: string } } }>) => queued.push(...mods)
	});
	try {
		await flush();
		assert.equal(selectVersionButtons().length, 2, 'both catalog results offer a version list');
		selectVersionButtons()[0].click();
		await flush(0);

		// BACK abandons the detail but the port request is still in flight.
		const back = document.querySelector<HTMLButtonElement>(
			'button[aria-label="Back to search results"]'
		);
		assert.ok(back, 'the detail view exposes BACK');
		back.click();
		await flush(0);

		// Select the second mod before the first lookup resolves.
		selectVersionButtons()[1].click();
		await flush(0);
		assert.deepEqual(
			[...lookups.keys()].sort(),
			['alpha', 'bravo'],
			'both version lookups are in flight'
		);

		// The newer selection resolves first, then the abandoned one.
		lookups.get('bravo')?.resolve({ versions: [rawVersion('v-bravo')] });
		await flush();
		lookups.get('alpha')?.resolve({ versions: [rawVersion('v-alpha')] });
		await flush();

		buttonContaining('Add to server setup').click();
		await flush();

		assert.equal(queued.length, 1, 'the newer selection still queues after the stale lookup');
		assert.equal(
			queued[0]?.selection.version.id,
			'v-bravo',
			'the queued selection carries the newer raw version'
		);
	} finally {
		dialog.destroy();
	}
});

test('a total provider outage shows an honest retryable state', async () => {
	let searches = 0;
	stubModBrowse({
		searchMods: async () => {
			searches += 1;
			throw new ConnectError(
				'provider search unavailable: no mod provider responded (modrinth: network error)',
				Code.Unavailable
			);
		},
		getModVersions: async () => ({ versions: [] })
	});

	const dialog = mountDialog({ open: true, server });
	try {
		await flush();
		assert.ok(
			document.body.textContent?.includes('provider search unavailable'),
			'outage is surfaced'
		);
		assert.ok(
			!document.body.textContent?.includes('No matching mods found'),
			'an outage must not render the empty-catalog copy'
		);
		buttonContaining('Retry').click();
		await flush();
		assert.equal(searches, 2, 'Retry re-runs the search');
	} finally {
		dialog.destroy();
	}
});

test('a partial provider outage keeps results and shows a non-blocking notice', async () => {
	stubModBrowse({
		searchMods: async () => ({
			results: [catalogResult('alpha')],
			warnings: ['hangar: API error, status 500']
		}),
		getModVersions: async () => ({ versions: [] })
	});

	const dialog = mountDialog({ open: true, server });
	try {
		await flush();
		const text = document.body.textContent ?? '';
		assert.ok(text.includes('Some providers are unavailable'), 'partial notice is visible');
		assert.ok(text.includes('hangar: API error, status 500'), 'failed provider is named');
		assert.ok(text.includes('alpha'), 'surviving results remain visible');
		assert.ok(!text.includes('No matching mods found'), 'partial results are not an empty state');
	} finally {
		dialog.destroy();
	}
});

test('a true empty success keeps the normal empty state', async () => {
	stubModBrowse({
		searchMods: async () => ({ results: [], warnings: [] }),
		getModVersions: async () => ({ versions: [] })
	});

	const dialog = mountDialog({ open: true, server });
	try {
		await flush();
		const text = document.body.textContent ?? '';
		assert.ok(text.includes('No matching mods found'), 'normal empty copy is unchanged');
		assert.ok(
			!text.includes('Some providers are unavailable'),
			'empty success has no outage notice'
		);
	} finally {
		dialog.destroy();
	}
});
