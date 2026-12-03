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
const { Code } = await import('@connectrpc/connect');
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

test('ListServers sends silent call options and an abortable deadline that cleans up', async () => {
	jest.useFakeTimers();
	serverInventory.reset();

	type ListCall = { headers?: Headers; signal?: AbortSignal };
	let call: ListCall | undefined;
	(
		rpcClient as unknown as {
			server: { listServers: (_request: unknown, options?: ListCall) => Promise<unknown> };
		}
	).server = {
		listServers: (_request, options) => {
			call = options;
			return new Promise<never>(() => {});
		}
	};

	// A non-silent refresh still asks the inventory's one failure surface to
	// report the error, so ListServers itself must be silent at the transport.
	const request = serverInventory.refresh(false, false);
	const rejected = assert.rejects(request, (error: unknown) => {
		const failure = error as { code?: unknown; message?: unknown };
		return (
			failure.code === Code.DeadlineExceeded &&
			typeof failure.message === 'string' &&
			/ListServers did not settle/.test(failure.message)
		);
	});
	await settle();

	assert.ok(call, 'the inventory started the ListServers call');
	assert.equal(
		call.headers?.get('X-Silent-Request'),
		'true',
		'a non-silent inventory refresh still sends silent call options'
	);
	assert.ok(call.signal instanceof AbortSignal, 'the deadline is wired to the transport');
	assert.equal(call.signal.aborted, false, 'the transport is not aborted before the deadline');
	assert.equal(jest.getTimerCount(), 1, 'the deadline timer is armed');

	jest.advanceTimersByTime(LIST_SERVERS_TIMEOUT_MS - 1);
	await settle();
	assert.equal(call.signal.aborted, false, 'the transport survives until the deadline');
	assert.equal(jest.getTimerCount(), 1, 'the deadline timer still runs before the deadline');

	jest.advanceTimersByTime(1);
	await settle();
	await rejected;

	assert.equal(call.signal.aborted, true, 'the deadline aborts the transport');
	assert.equal(jest.getTimerCount(), 0, 'the deadline timer is cleared after settling');
});
