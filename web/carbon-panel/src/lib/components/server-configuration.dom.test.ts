// SPDX-License-Identifier: MPL-2.0
// Real-DOM coverage for the server configuration staging window. An older
// getUpdateBatch read may resolve after the operator saves, or after the panel
// has switched to another server; it must not overwrite the window shown.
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

const { mount, unmount } = await import('svelte');
const { createClassComponent } = await import('svelte/legacy');
const { create } = await import('@bufbuild/protobuf');
const { rpcClient } = await import('$lib/api/rpc-client');
const { ServerSchema, ServerStatus } = await import('$lib/proto/carbonpanel/v1/common_pb');
const { ConfigApplyWindow, ConfigCategorySchema, ConfigPropertySchema } =
	await import('$lib/proto/carbonpanel/v1/config_pb');
const { default: ServerConfiguration } = await import('./server-configuration.svelte');

const originalConfigClient = rpcClient.config;
afterEach(() => {
	(rpcClient as unknown as { config: typeof originalConfigClient }).config = originalConfigClient;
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
	name: 'survival',
	status: ServerStatus.STOPPED
});

const otherServer = create(ServerSchema, {
	id: 'srv-2',
	name: 'creative',
	status: ServerStatus.STOPPED
});

function config(value: string) {
	return [
		create(ConfigCategorySchema, {
			name: 'Gameplay',
			properties: [
				create(ConfigPropertySchema, {
					key: 'motd',
					label: 'MOTD',
					value,
					type: 'text',
					required: false,
					system: false,
					ephemeral: false,
					envVar: 'MOTD',
					options: []
				})
			]
		})
	];
}

function batch(window: number, applyAtUnix: bigint, idleMinutes = 0) {
	return { open: true, window, applyAtUnix, idleMinutes, items: [] };
}

// A representative settings group: editable text/checkbox/number, a managed
// (system) field, a password field and an override-able default field.
function richConfig(values: { motd?: string; pvp?: string; maxPlayers?: string } = {}) {
	return [
		create(ConfigCategorySchema, {
			name: 'Gameplay',
			properties: [
				create(ConfigPropertySchema, {
					key: 'motd',
					label: 'MOTD',
					value: values.motd ?? 'hello',
					type: 'text',
					required: false,
					system: false,
					ephemeral: false,
					envVar: 'MOTD',
					options: [],
					defaultValue: 'A Minecraft Server'
				}),
				create(ConfigPropertySchema, {
					key: 'pvp',
					label: 'PvP',
					value: values.pvp ?? 'true',
					type: 'checkbox',
					required: false,
					system: false,
					ephemeral: false,
					envVar: 'PVP',
					options: []
				}),
				create(ConfigPropertySchema, {
					key: 'maxPlayers',
					label: 'Max players',
					value: values.maxPlayers ?? '20',
					type: 'number',
					required: false,
					system: false,
					ephemeral: false,
					envVar: 'MAX_PLAYERS',
					options: []
				}),
				create(ConfigPropertySchema, {
					key: 'seed',
					label: 'World seed',
					value: 'fixed',
					type: 'text',
					required: false,
					system: true,
					ephemeral: false,
					envVar: 'SEED',
					options: []
				}),
				create(ConfigPropertySchema, {
					key: 'rconPassword',
					label: 'RCON password',
					value: 'hunter2',
					type: 'password',
					required: false,
					system: false,
					ephemeral: false,
					envVar: 'RCON_PASSWORD',
					options: [],
					defaultValue: 'generate-one'
				}),
				create(ConfigPropertySchema, {
					key: 'resourcePack',
					label: 'Resource pack',
					value: 'pack.zip',
					type: 'text',
					required: false,
					system: false,
					ephemeral: false,
					envVar: 'RESOURCE_PACK',
					options: [],
					defaultValue: 'vanilla'
				}),
				create(ConfigPropertySchema, {
					key: 'levelName',
					label: 'Level name',
					value: '',
					type: 'text',
					required: false,
					system: false,
					ephemeral: false,
					envVar: 'LEVEL_NAME',
					options: [],
					defaultValue: 'world'
				})
			]
		})
	];
}

function control(target: HTMLElement, key: string): HTMLInputElement {
	const input = target.querySelector(`input[id$="-${key}"]`) as HTMLInputElement | null;
	assert.ok(input, `the ${key} control renders`);
	return input;
}

function button(target: HTMLElement, text: string): HTMLButtonElement | undefined {
	return Array.from(target.querySelectorAll('button')).find(
		(button) => button.textContent?.trim() === text
	) as HTMLButtonElement | undefined;
}

function type(input: HTMLInputElement, value: string) {
	input.value = value;
	input.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }));
}

function closedBatch() {
	return {
		open: false,
		window: ConfigApplyWindow.UNSPECIFIED,
		applyAtUnix: 0n,
		idleMinutes: 0,
		items: []
	};
}

// The component renders the UTC value as a local datetime input; mirror its
// conversion instead of hard-coding a workstation timezone.
function localValue(unix: number): string {
	const when = new Date(unix * 1000);
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}T${pad(
		when.getHours()
	)}:${pad(when.getMinutes())}`;
}

test('a late staging-window read cannot overwrite the window the operator just saved', async () => {
	const batches: Deferred<ReturnType<typeof batch>>[] = [];
	const savedUnix = Math.floor(new Date(2026, 11, 1, 10, 0, 0).getTime() / 1000);
	const staleUnix = savedUnix + 7 * 24 * 60 * 60;
	const configClient = {
		getServerConfig: async () => ({ categories: config('old') }),
		getUpdateBatch: () => {
			const pending = deferred<ReturnType<typeof batch>>();
			batches.push(pending);
			return pending.promise;
		},
		updateServerConfig: async () => ({ categories: config('new') })
	};
	(rpcClient as unknown as { config: typeof configClient }).config = configClient;

	const target = document.createElement('div');
	document.body.appendChild(target);
	const instance = mount(ServerConfiguration, { target, props: { server } });
	const cleanup = () => {
		unmount(instance);
		target.remove();
	};

	try {
		await flush();
		assert.ok(batches.length >= 2, 'mount reads the open batch');
		const motd = target.querySelector('input[id$="-motd"]') as HTMLInputElement | null;
		assert.ok(motd, 'the configuration field renders');
		motd.value = 'new';
		motd.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, data: 'new' }));
		await flush(10);

		const pickTime = target.querySelector(
			'input[type="radio"][value="time"]'
		) as HTMLInputElement | null;
		assert.ok(pickTime, 'the staging window offers a timestamp');
		pickTime.click();
		await flush(10);

		const applyAt = target.querySelector('input[type="datetime-local"]') as HTMLInputElement;
		assert.ok(applyAt, 'the timestamp control renders');
		applyAt.value = localValue(savedUnix);
		applyAt.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }));
		await flush(10);

		const stage = Array.from(target.querySelectorAll('button')).find(
			(button) => button.textContent?.trim() === 'Stage'
		) as HTMLButtonElement | undefined;
		assert.ok(stage, 'the staging action is available');
		stage.click();
		await flush();

		const savedBatch = batches[batches.length - 1];
		assert.ok(savedBatch, 'saving reads the stored window back');
		savedBatch.resolve(batch(ConfigApplyWindow.AT_TIME, BigInt(savedUnix)));
		await flush();
		assert.equal(
			(target.querySelector('input[type="datetime-local"]') as HTMLInputElement).value,
			localValue(savedUnix),
			'the saved window is shown after the save settles'
		);

		// Resolve the reads that started before the save, newest-first.
		for (let i = batches.length - 2; i >= 0; i -= 1) {
			batches[i].resolve(batch(ConfigApplyWindow.AT_TIME, BigInt(staleUnix)));
			await flush(10);
		}
		assert.equal(
			(target.querySelector('input[type="datetime-local"]') as HTMLInputElement).value,
			localValue(savedUnix),
			'a pre-save batch read must not overwrite the saved window'
		);
	} finally {
		cleanup();
	}
});

test('a batch read held for one server cannot paint another server after the prop changes', async () => {
	const calls: Array<{ serverId: string; pending: Deferred<ReturnType<typeof batch>> }> = [];
	const bUnix = Math.floor(new Date(2026, 11, 1, 10, 0, 0).getTime() / 1000);
	const aUnix = bUnix + 7 * 24 * 60 * 60;
	const configClient = {
		getServerConfig: async () => ({ categories: config('value') }),
		getUpdateBatch: (request: { serverId: string }) => {
			const pending = deferred<ReturnType<typeof batch>>();
			calls.push({ serverId: request.serverId, pending });
			return pending.promise;
		},
		updateServerConfig: async () => ({ categories: config('saved') })
	};
	(rpcClient as unknown as { config: typeof configClient }).config = configClient;

	const target = document.createElement('div');
	document.body.appendChild(target);
	const ui = createClassComponent({
		component: ServerConfiguration as never,
		target,
		props: { server }
	});

	try {
		await flush();
		const heldA = calls.filter((call) => call.serverId === server.id);
		assert.ok(heldA.length >= 1, 'server A reads its open batch');

		// The route drops the server while the next one loads. No batch read
		// starts without a server, so A's read is still the newest generation
		// when it settles.
		ui.$set({ server: undefined });
		await flush();
		heldA[heldA.length - 1].pending.resolve(batch(ConfigApplyWindow.AT_TIME, BigInt(aUnix)));
		await flush();

		// The panel now mounts server B, whose own read is still in flight.
		ui.$set({ server: otherServer });
		await flush();
		assert.ok(
			calls.some((call) => call.serverId === otherServer.id),
			'server B reads its own open batch'
		);

		const leaked = target.querySelector('input[type="datetime-local"]') as HTMLInputElement | null;
		assert.notEqual(
			leaked?.value,
			localValue(aUnix),
			"server A's staging window must not paint server B"
		);

		const heldB = calls.find((call) => call.serverId === otherServer.id);
		assert.ok(heldB, 'server B read is captured');
		heldB.pending.resolve(batch(ConfigApplyWindow.AT_TIME, BigInt(bUnix)));
		await flush();

		const applyAt = target.querySelector('input[type="datetime-local"]') as HTMLInputElement | null;
		assert.ok(applyAt, 'server B renders the staging window after its own read settles');
		assert.equal(applyAt.value, localValue(bUnix), 'server B shows its own staging window');
		assert.notEqual(
			applyAt.value,
			localValue(aUnix),
			"server A's staging window never reaches server B"
		);
	} finally {
		// Settle anything still held so no read outlives the mounted component.
		for (const call of calls) call.pending.resolve(batch(ConfigApplyWindow.NEXT_RESTART, 0n));
		await flush(0);
		ui.$destroy();
		target.remove();
	}
});

test('a window applied for the previous server is cleared before the next read settles', async () => {
	const calls: Array<{ serverId: string; pending: Deferred<ReturnType<typeof batch>> }> = [];
	const aUnix = Math.floor(new Date(2026, 11, 1, 10, 0, 0).getTime() / 1000);
	const configClient = {
		getServerConfig: async () => ({ categories: config('value') }),
		getUpdateBatch: (request: { serverId: string }) => {
			const pending = deferred<ReturnType<typeof batch>>();
			calls.push({ serverId: request.serverId, pending });
			return pending.promise;
		},
		updateServerConfig: async () => ({ categories: config('saved') })
	};
	(rpcClient as unknown as { config: typeof configClient }).config = configClient;

	const target = document.createElement('div');
	document.body.appendChild(target);
	const ui = createClassComponent({
		component: ServerConfiguration as never,
		target,
		props: { server }
	});

	const pendingFor = (serverId: string) =>
		calls.filter((call) => call.serverId === serverId).at(-1);

	try {
		await flush();
		const heldA = pendingFor(server.id);
		assert.ok(heldA, 'server A reads its open batch');

		// Resolve A's read while A is displayed so its window is really applied.
		heldA.pending.resolve(batch(ConfigApplyWindow.AT_TIME, BigInt(aUnix), 45));
		await flush();
		const shownOnA = target.querySelector(
			'input[type="datetime-local"]'
		) as HTMLInputElement | null;
		assert.ok(shownOnA, 'server A renders its own staging window');
		assert.equal(shownOnA.value, localValue(aUnix), "server A's applied window is shown on A");

		// Switch to B while B's read is still in flight.
		ui.$set({ server: otherServer });
		await flush();
		const heldB = pendingFor(otherServer.id);
		assert.ok(heldB, 'server B reads its own open batch');

		const defaultChoice = target.querySelector(
			'input[type="radio"][value="next"]'
		) as HTMLInputElement | null;
		assert.ok(defaultChoice?.checked, 'server B starts from the default window');
		assert.equal(
			target.querySelector('input[type="datetime-local"]'),
			null,
			"server A's timestamp control is not carried into server B"
		);
		const discardWhilePending = Array.from(target.querySelectorAll('button')).find(
			(button) => button.textContent?.trim() === 'Discard batch'
		);
		assert.equal(
			discardWhilePending,
			undefined,
			"server A's open batch is not carried into server B"
		);

		// A's timestamp and idle minutes must not be offered as B's window either.
		(target.querySelector('input[type="radio"][value="time"]') as HTMLInputElement).click();
		await flush(10);
		assert.equal(
			(target.querySelector('input[type="datetime-local"]') as HTMLInputElement).value,
			'',
			"server A's timestamp is not offered on server B"
		);
		(target.querySelector('input[type="radio"][value="idle"]') as HTMLInputElement).click();
		await flush(10);
		assert.equal(
			(target.querySelector('input[type="number"]') as HTMLInputElement).value,
			'15',
			"server A's idle minutes are not offered on server B"
		);
		(target.querySelector('input[type="radio"][value="next"]') as HTMLInputElement).click();
		await flush(10);

		// B has no open batch: the default window must survive the closed read.
		heldB.pending.resolve(closedBatch());
		await flush();
		const settledChoice = target.querySelector(
			'input[type="radio"][value="next"]'
		) as HTMLInputElement | null;
		assert.ok(settledChoice?.checked, 'server B stays on the default window after a closed batch');
		assert.equal(
			target.querySelector('input[type="datetime-local"]'),
			null,
			"server B's closed batch leaves no timestamp control"
		);
	} finally {
		for (const call of calls) call.pending.resolve(closedBatch());
		await flush(0);
		ui.$destroy();
		target.remove();
	}
});

test('a batch read held while the server is unloaded cannot paint the same server when it returns', async () => {
	const calls: Array<{ serverId: string; pending: Deferred<ReturnType<typeof batch>> }> = [];
	const aUnix = Math.floor(new Date(2026, 11, 1, 10, 0, 0).getTime() / 1000);
	const configClient = {
		getServerConfig: async () => ({ categories: config('value') }),
		getUpdateBatch: (request: { serverId: string }) => {
			const pending = deferred<ReturnType<typeof batch>>();
			calls.push({ serverId: request.serverId, pending });
			return pending.promise;
		},
		updateServerConfig: async () => ({ categories: config('saved') })
	};
	(rpcClient as unknown as { config: typeof configClient }).config = configClient;

	const target = document.createElement('div');
	document.body.appendChild(target);
	const ui = createClassComponent({
		component: ServerConfiguration as never,
		target,
		props: { server }
	});

	try {
		await flush();
		const heldA = calls.filter((call) => call.serverId === server.id);
		assert.ok(heldA.length >= 1, 'server A reads its open batch');
		const mountReads = heldA.length;

		// The route drops the server while the same server reloads. No reset and
		// no new read run, so the generation check alone cannot reject A's read.
		ui.$set({ server: undefined });
		await flush();
		// Only the newest of A's mount reads passes the generation check.
		for (const call of heldA) {
			call.pending.resolve(batch(ConfigApplyWindow.AT_TIME, BigInt(aUnix), 45));
		}
		await flush();

		// Back to the same server: the id is unchanged, so the server-change
		// reset must not run and must not hide a leaked window either.
		ui.$set({ server });
		await flush();
		assert.equal(
			calls.filter((call) => call.serverId === server.id).length,
			mountReads,
			'returning to the same server starts no new batch read'
		);

		const applyAt = target.querySelector('input[type="datetime-local"]') as HTMLInputElement | null;
		assert.equal(
			applyAt,
			null,
			"server A's read, held while the server was unloaded, is not applied when A returns"
		);
		const defaultChoice = target.querySelector(
			'input[type="radio"][value="next"]'
		) as HTMLInputElement | null;
		assert.ok(
			defaultChoice?.checked,
			'returning to the same server keeps the default next-restart window'
		);
		assert.notEqual(
			(target.querySelector('input[type="datetime-local"]') as HTMLInputElement | null)?.value,
			localValue(aUnix),
			"server A's held timestamp is never offered as its window"
		);
	} finally {
		for (const call of calls) call.pending.resolve(closedBatch());
		await flush(0);
		ui.$destroy();
		target.remove();
	}
});

test('a save that resolves after a server switch does not apply the previous server response', async () => {
	const update = deferred<{ categories: ReturnType<typeof config> }>();
	const updateRequests: Array<{ serverId: string; updates: Record<string, string> }> = [];
	const configClient = {
		getServerConfig: async (request: { serverId: string }) => ({
			categories: config(request.serverId === server.id ? 'a-value' : 'b-value')
		}),
		getUpdateBatch: async () => closedBatch(),
		updateServerConfig: (request: { serverId: string; updates: Record<string, string> }) => {
			updateRequests.push({ serverId: request.serverId, updates: request.updates });
			return update.promise;
		}
	};
	(rpcClient as unknown as { config: typeof configClient }).config = configClient;

	const target = document.createElement('div');
	document.body.appendChild(target);
	const ui = createClassComponent({
		component: ServerConfiguration as never,
		target,
		props: { server }
	});

	try {
		await flush();
		const motdA = target.querySelector('input[id$="-motd"]') as HTMLInputElement | null;
		assert.ok(motdA, 'server A renders its configuration');
		assert.equal(motdA.value, 'a-value');

		motdA.value = 'a-edited';
		motdA.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }));
		await flush(10);

		const applyNow = Array.from(target.querySelectorAll('button')).find(
			(button) => button.textContent?.trim() === 'Apply now'
		) as HTMLButtonElement | undefined;
		assert.ok(applyNow, 'server A can save its configuration');
		applyNow.click();
		await flush(10);
		assert.equal(updateRequests.length, 1, 'server A sent its own save');
		assert.equal(updateRequests[0].serverId, server.id);

		// The operator moves to server B while A's save is still in flight.
		ui.$set({ server: otherServer });
		await flush();
		const motdB = target.querySelector('input[id$="-motd"]') as HTMLInputElement | null;
		assert.ok(motdB, 'server B renders its own configuration');
		assert.equal(motdB.value, 'b-value');

		update.resolve({ categories: config('a-saved') });
		await flush();

		const reset = Array.from(target.querySelectorAll('button')).find(
			(button) => button.textContent?.trim() === 'Reset'
		) as HTMLButtonElement | undefined;
		assert.ok(reset, 'the configuration toolbar exposes Reset');
		assert.equal(
			(target.querySelector('input[id$="-motd"]') as HTMLInputElement).value,
			'b-value',
			"server A's response must not replace the configuration shown for server B"
		);
		assert.equal(
			reset.disabled,
			true,
			"server A's stale baseline must not mark server B's configuration dirty"
		);
	} finally {
		ui.$destroy();
		target.remove();
	}
});

test('a closed batch read clears the window an earlier read reported', async () => {
	const calls: Deferred<ReturnType<typeof batch>>[] = [];
	const tUnix = Math.floor(new Date(2026, 11, 1, 10, 0, 0).getTime() / 1000);
	const configClient = {
		getServerConfig: async () => ({ categories: config('value') }),
		getUpdateBatch: () => {
			const pending = deferred<ReturnType<typeof batch>>();
			calls.push(pending);
			return pending.promise;
		},
		updateServerConfig: async () => ({ categories: config('saved') }),
		discardUpdateBatch: async () => ({})
	};
	(rpcClient as unknown as { config: typeof configClient }).config = configClient;

	const target = document.createElement('div');
	document.body.appendChild(target);
	const ui = createClassComponent({
		component: ServerConfiguration as never,
		target,
		props: { server }
	});

	try {
		await flush();
		const applied = calls.at(-1);
		assert.ok(applied, 'the panel reads the open batch');
		applied.resolve(batch(ConfigApplyWindow.AT_TIME, BigInt(tUnix), 42));
		await flush();
		assert.equal(
			(target.querySelector('input[type="datetime-local"]') as HTMLInputElement).value,
			localValue(tUnix),
			'the reported window is applied'
		);

		const discard = Array.from(target.querySelectorAll('button')).find(
			(button) => button.textContent?.trim() === 'Discard batch'
		) as HTMLButtonElement | undefined;
		assert.ok(discard, 'the open batch can be discarded');
		discard.click();
		await flush();

		const reread = calls.at(-1);
		assert.ok(reread, 'discarding reads the batch back');
		reread.resolve(closedBatch());
		await flush();

		const cleared = target.querySelector('input[type="datetime-local"]') as HTMLInputElement | null;
		assert.equal(cleared, null, 'a closed batch removes the timestamp control');
		const nextChoice = target.querySelector(
			'input[type="radio"][value="next"]'
		) as HTMLInputElement | null;
		assert.ok(nextChoice?.checked, 'a closed batch restores the default window');

		// The stale timestamp and idle minutes must not come back when the
		// operator opens those controls after the closed read.
		(target.querySelector('input[type="radio"][value="time"]') as HTMLInputElement).click();
		await flush(10);
		assert.equal(
			(target.querySelector('input[type="datetime-local"]') as HTMLInputElement).value,
			'',
			'a closed batch clears the timestamp an earlier read reported'
		);
		(target.querySelector('input[type="radio"][value="idle"]') as HTMLInputElement).click();
		await flush(10);
		assert.equal(
			(target.querySelector('input[type="number"]') as HTMLInputElement).value,
			'15',
			'a closed batch resets idle minutes to the default'
		);
	} finally {
		for (const call of calls) call.resolve(closedBatch());
		await flush(0);
		ui.$destroy();
		target.remove();
	}
});

test('migrated Carbon controls keep row labels, names and native field semantics', async () => {
	const configClient = {
		getServerConfig: async () => ({ categories: richConfig() }),
		getUpdateBatch: async () => closedBatch(),
		updateServerConfig: async () => ({ categories: richConfig() })
	};
	(rpcClient as unknown as { config: typeof configClient }).config = configClient;

	const target = document.createElement('div');
	document.body.appendChild(target);
	const instance = mount(ServerConfiguration, { target, props: { server } });

	try {
		await flush();

		const motd = control(target, 'motd');
		assert.equal(motd.type, 'text');
		assert.equal(motd.value, 'hello');
		assert.equal(motd.disabled, false);
		const motdLabel = target.querySelector(`label[for="${motd.id}"]`);
		assert.ok(motdLabel, 'the row label targets the Carbon text input');
		assert.equal(motdLabel.textContent?.trim(), 'MOTD');

		const pvp = control(target, 'pvp');
		assert.equal(pvp.type, 'checkbox', 'the switch is a Carbon-native checkbox');
		assert.equal(pvp.checked, true);
		assert.equal(
			target.querySelector(`[id="${pvp.getAttribute('aria-labelledby')}"]`)?.textContent?.trim(),
			'PvP',
			'the checkbox keeps the row label as its accessible name'
		);

		const maxPlayers = control(target, 'maxPlayers');
		assert.equal(maxPlayers.type, 'number');
		assert.equal(maxPlayers.value, '20');

		const password = control(target, 'rconPassword');
		assert.equal(password.type, 'password');
		assert.equal(password.value, 'hunter2');
		assert.equal(password.placeholder, '', 'password values never leak into a placeholder');

		const seed = control(target, 'seed');
		assert.equal(seed.disabled, true, 'managed fields stay read-only');
		assert.equal(
			target.querySelector('button[aria-label="Override World seed"]'),
			null,
			'managed fields cannot be overridden'
		);

		const levelName = control(target, 'levelName');
		assert.equal(levelName.disabled, true, 'an unset optional field starts on its default');
		assert.equal(levelName.value, 'world');
		assert.equal(button(target, 'Apply now')?.disabled, true, 'an untouched form cannot be saved');
	} finally {
		unmount(instance);
		target.remove();
	}
});

test('edited values, checkbox toggles and numeric text reach the save payload', async () => {
	const requests: Array<{ serverId: string; updates: Record<string, string> }> = [];
	const configClient = {
		getServerConfig: async () => ({ categories: richConfig() }),
		getUpdateBatch: async () => closedBatch(),
		updateServerConfig: async (request: { serverId: string; updates: Record<string, string> }) => {
			requests.push(request);
			return { categories: richConfig({ motd: 'edited', pvp: 'false', maxPlayers: '30' }) };
		}
	};
	(rpcClient as unknown as { config: typeof configClient }).config = configClient;

	const target = document.createElement('div');
	document.body.appendChild(target);
	const instance = mount(ServerConfiguration, { target, props: { server } });

	try {
		await flush();

		type(control(target, 'motd'), 'edited');
		const pvp = control(target, 'pvp');
		pvp.checked = false;
		pvp.dispatchEvent(new Event('change', { bubbles: true }));
		type(control(target, 'maxPlayers'), '30');
		await flush(10);

		const applyNow = button(target, 'Apply now');
		assert.ok(applyNow, 'the save action is available');
		assert.equal(applyNow.disabled, false, 'an edited form can be saved');
		applyNow.click();
		await flush();

		assert.equal(requests.length, 1);
		assert.equal(requests[0].serverId, server.id);
		assert.deepEqual(requests[0].updates, {
			motd: 'edited',
			pvp: 'false',
			maxPlayers: '30'
		});
		assert.equal(
			typeof requests[0].updates.maxPlayers,
			'string',
			'numeric fields stay raw text through the payload'
		);
		assert.equal(control(target, 'motd').value, 'edited');
		assert.equal(
			button(target, 'Reset')?.disabled,
			true,
			'the saved values become the new clean baseline'
		);
	} finally {
		unmount(instance);
		target.remove();
	}
});

test('override and default toggles keep enable/disable save semantics', async () => {
	const requests: Array<{ serverId: string; updates: Record<string, string> }> = [];
	const configClient = {
		getServerConfig: async () => ({ categories: richConfig() }),
		getUpdateBatch: async () => closedBatch(),
		updateServerConfig: async (request: { serverId: string; updates: Record<string, string> }) => {
			requests.push(request);
			return { categories: richConfig() };
		}
	};
	(rpcClient as unknown as { config: typeof configClient }).config = configClient;

	const target = document.createElement('div');
	document.body.appendChild(target);
	const instance = mount(ServerConfiguration, { target, props: { server } });

	try {
		await flush();

		// Enabling a field that showed its default adopts that default as the value.
		const levelName = control(target, 'levelName');
		assert.equal(levelName.disabled, true);
		const overrideLevelName = target.querySelector(
			'button[aria-label="Override Level name"]'
		) as HTMLButtonElement | null;
		assert.ok(overrideLevelName);
		overrideLevelName.click();
		await flush(10);
		assert.equal(levelName.disabled, false, 'Override enables the field');
		assert.equal(levelName.value, 'world', 'Override adopts the shown default');
		type(levelName, 'custom');

		// Disabling a field clears it in the payload rather than saving its value.
		const overrideResourcePack = target.querySelector(
			'button[aria-label="Override Resource pack"]'
		) as HTMLButtonElement | null;
		assert.ok(overrideResourcePack);
		overrideResourcePack.click();
		await flush(10);
		assert.equal(control(target, 'resourcePack').disabled, true);
		assert.equal(overrideResourcePack.getAttribute('aria-pressed'), 'false');

		button(target, 'Apply now')!.click();
		await flush();

		assert.equal(requests.length, 1);
		assert.deepEqual(requests[0].updates, { resourcePack: '', levelName: 'custom' });
	} finally {
		unmount(instance);
		target.remove();
	}
});

test('a failed save keeps the edit and the dirty baseline', async () => {
	const requests: Array<{ serverId: string; updates: Record<string, string> }> = [];
	const configClient = {
		getServerConfig: async () => ({ categories: richConfig() }),
		getUpdateBatch: async () => closedBatch(),
		updateServerConfig: async (request: { serverId: string; updates: Record<string, string> }) => {
			requests.push(request);
			throw new Error('backend unavailable');
		}
	};
	(rpcClient as unknown as { config: typeof configClient }).config = configClient;

	const target = document.createElement('div');
	document.body.appendChild(target);
	const instance = mount(ServerConfiguration, { target, props: { server } });

	const originalConsoleError = console.error;
	// The component deliberately logs the failure it reports through a toast.
	console.error = () => {};

	try {
		await flush();
		type(control(target, 'motd'), 'edited');
		await flush(10);

		button(target, 'Apply now')!.click();
		await flush();

		assert.equal(requests.length, 1);
		assert.deepEqual(requests[0].updates, { motd: 'edited' });
		assert.equal(control(target, 'motd').value, 'edited', 'the failed edit is not discarded');
		const row = control(target, 'motd').closest('[data-field]');
		assert.ok(row?.classList.contains('modified'), 'the row stays marked as modified');
		assert.equal(
			button(target, 'Reset')?.disabled,
			false,
			'the loaded baseline still differs from the edited form'
		);
		assert.equal(
			button(target, 'Apply now')?.disabled,
			false,
			'a failed save leaves the form saveable'
		);
	} finally {
		console.error = originalConsoleError;
		unmount(instance);
		target.remove();
	}
});
