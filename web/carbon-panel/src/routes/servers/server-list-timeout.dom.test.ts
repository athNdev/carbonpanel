// SPDX-License-Identifier: MPL-2.0
// Real-DOM coverage for the fleet route's bounded ListServers recovery: a
// request that never settles must replace the skeleton rows with the existing
// failure UI at the deadline, and Retry must load the real inventory.
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error -- Bun supplies this test-only module; the app tsconfig omits Bun types.
import { jest, mock } from 'bun:test';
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
	page: { url: new URL('http://localhost/servers'), params: {}, data: {} }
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
const { ServerSchema, ServerStatus } = await import('$lib/proto/carbonpanel/v1/common_pb');
const { serverInventory, LIST_SERVERS_TIMEOUT_MS } = await import('$lib/stores/servers');
const { default: ServersPage } = await import('./+page.svelte');

const originalServerClient = rpcClient.server;

afterEach(() => {
	jest.useRealTimers();
	serverInventory.reset();
	(rpcClient as unknown as { server: typeof originalServerClient }).server = originalServerClient;
});

// Let pending promises and Svelte's effect queue drain without needing a
// wall-clock wait, so the fake-timer test stays deterministic.
const settle = async () => {
	for (let i = 0; i < 20; i += 1) await Promise.resolve();
};

test('a hung ListServers shows Retry at the deadline and Retry loads the fleet', async () => {
	jest.useFakeTimers();
	serverInventory.reset();

	const recovered = [
		create(ServerSchema, {
			id: 'srv-1',
			name: 'survival',
			status: ServerStatus.RUNNING
		})
	];
	let calls = 0;
	const hung = new Promise<never>(() => {});
	(rpcClient as unknown as { server: { listServers: () => Promise<unknown> } }).server = {
		listServers: () => {
			calls += 1;
			return calls === 1 ? hung : Promise.resolve({ servers: recovered });
		}
	};

	const target = document.createElement('div');
	document.body.appendChild(target);
	const originalConsoleError = console.error;
	console.error = () => {};
	const instance = mount(ServersPage as never, { target });
	const skeleton = () => target.querySelector('[role="status"][aria-label="Loading servers"]');
	const failure = () => target.querySelector('[role="alert"]');
	const retryButton = () =>
		Array.from(target.querySelectorAll('button')).find((button) =>
			button.textContent?.includes('Retry')
		);

	try {
		await settle();
		assert.ok(skeleton(), 'the initial load holds the fleet skeletons');
		assert.equal(failure(), null, 'no failure is shown while the request is still pending');
		assert.equal(calls, 1, 'the page starts one ListServers request');

		jest.advanceTimersByTime(LIST_SERVERS_TIMEOUT_MS - 1);
		await settle();
		assert.ok(skeleton(), 'skeletons remain before the deadline');
		assert.equal(failure(), null);

		jest.advanceTimersByTime(1);
		await settle();
		assert.equal(skeleton(), null, 'the deadline replaces the skeletons');
		const alert = failure();
		assert.ok(alert, 'the existing failure surface takes over');
		assert.match(alert.textContent ?? '', /Failed to load servers/);
		assert.match(alert.textContent ?? '', /timed out/i);

		const retry = retryButton();
		assert.ok(retry, 'the failure surface offers Retry');
		(retry as HTMLButtonElement).click();
		await settle();

		assert.equal(failure(), null, 'a successful retry clears the failure surface');
		assert.match(target.textContent ?? '', /survival/, 'the recovered fleet is rendered');
		assert.equal(calls, 2, 'Retry starts a fresh ListServers request');
	} finally {
		console.error = originalConsoleError;
		unmount(instance);
		target.remove();
	}
});
