// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Real-DOM coverage for the browser heading: it must follow the same loader
// decision that names plugins/ or mods/ as the install destination, and it
// must keep the selected project title once a result is opened.
import test, { after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error -- Bun supplies this test-only module; the app tsconfig omits Bun types.
import { mock } from 'bun:test';
import '../../../test/dom-setup.mjs';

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
	page: { url: new URL('http://localhost/servers/srv-1'), params: { id: 'srv-1' }, data: {} }
}));
mock.module('svelte-sonner', () => ({
	toast: {
		error: () => {},
		success: () => {},
		info: () => {}
	}
}));

const { mount, unmount } = await import('svelte');
const { create } = await import('@bufbuild/protobuf');
const { rpcClient } = await import('$lib/api/rpc-client');
const { ModLoader, ServerSchema } = await import('$lib/proto/carbonpanel/v1/common_pb');
const { default: ModBrowserDialog } = await import('./mod-browser-dialog.svelte');

type ModBrowseClient = {
	searchMods: () => Promise<{ results: Array<Record<string, unknown>> }>;
	getModVersions: () => Promise<{ versions: Array<Record<string, unknown>> }>;
	installMods: () => Promise<unknown>;
};

const modBrowseClient = rpcClient.modBrowse as unknown as ModBrowseClient;
const realModBrowseMethods = {
	searchMods: modBrowseClient.searchMods.bind(modBrowseClient),
	getModVersions: modBrowseClient.getModVersions.bind(modBrowseClient),
	installMods: modBrowseClient.installMods.bind(modBrowseClient)
};

const catalogResult = {
	id: 'plugin-1',
	slug: 'plugin-one',
	title: 'Example Plugin',
	description: 'A sample result',
	iconUrl: '',
	author: 'Test Author',
	downloads: 10n,
	categories: [],
	platform: 'modrinth',
	clientSide: 'unsupported',
	serverSide: 'required',
	installed: false
};

type SearchResponse = { results: Array<Record<string, unknown>> };
type SearchStub = () => Promise<SearchResponse>;

function stubModBrowse(
	results: Array<Record<string, unknown>> = [],
	search: SearchStub = async () => ({ results })
): void {
	Object.assign(modBrowseClient, {
		searchMods: search,
		getModVersions: async () => ({
			versions: [
				{
					id: 'version-1',
					versionNumber: '1.0.0',
					name: '1.0.0',
					versionType: 'release',
					fileName: 'example-plugin.jar',
					downloadUrl: 'https://cdn.example/example-plugin.jar',
					fileSize: 1n,
					dependencies: []
				}
			]
		}),
		installMods: async () => ({ success: true, installed: [], errors: [], message: '' })
	});
}

after(() => {
	Object.assign(modBrowseClient, realModBrowseMethods);
});

const flush = async (ms = 80) => {
	await new Promise((resolve) => setTimeout(resolve, ms));
};

function serverFor(loader: number) {
	return create(ServerSchema, {
		id: 'srv-1',
		name: 'plugin-server',
		mcVersion: '1.21.4',
		modLoader: loader
	});
}

function mountUi(loader: number, queue = false) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const instance = mount(ModBrowserDialog as never, {
		target,
		props: {
			open: true,
			server: serverFor(loader),
			onQueue: queue ? () => {} : undefined
		}
	});
	return {
		target,
		unmount() {
			unmount(instance);
			target.remove();
		}
	};
}

function dialogTitle(): HTMLElement {
	const title = document.querySelector('[data-slot="dialog-title"]');
	assert.ok(title, 'the browser must render its dialog title');
	return title as HTMLElement;
}

function dialogDescription(): string {
	return document.querySelector('[data-slot="dialog-description"]')?.textContent ?? '';
}

function searchPlaceholder(): string {
	const input = document.querySelector('input[type="search"]');
	assert.ok(input, 'the browser must render its search input');
	return input.getAttribute('placeholder') ?? '';
}

function bodyText(): string {
	return document.body.textContent ?? '';
}

// Keep the opening search in flight so the loading copy stays rendered.
function stubPendingSearch(): { release: () => void } {
	let release!: () => void;
	const pending = new Promise<SearchResponse>((resolve) => {
		release = () => resolve({ results: [] });
	});
	stubModBrowse([], () => pending);
	return { release };
}

afterEach(() => {
	document.body.innerHTML = '';
});

test('a Folia install target is titled as Plugins and installs to plugins/', async () => {
	stubModBrowse();
	const ui = mountUi(ModLoader.FOLIA);
	try {
		await flush();
		assert.equal(dialogTitle().textContent?.trim(), 'Browse & Install Online Plugins');
		assert.match(dialogDescription(), /Installs to plugins\//);
		assert.equal(searchPlaceholder(), 'Search Modrinth plugins...');
		assert.doesNotMatch(searchPlaceholder(), /mods/);
		assert.doesNotMatch(dialogTitle().textContent ?? '', /Mods/);
		assert.equal(dialogTitle().getAttribute('role'), 'heading');
		assert.equal(dialogTitle().getAttribute('aria-level'), '2');
		assert.ok(
			dialogTitle().id && document.querySelector(`[id="${dialogTitle().id}"]`) === dialogTitle(),
			'the dialog title is addressable for accessible naming'
		);
	} finally {
		ui.unmount();
	}
});

test('a plugin loader in queue mode keeps plugin wording', async () => {
	stubModBrowse();
	const ui = mountUi(ModLoader.PAPER, true);
	try {
		await flush();
		assert.equal(dialogTitle().textContent?.trim(), 'Browse compatible plugins');
		assert.match(dialogDescription(), /Installs to plugins\//);
	} finally {
		ui.unmount();
	}
});

test('a NeoForge install target keeps mod wording and the mods/ destination', async () => {
	stubModBrowse();
	const ui = mountUi(ModLoader.NEOFORGE);
	try {
		await flush();
		assert.equal(dialogTitle().textContent?.trim(), 'Browse & Install Online Mods');
		assert.match(dialogDescription(), /Installs to mods\//);
		assert.equal(searchPlaceholder(), 'Search Modrinth mods...');
	} finally {
		ui.unmount();
	}
});

test('a mod loader in queue mode keeps mod wording', async () => {
	stubModBrowse();
	const ui = mountUi(ModLoader.FABRIC, true);
	try {
		await flush();
		assert.equal(dialogTitle().textContent?.trim(), 'Browse compatible mods');
		assert.match(dialogDescription(), /Installs to mods\//);
	} finally {
		ui.unmount();
	}
});

test('a plugin target describes the in-flight search as plugins', async () => {
	const pending = stubPendingSearch();
	const ui = mountUi(ModLoader.FOLIA);
	try {
		await flush();
		assert.match(bodyText(), /Searching compatible plugins for MC 1\.21\.4\.\.\./);
		assert.doesNotMatch(bodyText(), /Searching compatible mods/);
	} finally {
		pending.release();
		await flush();
		ui.unmount();
	}
});

test('a mod target describes the in-flight search as mods', async () => {
	const pending = stubPendingSearch();
	const ui = mountUi(ModLoader.NEOFORGE);
	try {
		await flush();
		assert.match(bodyText(), /Searching compatible mods for MC 1\.21\.4\.\.\./);
		assert.doesNotMatch(bodyText(), /Searching compatible plugins/);
	} finally {
		pending.release();
		await flush();
		ui.unmount();
	}
});

test('an empty plugin result set reads as no matching plugins', async () => {
	stubModBrowse();
	const ui = mountUi(ModLoader.FOLIA);
	try {
		await flush();
		assert.match(bodyText(), /No matching plugins found/);
		assert.doesNotMatch(bodyText(), /No matching mods found/);
	} finally {
		ui.unmount();
	}
});

test('an empty mod result set reads as no matching mods', async () => {
	stubModBrowse();
	const ui = mountUi(ModLoader.NEOFORGE);
	try {
		await flush();
		assert.match(bodyText(), /No matching mods found/);
		assert.doesNotMatch(bodyText(), /No matching plugins found/);
	} finally {
		ui.unmount();
	}
});

test('opening a result replaces the heading with the selected project title', async () => {
	stubModBrowse([catalogResult]);
	const ui = mountUi(ModLoader.FOLIA);
	try {
		await flush();
		const select = [...document.querySelectorAll('button')].find((button) =>
			button.textContent?.includes('Select Version')
		);
		assert.ok(select, 'the search result exposes its version selector');
		select.click();
		await flush();
		assert.equal(dialogTitle().textContent?.trim(), 'Example Plugin');
	} finally {
		ui.unmount();
	}
});
