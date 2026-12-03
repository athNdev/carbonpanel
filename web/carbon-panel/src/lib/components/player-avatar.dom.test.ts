// SPDX-License-Identifier: MPL-2.0
// Real-DOM coverage for the player avatar's face/full-body split.

import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error -- Bun supplies this test-only module; the app tsconfig omits Bun types.
import { mock } from 'bun:test';
import '../../../test/dom-setup.mjs';
import { PORTRAIT_HEIGHT, PORTRAIT_WIDTH } from './skin-portrait';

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
	page: { url: new URL('http://localhost/players/player-1'), params: {}, data: {} }
}));
mock.module('svelte-sonner', () => ({
	toast: {
		error: () => {},
		success: () => {}
	}
}));

const { mount, unmount } = await import('svelte');
const { rpcClient } = await import('$lib/api/rpc-client');
const { default: PlayerAvatar } = await import('./player-avatar.svelte');

const originalPlayerClient = rpcClient.player;
const realImage = globalThis.Image;
let restoreImage: (() => void) | null = null;

afterEach(() => {
	(rpcClient as unknown as { player: typeof originalPlayerClient }).player = originalPlayerClient;
	restoreImage?.();
	restoreImage = null;
});

interface SkinRequest {
	identityKey: string;
	skinRef: string;
	kind: string;
	serverId: string;
}

interface RefreshRequest {
	identityKey: string;
	serverId: string;
}

function stubSkinClient() {
	const requests: SkinRequest[] = [];
	const refreshes: RefreshRequest[] = [];
	const asset = {
		data: new Uint8Array([137, 80, 78, 71]),
		contentType: 'image/png'
	};
	const player = {
		getPlayerSkin: async (request: SkinRequest) => {
			requests.push(request);
			return { asset };
		},
		refreshPlayerSkin: async (request: RefreshRequest) => {
			refreshes.push(request);
			return { asset };
		}
	};
	(rpcClient as unknown as { player: typeof player }).player = player;
	return { requests, refreshes };
}

/**
 * Give the avatar's decoded texture a real size without depending on the
 * browser's blob decoder. `null` leaves the image permanently unloaded.
 */
function stubDecodedImage(size: { width: number; height: number } | null) {
	class FakeImage {
		onload: (() => void) | null = null;
		onerror: (() => void) | null = null;
		naturalWidth = 0;
		naturalHeight = 0;
		width = 0;
		height = 0;
		currentSrc = '';
		set src(value: string) {
			this.currentSrc = value;
			if (!size) return;
			this.naturalWidth = size.width;
			this.naturalHeight = size.height;
			this.width = size.width;
			this.height = size.height;
			queueMicrotask(() => this.onload?.());
		}
		get src() {
			return this.currentSrc;
		}
	}
	(globalThis as unknown as { Image: typeof Image }).Image = FakeImage as unknown as typeof Image;
	restoreImage = () => {
		(globalThis as unknown as { Image: typeof Image }).Image = realImage;
	};
}

const flush = async (ms = 80) => {
	await new Promise((resolve) => setTimeout(resolve, ms));
};

async function mountAvatar(showFullSkin: boolean, options: { refreshable?: boolean } = {}) {
	const client = stubSkinClient();
	const target = document.createElement('div');
	document.body.appendChild(target);
	const instance = mount(PlayerAvatar as never, {
		target,
		props: {
			identityKey: 'player-1',
			name: 'Steve',
			skinRef: 'skin-ref',
			serverId: 'srv-1',
			size: 'md',
			showFullSkin,
			refreshable: options.refreshable ?? false
		}
	});
	await flush();
	return {
		target,
		requests: client.requests,
		refreshes: client.refreshes,
		unmount() {
			unmount(instance);
			target.remove();
		}
	};
}

test('player detail avatar adds a full-body canvas beside the unchanged face', async () => {
	const ui = await mountAvatar(true);
	try {
		assert.ok(ui.target.querySelector('img[alt="Steve skin (face)"]'), 'the face still renders');
		const canvas = ui.target.querySelector<HTMLCanvasElement>('[data-skin-preview="full"]');
		assert.ok(canvas, 'the full-body preview renders');
		assert.equal(canvas.getAttribute('role'), 'img');
		assert.equal(canvas.getAttribute('aria-label'), 'Steve full-body skin preview');
		assert.equal(canvas.getAttribute('width'), String(PORTRAIT_WIDTH));
		assert.equal(canvas.getAttribute('height'), String(PORTRAIT_HEIGHT));
		assert.ok(
			ui.requests.some((request) => request.kind === 'face'),
			'the face request is still made'
		);
		assert.ok(
			ui.requests.some((request) => request.kind === 'skin' && request.serverId === 'srv-1'),
			'the full texture reuses the scoped same-origin RPC'
		);
	} finally {
		ui.unmount();
	}
});

test('a 96x96 unavailable silhouette is never drawn as a full-body atlas', async () => {
	stubDecodedImage({ width: 96, height: 96 });
	const ui = await mountAvatar(true);
	try {
		assert.ok(ui.target.querySelector('img[alt="Steve skin (face)"]'), 'the face still renders');
		assert.equal(
			ui.target.querySelector('[data-skin-preview="full"]'),
			null,
			'the placeholder silhouette is rejected instead of sampled as a skin atlas'
		);
		assert.ok(
			ui.requests.some((request) => request.kind === 'skin'),
			'the rejected texture was actually fetched and decoded'
		);
	} finally {
		ui.unmount();
	}
});

for (const size of [
	{ width: 64, height: 64 },
	{ width: 64, height: 32 }
]) {
	test(`a ${size.width}x${size.height} skin atlas still renders the full body`, async () => {
		stubDecodedImage(size);
		const ui = await mountAvatar(true);
		try {
			const canvas = ui.target.querySelector<HTMLCanvasElement>('[data-skin-preview="full"]');
			assert.ok(canvas, 'a supported atlas keeps the full-body preview');
			assert.equal(canvas.getAttribute('data-skin-rendered'), 'true');
			assert.equal(canvas.width, PORTRAIT_WIDTH);
			assert.equal(canvas.height, PORTRAIT_HEIGHT);
		} finally {
			ui.unmount();
		}
	});
}

test('list avatars keep the face-only rendering', async () => {
	const ui = await mountAvatar(false);
	try {
		assert.ok(ui.target.querySelector('img[alt="Steve skin (face)"]'), 'the face renders');
		assert.equal(
			ui.target.querySelector('[data-skin-preview="full"]'),
			null,
			'no full-body canvas is added without the detail opt-in'
		);
		assert.ok(
			ui.requests.every((request) => request.kind !== 'skin'),
			'list avatars do not fetch the raw full texture'
		);
	} finally {
		ui.unmount();
	}
});

test('the explicit refresh reloads the full texture as well as the face', async () => {
	stubDecodedImage({ width: 64, height: 64 });
	const ui = await mountAvatar(true, { refreshable: true });
	try {
		assert.equal(
			ui.requests.filter((request) => request.kind === 'skin').length,
			1,
			'the initial load fetches one full texture'
		);
		const button = ui.target.querySelector<HTMLButtonElement>(
			'button[aria-label="Refresh skin for Steve"]'
		);
		assert.ok(button, 'the explicit refresh action is present');
		button.click();
		await flush();
		assert.equal(ui.refreshes.length, 1, 'the refresh action calls the refresh RPC');
		assert.equal(
			ui.requests.filter((request) => request.kind === 'skin').length,
			2,
			'refresh invalidates and reloads the cached full texture'
		);
		const canvas = ui.target.querySelector<HTMLCanvasElement>('[data-skin-preview="full"]');
		assert.ok(canvas, 'the refreshed portrait is rendered again');
		assert.equal(canvas.getAttribute('data-skin-rendered'), 'true');
	} finally {
		ui.unmount();
	}
});
