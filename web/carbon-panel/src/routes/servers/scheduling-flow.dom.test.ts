// SPDX-License-Identifier: MPL-2.0
// Full route-level scheduling journey: dirty configuration -> floating bar
// dialog -> one open batch -> Overview review/add/edit/delete -> pending bar
// shows only immediate apply/discard. Real components, real store, fake RPC.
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
	page: { url: new URL('http://localhost/servers/srv-1'), params: { id: 'srv-1' }, data: {} }
}));

const toasts: string[] = [];
mock.module('svelte-sonner', () => ({
	toast: {
		error: (message: unknown) => toasts.push(`error:${String(message)}`),
		success: (message: unknown) => toasts.push(`success:${String(message)}`),
		info: (message: unknown) => toasts.push(`info:${String(message)}`)
	}
}));

const { mount, unmount } = await import('svelte');
const { createClassComponent } = await import('svelte/legacy');
const { create } = await import('@bufbuild/protobuf');
const { rpcClient } = await import('$lib/api/rpc-client');
const { ServerSchema, ServerStatus } = await import('$lib/proto/carbonpanel/v1/common_pb');
const { ConfigApplyWindow, ConfigCategorySchema, ConfigPropertySchema } =
	await import('$lib/proto/carbonpanel/v1/config_pb');
const { default: ServerConfiguration } =
	await import('$lib/components/server-configuration.svelte');
const { default: CarbonFloatingActionBar } =
	await import('$lib/components/carbon/CarbonFloatingActionBar.svelte');
const { default: ScheduledChanges } =
	await import('$lib/components/server-ui/ScheduledChanges.svelte');
const { dirtySections } = await import('$lib/stores/dirty-sections.svelte');
const { resetScheduledBatch } = await import('$lib/stores/scheduled-batch');

const originalConfigClient = rpcClient.config;
afterEach(() => {
	(rpcClient as unknown as { config: typeof originalConfigClient }).config = originalConfigClient;
	resetScheduledBatch();
	toasts.length = 0;
});

const flush = async (ms = 80) => {
	await new Promise((resolve) => setTimeout(resolve, ms));
};

const server = create(ServerSchema, {
	id: 'srv-1',
	name: 'survival',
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

function button(target: ParentNode, label: string): HTMLButtonElement | undefined {
	return Array.from(target.querySelectorAll('button')).find(
		(candidate) => candidate.textContent?.trim() === label
	) as HTMLButtonElement | undefined;
}

function dialog(title: string): HTMLElement | undefined {
	return Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).find(
		(candidate) => candidate.querySelector('h3')?.textContent?.trim() === title
	);
}

function editMotd(target: HTMLElement, value: string) {
	const motd = target.querySelector('input[id$="-motd"]') as HTMLInputElement | null;
	assert.ok(motd, 'the configuration field renders');
	motd.value = value;
	motd.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }));
}

interface FakeItem {
	id: string;
	kind: string;
	action: string;
	summary: string;
}

test('schedule the first edit, add a later edit to the same batch, edit and delete it', async () => {
	let live = 'live';
	let items: FakeItem[] = [];
	let revision = 0;
	let batch = {
		open: false,
		window: ConfigApplyWindow.UNSPECIFIED,
		applyAtUnix: 0n,
		idleMinutes: 0,
		revision: 0n
	};
	const requests: Array<Record<string, unknown>> = [];
	let nextItem = 0;

	const configClient = {
		getServerConfig: async () => ({ categories: config(live) }),
		getUpdateBatch: async () => ({
			...batch,
			revision: batch.open ? BigInt(revision) : 0n,
			items: [...items]
		}),
		updateServerConfig: async (request: Record<string, unknown>) => {
			requests.push(request);
			if (request.updateBatchWindow) {
				batch = {
					open: true,
					window: request.window as number,
					applyAtUnix: (request.applyAtUnix as bigint) ?? 0n,
					idleMinutes: (request.idleMinutes as number) ?? 0,
					revision: BigInt(++revision)
				};
				return { categories: config(live) };
			}
			if (request.stage) {
				const summary = `config: motd (${String((request.updates as Record<string, string>).motd)})`;
				const existing = items.find((item) => item.kind === 'config');
				if (existing) {
					// The store merges a repeated key into the row that owns it.
					items = items.map((item) => (item.id === existing.id ? { ...item, summary } : item));
				} else {
					nextItem += 1;
					items = [
						...items,
						{
							id: `item-${nextItem}`,
							kind: 'config',
							action: 'update',
							summary
						},
						// A batch can also carry a staged content item; the route
						// journey needs a remaining item after deleting the config one.
						{ id: `item-mod-${nextItem}`, kind: 'mod', action: 'install', summary: 'installed.jar' }
					];
				}
				batch = {
					open: true,
					window: request.window as number,
					applyAtUnix: (request.applyAtUnix as bigint) ?? 0n,
					idleMinutes: (request.idleMinutes as number) ?? 0,
					revision: BigInt(++revision)
				};
				return { categories: config(live) };
			}
			live = (request.updates as Record<string, string>).motd ?? live;
			return { categories: config(live) };
		},
		discardUpdateBatch: async (request: { itemId: string }) => {
			items = request.itemId ? items.filter((item) => item.id !== request.itemId) : [];
			if (items.length === 0) {
				batch = { ...batch, open: false, window: ConfigApplyWindow.UNSPECIFIED };
			} else {
				revision += 1;
			}
			return {};
		}
	};
	(rpcClient as unknown as { config: typeof configClient }).config = configClient;

	const configTarget = document.createElement('div');
	const overviewTarget = document.createElement('div');
	const barTarget = document.createElement('div');
	document.body.append(configTarget, overviewTarget, barTarget);
	const configUi = createClassComponent({
		component: ServerConfiguration as never,
		target: configTarget,
		props: { server }
	});
	let unrelatedDirty = true;
	dirtySections.register({
		id: 'server-settings',
		label: 'Server Settings',
		isDirty: () => unrelatedDirty,
		save: async () => {},
		undo: () => {
			unrelatedDirty = false;
		},
		saving: () => false
	});

	const barUi = mount(CarbonFloatingActionBar as never, {
		target: barTarget,
		props: { serverId: server.id }
	});
	const overviewUi = mount(ScheduledChanges as never, {
		target: overviewTarget,
		props: { serverId: server.id }
	});

	const cleanup = () => {
		unmount(barUi);
		unmount(overviewUi);
		configUi.$destroy();
		dirtySections.unregister('server-settings');
		configTarget.remove();
		overviewTarget.remove();
		barTarget.remove();
	};

	try {
		await flush();
		editMotd(configTarget, 'first scheduled');
		await flush(20);
		assert.ok(button(barTarget, 'Schedule changes'), 'bar offers scheduling before a batch exists');
		assert.ok(button(barTarget, 'Undo all'), 'bar offers discard while pending=false');

		button(barTarget, 'Schedule changes')!.click();
		await flush(120);
		const scheduleDialog = dialog('Schedule changes');
		assert.ok(scheduleDialog, 'the bar opens the accessible schedule dialog');
		assert.match(scheduleDialog.textContent ?? '', /When should these changes apply\?/);
		assert.match(scheduleDialog.textContent ?? '', /What happens when this runs\?/);
		button(scheduleDialog, 'Schedule changes')!.click();
		await flush(140);

		const firstStage = requests.find((request) => request.stage === true);
		assert.ok(firstStage, 'the first edit is staged, not applied');
		assert.equal(firstStage.window, ConfigApplyWindow.NEXT_RESTART);
		assert.equal(live, 'live', 'the live config stays untouched');

		// The store now has one open batch. The bar must not offer a second one.
		assert.equal(button(barTarget, 'Schedule changes'), undefined);
		assert.ok(button(barTarget, 'Apply now'), 'pending bar offers immediate apply');
		assert.ok(button(barTarget, 'Discard'), 'pending bar offers discard');
		assert.ok(
			(overviewTarget.textContent ?? '').includes('Scheduled changes'),
			'Overview renders the open batch without a reload'
		);
		assert.match(overviewTarget.textContent ?? '', /config: motd \(first scheduled\)/);

		// A later configuration edit joins the same batch from Overview.
		editMotd(configTarget, 'second scheduled');
		await flush(20);
		const add = button(overviewTarget, 'Add unsaved changes');
		assert.ok(add, 'Overview can add eligible unsaved configuration edits');
		add.click();
		await flush(140);
		const stageRequests = requests.filter((request) => request.stage === true);
		assert.equal(stageRequests.length, 2, 'the later edit joins the same batch');
		assert.equal(stageRequests[1].window, ConfigApplyWindow.NEXT_RESTART);
		assert.equal(items.length, 2, 'the batch now carries both edits');
		assert.equal(
			unrelatedDirty,
			true,
			'staging configuration edits leaves an unrelated dirty section untouched'
		);

		// Edit the window of the reviewed batch.
		assert.ok(button(overviewTarget, 'Edit schedule'));
		button(overviewTarget, 'Edit schedule')!.click();
		await flush(120);
		const editDialog = dialog('Edit schedule');
		assert.ok(editDialog, 'the edit dialog opens from Overview');
		(editDialog.querySelector('input[type="radio"][value="idle"]') as HTMLInputElement).click();
		await flush(20);
		const idle = editDialog.querySelector('input[type="number"]') as HTMLInputElement;
		idle.value = '7';
		idle.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }));
		await flush(20);
		button(editDialog, 'Save schedule')!.click();
		await flush(140);
		const editRequest = requests.find((request) => request.updateBatchWindow === true);
		assert.ok(editRequest, 'the schedule edit uses the batch-window operation');
		assert.equal(editRequest.window, ConfigApplyWindow.IDLE);
		assert.equal(editRequest.idleMinutes, 7);
		assert.equal(Number(editRequest.expectedBatchRevision), 2);
		assert.match(overviewTarget.textContent ?? '', /After 7 idle minutes/);

		// Delete one item with confirmation, then the remaining batch.
		const deleteItem = Array.from(
			overviewTarget.querySelectorAll<HTMLButtonElement>('button')
		).find((candidate) =>
			candidate.getAttribute('aria-label')?.startsWith('Delete scheduled change')
		);
		assert.ok(deleteItem, 'each reviewed item has a confirmed delete');
		deleteItem.click();
		await flush(120);
		const itemConfirm = dialog('Delete scheduled change?');
		assert.ok(itemConfirm, 'deleting an item asks for confirmation');
		button(itemConfirm, 'Delete change')!.click();
		await flush(140);
		assert.equal(items.length, 1, 'the confirmed delete removes only that item');

		button(overviewTarget, 'Delete batch')!.click();
		await flush(120);
		const batchConfirm = dialog('Delete the scheduled batch?');
		assert.ok(batchConfirm, 'deleting the batch asks for confirmation');
		button(batchConfirm, 'Delete batch')!.click();
		await flush(140);
		assert.equal(items.length, 0);
		assert.equal(
			(overviewTarget.textContent ?? '').includes('Scheduled changes'),
			false,
			'the Overview section disappears when the batch closes'
		);
	} finally {
		cleanup();
	}
});

test('both themes and a narrow viewport keep the scheduling surfaces usable', async () => {
	const previousTheme = document.documentElement.dataset.theme;
	const previousWidth = document.documentElement.style.getPropertyValue('--test-width');
	(rpcClient as unknown as { config: Record<string, unknown> }).config = {
		getServerConfig: async () => ({ categories: config('live') }),
		getUpdateBatch: async () => ({
			open: true,
			window: ConfigApplyWindow.NEXT_RESTART,
			applyAtUnix: 0n,
			idleMinutes: 0,
			revision: 1n,
			items: [{ id: 'i1', kind: 'config', action: 'update', summary: 'config: motd' }]
		}),
		updateServerConfig: async () => ({ categories: config('live') }),
		discardUpdateBatch: async () => ({})
	};

	const target = document.createElement('div');
	document.body.appendChild(target);
	const ui = mount(ScheduledChanges as never, {
		target,
		props: { serverId: server.id }
	});

	try {
		for (const theme of ['light', 'dark'] as const) {
			document.documentElement.dataset.theme = theme;
			document.documentElement.style.setProperty('--test-width', '320px');
			await flush();
			const section = target.querySelector('[data-testid="scheduled-changes"]');
			assert.ok(section, `Overview scheduling renders in ${theme}`);
			assert.ok(button(target, 'Edit schedule'), 'edit remains reachable');
			assert.ok(button(target, 'Delete batch'), 'batch delete remains reachable');
		}
	} finally {
		unmount(ui);
		target.remove();
		if (previousTheme === undefined) delete document.documentElement.dataset.theme;
		else document.documentElement.dataset.theme = previousTheme;
		document.documentElement.style.setProperty('--test-width', previousWidth);
	}
});
