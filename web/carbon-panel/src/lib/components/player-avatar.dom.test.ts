// SPDX-License-Identifier: MPL-2.0
// Real-DOM coverage for the player avatar's face/full-body split.

import test, { afterEach } from 'node:test';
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
afterEach(() => {
	(rpcClient as unknown as { player: typeof originalPlayerClient }).player = originalPlayerClient;
});

interface SkinRequest {
	identityKey: string;
	skinRef: string;
	kind: string;
	serverId: string;
}

function stubSkinClient() {
	const requests: SkinRequest[] = [];
	const player = {
		getPlayerSkin: async (request: SkinRequest) => {
			requests.push(request);
			return {
				asset: {
					data: new Uint8Array([137, 80, 78, 71]),
					contentType: 'image/png'
				}
			};
		},
		refreshPlayerSkin: async () => ({ asset: undefined })
	};
	(rpcClient as unknown as { player: typeof player }).player = player;
	return requests;
}

const flush = async (ms = 80) => {
	await new Promise((resolve) => setTimeout(resolve, ms));
};

async function mountAvatar(showFullSkin: boolean) {
	const requests = stubSkinClient();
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
			showFullSkin
		}
	});
	await flush();
	return {
		target,
		requests,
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
