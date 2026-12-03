// SPDX-License-Identifier: MPL-2.0
// Real-DOM coverage for the configuration screen after the staged-batch
// controls moved into the floating bar dialog and Overview. The screen still
// owns the form, immediate apply, and the single schedule dialog it opens.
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

const flush = async (ms = 80) => {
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

function closedBatch() {
	return {
		open: false,
		window: ConfigApplyWindow.UNSPECIFIED,
		applyAtUnix: 0n,
		idleMinutes: 0,
		revision: 0n,
		items: []
	};
}

function editMotd(target: HTMLElement, value: string) {
	const motd = target.querySelector('input[id$="-motd"]') as HTMLInputElement | null;
	assert.ok(motd, 'the configuration field renders');
	motd.value = value;
	motd.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }));
}

function button(target: ParentNode, label: string): HTMLButtonElement | undefined {
	return Array.from(target.querySelectorAll('button')).find(
		(candidate) => candidate.textContent?.trim() === label
	) as HTMLButtonElement | undefined;
}

test('Schedule changes opens the one-decision dialog and stages the chosen window', async () => {
	const requests: Array<Record<string, unknown>> = [];
	const configClient = {
		getServerConfig: async () => ({ categories: config('old') }),
		getUpdateBatch: async () => closedBatch(),
		updateServerConfig: async (request: Record<string, unknown>) => {
			requests.push(request);
			return { categories: config('new') };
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
		editMotd(target, 'scheduled');
		await flush(10);

		const schedule = button(target, 'Schedule changes');
		assert.ok(schedule, 'the section offers Schedule changes');
		schedule.click();
		await flush(120);

		const dialog = document.querySelector('[role="dialog"]');
		assert.ok(dialog, 'the schedule dialog is portaled and labelled');
		assert.match(dialog.textContent ?? '', /When should these changes apply\?/);
		assert.match(dialog.textContent ?? '', /Next restart/);
		assert.match(dialog.textContent ?? '', /When empty/);
		assert.match(dialog.textContent ?? '', /Pick a time/);

		const time = dialog.querySelector('input[type="radio"][value="at_time"]') as HTMLInputElement;
		assert.ok(time, 'the timestamp window is a real option');
		time.click();
		await flush(20);

		const applyAt = dialog.querySelector('input[type="datetime-local"]') as HTMLInputElement;
		assert.ok(applyAt, 'the timestamp picker follows the chosen window');
		const local = new Date();
		local.setSeconds(0, 0);
		local.setMinutes(local.getMinutes() + 30);
		const pad = (n: number) => String(n).padStart(2, '0');
		applyAt.value = `${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())}T${pad(local.getHours())}:${pad(local.getMinutes())}`;
		applyAt.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }));
		await flush(20);
		const expectedUnix = Math.floor(local.getTime() / 1000);

		const submit = button(dialog, 'Schedule changes');
		assert.ok(submit, 'the dialog has one commit action');
		submit.click();
		await flush(120);

		assert.equal(requests.length, 1, 'one schedule request is sent');
		assert.equal(requests[0].serverId, server.id);
		assert.equal(requests[0].stage, true);
		assert.equal(requests[0].window, ConfigApplyWindow.AT_TIME);
		assert.equal(Number(requests[0].applyAtUnix), expectedUnix);
		assert.equal(requests[0].idleMinutes, 0);
		assert.equal(
			document.querySelector('[role="dialog"]'),
			null,
			'the dialog closes after the schedule succeeds'
		);
	} finally {
		ui.$destroy();
		target.remove();
	}
});

test('Apply now is an immediate save and never stages a window', async () => {
	const requests: Array<Record<string, unknown>> = [];
	const configClient = {
		getServerConfig: async () => ({ categories: config('old') }),
		getUpdateBatch: async () => closedBatch(),
		updateServerConfig: async (request: Record<string, unknown>) => {
			requests.push(request);
			return { categories: config('new') };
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
		editMotd(target, 'now');
		await flush(10);
		const applyNow = button(target, 'Apply now');
		assert.ok(applyNow, 'the section exposes immediate apply');
		applyNow.click();
		await flush();

		assert.equal(requests.length, 1);
		assert.equal(requests[0].stage, false);
		assert.equal(requests[0].window, ConfigApplyWindow.UNSPECIFIED);
		assert.equal(requests[0].applyAtUnix, 0n);
		assert.equal(requests[0].idleMinutes, 0);
		assert.equal(target.textContent?.includes('scheduled batch'), false);
	} finally {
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
		editMotd(target, 'a-edited');
		await flush(10);

		const applyNow = button(target, 'Apply now');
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

		const reset = button(target, 'Reset');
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
