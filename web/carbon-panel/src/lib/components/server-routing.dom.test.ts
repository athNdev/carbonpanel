// SPDX-License-Identifier: MPL-2.0
// Real-DOM coverage for the routing baseline: a save that finishes for one
// server after the panel moved to another must not re-baseline the new
// server's hostname (which would make it look dirty until another read lands).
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
	afterNavigate: () => {}
}));
mock.module('$app/paths', () => ({
	resolve: (path: string) => path,
	asset: (path: string) => path
}));
mock.module('$app/env', () => ({ browser: true }));
mock.module('$app/state', () => ({
	page: { url: new URL('http://localhost/'), params: {}, data: {} }
}));
mock.module('svelte-sonner', () => ({
	toast: {
		error: () => {},
		success: () => {},
		info: () => {}
	}
}));

const { createClassComponent } = await import('svelte/legacy');
const { create } = await import('@bufbuild/protobuf');
const { rpcClient } = await import('$lib/api/rpc-client');
const { ServerSchema, ServerStatus } = await import('$lib/proto/carbonpanel/v1/common_pb');
const { default: ServerRouting } = await import('./server-routing.svelte');

const originalProxyClient = rpcClient.proxy;
afterEach(() => {
	(rpcClient as unknown as { proxy: typeof originalProxyClient }).proxy = originalProxyClient;
});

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

const flush = async (ms = 60) => {
	await new Promise((resolve) => setTimeout(resolve, ms));
};

const server = create(ServerSchema, {
	id: 'srv-1',
	name: 'alpha',
	status: ServerStatus.STOPPED
});

const otherServer = create(ServerSchema, {
	id: 'srv-2',
	name: 'bravo',
	status: ServerStatus.STOPPED
});

function routingInfo(hostname: string) {
	return {
		proxyEnabled: true,
		proxyHostname: hostname,
		suggestedHostname: hostname,
		listenPort: 25565
	};
}

function saveButton(target: HTMLElement): HTMLButtonElement {
	const button = Array.from(target.querySelectorAll('button')).find(
		(candidate) => candidate.textContent?.trim() === 'Save Changes'
	);
	assert.ok(button, 'the routing form exposes its Save action');
	return button;
}

test('a routing save that resolves after a server switch does not move the new server baseline', async () => {
	const update = deferred<void>();
	const updateRequests: Array<{ serverId: string }> = [];
	const heldReads: Deferred<ReturnType<typeof routingInfo>>[] = [];
	// Once the operator is on B, hold B's post-save refresh so the test can
	// inspect the baseline before that read re-establishes it.
	let holdBReads = false;
	(rpcClient as unknown as { proxy: Record<string, unknown> }).proxy = {
		getServerRouting: (request: { serverId: string }) => {
			if (request.serverId === server.id) return Promise.resolve(routingInfo('a.example.com'));
			if (!holdBReads) return Promise.resolve(routingInfo('b.example.com'));
			const pending = deferred<ReturnType<typeof routingInfo>>();
			heldReads.push(pending);
			return pending.promise;
		},
		getProxyRoutes: async () => ({ routes: [] }),
		updateServerRouting: (request: { serverId: string }) => {
			updateRequests.push({ serverId: request.serverId });
			return update.promise;
		}
	};

	const target = document.createElement('div');
	document.body.appendChild(target);
	const ui = createClassComponent({
		component: ServerRouting as never,
		target,
		props: { server, active: true }
	});

	try {
		await flush();
		const hostnameA = target.querySelector<HTMLInputElement>('#hostname');
		assert.ok(hostnameA, 'server A renders its hostname field');
		assert.equal(hostnameA.value, 'a.example.com');

		hostnameA.value = 'a-edited.example.com';
		hostnameA.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }));
		await flush(10);
		saveButton(target).click();
		await flush(10);
		assert.equal(updateRequests.length, 1, 'server A sent its own save');

		// The operator moves to server B while A's save is still in flight.
		ui.$set({ server: otherServer });
		await flush();
		const hostnameB = target.querySelector<HTMLInputElement>('#hostname');
		assert.ok(hostnameB, 'server B renders its hostname field');
		assert.equal(hostnameB.value, 'b.example.com');
		assert.equal(saveButton(target).disabled, true, 'server B starts clean');

		holdBReads = true;
		update.resolve();
		await flush();

		assert.equal(
			saveButton(target).disabled,
			true,
			"server A's stale baseline must not mark server B's routing dirty"
		);
	} finally {
		holdBReads = false;
		for (const pending of heldReads) pending.resolve(routingInfo('b.example.com'));
		update.resolve();
		await flush(0);
		ui.$destroy();
		target.remove();
	}
});
