// SPDX-License-Identifier: MPL-2.0
// Real-DOM coverage for the settings dirty baseline: a save that finishes for
// one server after the panel moved to another must not re-baseline the new
// server's form (which would make it look dirty and gate its lifecycle).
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
const { default: ServerSettings } = await import('./server-settings.svelte');

const originalServerClient = rpcClient.server;
const originalNodeClient = rpcClient.node;
const originalMinecraftClient = rpcClient.minecraft;
afterEach(() => {
	(rpcClient as unknown as { server: typeof originalServerClient }).server = originalServerClient;
	(rpcClient as unknown as { node: typeof originalNodeClient }).node = originalNodeClient;
	(rpcClient as unknown as { minecraft: typeof originalMinecraftClient }).minecraft =
		originalMinecraftClient;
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

function saveButton(target: HTMLElement): HTMLButtonElement {
	const button = Array.from(target.querySelectorAll('button')).find(
		(candidate) => candidate.textContent?.trim() === 'Save Changes'
	);
	assert.ok(button, 'the settings form exposes its Save action');
	return button;
}

/** The Save action while it also renders the in-flight spinner label. */
function saveAction(target: HTMLElement): HTMLButtonElement {
	const button = Array.from(target.querySelectorAll('button')).find((candidate) =>
		candidate.textContent?.includes('Save Changes')
	);
	assert.ok(button, 'the settings form exposes its Save action');
	return button;
}

test('a save that resolves after a server switch does not move the new server baseline', async () => {
	const pending = deferred<void>();
	const updates: Array<{ id: string; name: string }> = [];
	(rpcClient as unknown as { server: Record<string, unknown> }).server = {
		updateServer: (request: { id: string; name: string }) => {
			updates.push({ id: request.id, name: request.name });
			return pending.promise;
		}
	};
	(rpcClient as unknown as { node: Record<string, unknown> }).node = {
		listNodes: async () => ({ nodes: [] })
	};
	(rpcClient as unknown as { minecraft: Record<string, unknown> }).minecraft = {
		getMinecraftVersions: async () => ({ versions: [] }),
		getModLoaders: async () => ({ modloaders: [] }),
		getDockerImages: async () => ({ images: [] }),
		getLoaderVersions: async () => ({ versions: [] })
	};

	const target = document.createElement('div');
	document.body.appendChild(target);
	const ui = createClassComponent({
		component: ServerSettings as never,
		target,
		props: { server }
	});

	try {
		await flush();
		const nameA = target.querySelector<HTMLInputElement>('#name');
		assert.ok(nameA, 'server A renders its name field');
		assert.equal(nameA.value, 'alpha');

		nameA.value = 'alpha-edited';
		nameA.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }));
		await flush(10);
		assert.equal(saveButton(target).disabled, false, 'server A is dirty after the edit');

		saveButton(target).click();
		await flush(10);
		assert.equal(updates.length, 1, 'server A sent its own save');
		assert.equal(updates[0].id, server.id);

		// The operator moves to server B while A's save is still in flight.
		ui.$set({ server: otherServer });
		await flush();
		const nameB = target.querySelector<HTMLInputElement>('#name');
		assert.ok(nameB, 'server B renders its name field');
		assert.equal(nameB.value, 'bravo');
		assert.equal(saveButton(target).disabled, true, 'server B starts clean');

		pending.resolve();
		await flush();

		assert.equal(
			target.querySelector<HTMLInputElement>('#name')?.value,
			'bravo',
			"server A's stale completion must not replace server B's form"
		);
		assert.equal(
			saveButton(target).disabled,
			true,
			"server A's stale baseline must not mark server B dirty"
		);
	} finally {
		pending.resolve();
		await flush(0);
		ui.$destroy();
		target.remove();
	}
});

test('a stale settings save cannot clear a newer save in flight', async () => {
	const pending = new Map<string, Deferred<void>>();
	(rpcClient as unknown as { server: Record<string, unknown> }).server = {
		updateServer: (request: { id: string }) => {
			const save = deferred<void>();
			pending.set(request.id, save);
			return save.promise;
		}
	};
	(rpcClient as unknown as { node: Record<string, unknown> }).node = {
		listNodes: async () => ({ nodes: [] })
	};
	(rpcClient as unknown as { minecraft: Record<string, unknown> }).minecraft = {
		getMinecraftVersions: async () => ({ versions: [] }),
		getModLoaders: async () => ({ modloaders: [] }),
		getDockerImages: async () => ({ images: [] }),
		getLoaderVersions: async () => ({ versions: [] })
	};

	const target = document.createElement('div');
	document.body.appendChild(target);
	const ui = createClassComponent({
		component: ServerSettings as never,
		target,
		props: { server }
	});

	try {
		await flush();
		const nameA = target.querySelector<HTMLInputElement>('#name');
		assert.ok(nameA, 'server A renders its name field');
		nameA.value = 'alpha-edited';
		nameA.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }));
		await flush(10);
		saveButton(target).click();
		await flush(10);
		assert.ok(pending.has(server.id), 'server A sent its own save');

		// The operator moves to B and starts a newer save while A is in flight.
		ui.$set({ server: otherServer });
		await flush();
		const nameB = target.querySelector<HTMLInputElement>('#name');
		assert.ok(nameB, 'server B renders its name field');
		nameB.value = 'bravo-edited';
		nameB.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }));
		await flush(10);
		saveAction(target).click();
		await flush(10);
		assert.ok(pending.has(otherServer.id), 'server B sent its own save');

		pending.get(server.id)?.resolve();
		await flush();
		assert.equal(
			saveAction(target).disabled,
			true,
			"server A's stale completion must not re-enable server B's Save while B is saving"
		);

		pending.get(otherServer.id)?.resolve();
		await flush();
		assert.equal(target.querySelector<HTMLInputElement>('#name')?.value, 'bravo-edited');
		assert.equal(saveAction(target).disabled, true, 'server B saved and is clean');
	} finally {
		pending.get(server.id)?.resolve();
		pending.get(otherServer.id)?.resolve();
		await flush(0);
		ui.$destroy();
		target.remove();
	}
});
