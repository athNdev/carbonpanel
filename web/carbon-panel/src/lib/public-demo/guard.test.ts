// SPDX-License-Identifier: MPL-2.0
// Deny-by-default seams for the public demo: REST dispatcher, fetch, XHR,
// beacons, native sockets and external navigation.
import test, { afterEach, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import '../../../test/dom-setup.mjs';
import { PublicDemoRuntime } from './runtime';
import { installPublicDemoNetworkGuard } from './guard';

const originals = {
	fetch: globalThis.fetch,
	xhr: window.XMLHttpRequest,
	websocket: window.WebSocket,
	sendBeacon: navigator.sendBeacon,
	open: window.open
};

let runtime: PublicDemoRuntime;

beforeEach(() => {
	runtime = new PublicDemoRuntime();
});

afterEach(() => {
	runtime.reset();
	globalThis.fetch = originals.fetch;
	window.XMLHttpRequest = originals.xhr;
	window.WebSocket = originals.websocket;
	if (originals.sendBeacon) navigator.sendBeacon = originals.sendBeacon;
	window.open = originals.open;
	delete (window as Window & { __carbonPublicDemoGuard?: boolean }).__carbonPublicDemoGuard;
});

test('fetch allows static assets and local REST, and refuses everything else', async () => {
	let staticCalls = 0;
	globalThis.fetch = (async (input: RequestInfo | URL) => {
		staticCalls++;
		return new Response(`static:${String(input)}`, { status: 200 });
	}) as typeof fetch;
	runtime.registerRestHandler('GET', '/api/v1/demo/:id', ({ params }) =>
		Promise.resolve(
			new Response(JSON.stringify({ id: params.id }), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			})
		)
	);

	assert.equal(installPublicDemoNetworkGuard(runtime), true);
	assert.equal(installPublicDemoNetworkGuard(runtime), false);

	const staticResponse = await fetch('/assets/app.js');
	assert.equal(staticResponse.status, 200);
	assert.equal(staticCalls, 1);

	const rest = await fetch('/api/v1/demo/demo-vanilla');
	assert.equal(rest.status, 200);
	assert.deepEqual(await rest.json(), { id: 'demo-vanilla' });

	const unknown = await fetch('/api/v1/private');
	assert.equal(unknown.status, 501);
	assert.equal((await unknown.json()).error.code, 'public_demo_unavailable');

	const external = await fetch('https://example.invalid/collect');
	assert.equal(external.status, 403);

	const rpc = await fetch('/carbonpanel.v1.ServerService/ListServers', { method: 'POST' });
	assert.equal(rpc.status, 501);
	assert.equal(runtime.properties().deniedRequests.length >= 3, true);
});

test('XHR, beacons and native sockets fail closed without external traffic', async () => {
	globalThis.fetch = originals.fetch;
	installPublicDemoNetworkGuard(runtime);

	const xhr = new window.XMLHttpRequest();
	xhr.open('PUT', '/api/v1/upload');
	xhr.send();
	await Promise.resolve();
	assert.equal(xhr.status, 501);
	assert.match(xhr.responseText, /public_demo_unavailable/);

	assert.equal(navigator.sendBeacon('/api/v1/beacon', 'data'), false);
	assert.throws(() => new window.WebSocket('wss://example.invalid/ws'));
	assert.equal(window.open('https://example.invalid/popup'), null);
});
