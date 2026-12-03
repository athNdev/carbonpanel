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
const { loadScheduledBatch, resetScheduledBatch } = await import('$lib/stores/scheduled-batch');

const originalConfigClient = rpcClient.config;
afterEach(() => {
	(rpcClient as unknown as { config: typeof originalConfigClient }).config = originalConfigClient;
	resetScheduledBatch();
	toasts.length = 0;
});

const flush = async (ms = 80) => {
	await new Promise((resolve) => setTimeout(resolve, ms));
};

/** Mirror the RPC interceptor: a silent call opts out of its toast/tag. */
function hasSilentHeader(options: unknown): boolean {
	const headers = (options as { headers?: { get?: (key: string) => string | null } } | undefined)
		?.headers;
	return headers?.get?.('X-Silent-Request') === 'true';
}

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (error: unknown) => void;
	const promise = new Promise<T>((yes, no) => {
		resolve = yes;
		reject = no;
	});
	return { promise, resolve, reject };
}

function closedBatch(): FakeBatch {
	return {
		open: false,
		batchId: '',
		window: ConfigApplyWindow.UNSPECIFIED,
		applyAtUnix: 0n,
		idleMinutes: 0,
		revision: 0n,
		items: []
	};
}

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

/**
 * Focus restoration must land on the visible skip-style anchor, not the old
 * 1x1 sr-only node. Happy DOM has no layout, so bounds are proven through the
 * focused style (not clipped, min-size, real outline) plus client rects.
 */
function assertVisibleFocus(anchor: 'bar' | 'overview') {
	const active = document.activeElement as HTMLElement | null;
	assert.ok(active, 'focus lands on a control');
	assert.equal(active.dataset.scheduleFocusAnchor, anchor);
	assert.equal(active.tabIndex, -1);
	assert.match(
		active.textContent ?? '',
		anchor === 'bar' ? /Unsaved changes/ : /Scheduled changes/
	);
	const style = getComputedStyle(active);
	assert.notEqual(style.display, 'none', 'the focus target is rendered');
	assert.notEqual(style.visibility, 'hidden', 'the focus target is not hidden');
	assert.equal(style.position, 'fixed', 'the focused target stays out of flow and cannot reflow');
	assert.equal(style.pointerEvents, 'none', 'the focus anchor cannot swallow a following click');
	assert.ok(
		parseFloat(style.top) >= 48,
		`the focus target clears the fixed 48px header (top ${style.top})`
	);
	assert.notEqual(style.clipPath, 'inset(50%)', 'the focused target is not visually clipped');
	assert.equal(style.outlineStyle, 'solid', 'the target draws a real focus ring');
	assert.equal(style.outlineWidth, '2px', 'the focus ring is 2px');
	assert.ok(parseFloat(style.minHeight) > 1, 'the focused target has a non-zero height');
	assert.ok(parseFloat(style.minWidth) > 0, 'the focused target has a non-zero width');
	assert.ok(active.getClientRects().length > 0, 'the focus target has an on-screen box');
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

interface FakeBatch {
	open: boolean;
	batchId: string;
	window: number;
	applyAtUnix: bigint;
	idleMinutes: number;
	revision: bigint;
	items: FakeItem[];
}

test('schedule the first edit, add a later edit to the same batch, edit and delete it', async () => {
	let live = 'live';
	let items: FakeItem[] = [];
	let revision = 0;
	let batchId = '';
	let nextBatch = 0;
	let batch = {
		open: false,
		batchId: '',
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
				// Production only bumps the revision when the window changes.
				const expectedBatchId = String(request.expectedBatchId ?? '');
				const expectedRevision = Number(request.expectedBatchRevision ?? 0);
				if (!batch.open || expectedBatchId !== batchId || expectedRevision !== revision) {
					throw new Error('The scheduled batch changed since it was reviewed.');
				}
				batch = {
					open: true,
					batchId,
					window: request.window as number,
					applyAtUnix: (request.applyAtUnix as bigint) ?? 0n,
					idleMinutes: (request.idleMinutes as number) ?? 0,
					revision: BigInt(++revision)
				};
				return { categories: config(live) };
			}
			if (request.stage) {
				// Mirror the backend: an add must name the batch and revision it
				// reviewed. An empty id expects no open batch, and a next-restart
				// stage does not bump the revision.
				const expectedBatchId = String(request.expectedBatchId ?? '');
				const expectedRevision = Number(request.expectedBatchRevision ?? 0);
				if (batch.open) {
					if (expectedBatchId !== batchId || expectedRevision !== revision) {
						throw new Error('The scheduled batch changed since it was reviewed.');
					}
				} else if (expectedBatchId !== '' || expectedRevision !== 0) {
					throw new Error('The scheduled batch changed since it was reviewed.');
				}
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
				if (!batch.open) {
					nextBatch += 1;
					batchId = `batch-${nextBatch}`;
					revision = 0;
				}
				batch = {
					open: true,
					batchId,
					window: request.window as number,
					applyAtUnix: (request.applyAtUnix as bigint) ?? 0n,
					idleMinutes: (request.idleMinutes as number) ?? 0,
					revision: BigInt(revision)
				};
				return { categories: config(live) };
			}
			live = (request.updates as Record<string, string>).motd ?? live;
			return { categories: config(live) };
		},
		discardUpdateBatch: async (request: {
			itemId: string;
			expectedBatchId: string;
			expectedBatchRevision: bigint;
		}) => {
			if (
				!batch.open ||
				request.expectedBatchId !== batchId ||
				Number(request.expectedBatchRevision) !== revision
			) {
				throw new Error('The scheduled batch changed since it was reviewed.');
			}
			items = request.itemId ? items.filter((item) => item.id !== request.itemId) : [];
			if (items.length === 0) {
				batch = {
					...batch,
					open: false,
					batchId: '',
					window: ConfigApplyWindow.UNSPECIFIED
				};
				batchId = '';
				revision = 0;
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
		assert.equal(Number(firstStage.expectedBatchRevision), 0);
		assert.equal(firstStage.expectedBatchId, '', 'the first stage reviewed no open batch');
		assert.equal(live, 'live', 'the live config stays untouched');
		assertVisibleFocus('bar');

		// The store now has one open batch. The bar must not offer a second one.
		assert.equal(button(barTarget, 'Schedule changes'), undefined);
		assert.ok(button(barTarget, 'Apply now'), 'pending bar offers immediate apply');
		assert.ok(button(barTarget, 'Discard'), 'pending bar offers discard');
		assert.ok(
			overviewTarget.querySelector('[data-testid="scheduled-changes"]'),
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
		assert.equal(
			Number(stageRequests[1].expectedBatchRevision),
			0,
			'a next-restart stage does not bump the revision'
		);
		assert.equal(
			stageRequests[1].expectedBatchId,
			batchId,
			'the add carries the batch identity it reviewed'
		);
		assert.equal(items.length, 2, 'the batch now carries both edits');
		assert.equal(
			unrelatedDirty,
			true,
			'staging configuration edits leaves an unrelated dirty section untouched'
		);
		assertVisibleFocus('overview');

		// Edit the window of the reviewed batch. Cancel first: focus must return
		// to the persistent Overview anchor, not fall to the document body.
		assert.ok(button(overviewTarget, 'Edit schedule'));
		button(overviewTarget, 'Edit schedule')!.click();
		await flush(120);
		let editDialog = dialog('Edit schedule');
		assert.ok(editDialog, 'the edit dialog opens from Overview');
		button(editDialog, 'Cancel')!.click();
		await flush(120);
		assertVisibleFocus('overview');

		button(overviewTarget, 'Edit schedule')!.click();
		await flush(120);
		editDialog = dialog('Edit schedule');
		assert.ok(editDialog, 'the edit dialog reopens after cancel');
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
		assert.equal(Number(editRequest.expectedBatchRevision), 0);
		assert.equal(editRequest.expectedBatchId, batchId);
		assert.match(overviewTarget.textContent ?? '', /After 7 idle minutes/);
		assertVisibleFocus('overview');

		// Delete one item with confirmation, then the remaining batch.
		const deleteItem = Array.from(
			overviewTarget.querySelectorAll<HTMLButtonElement>('button')
		).find((candidate) =>
			candidate.getAttribute('aria-label')?.startsWith('Delete scheduled change')
		);
		assert.ok(deleteItem, 'each reviewed item has a confirmed delete');
		deleteItem.click();
		await flush(120);
		let itemConfirm = dialog('Delete scheduled change?');
		assert.ok(itemConfirm, 'deleting an item asks for confirmation');
		button(itemConfirm, 'Cancel')!.click();
		await flush(120);
		assertVisibleFocus('overview');

		deleteItem.click();
		await flush(120);
		itemConfirm = dialog('Delete scheduled change?');
		assert.ok(itemConfirm, 'the delete confirmation reopens after cancel');
		button(itemConfirm, 'Delete change')!.click();
		await flush(140);
		assert.equal(items.length, 1, 'the confirmed delete removes only that item');
		assertVisibleFocus('overview');

		button(overviewTarget, 'Delete batch')!.click();
		await flush(120);
		const batchConfirm = dialog('Delete the scheduled batch?');
		assert.ok(batchConfirm, 'deleting the batch asks for confirmation');
		button(batchConfirm, 'Delete batch')!.click();
		await flush(140);
		assert.equal(items.length, 0);
		assert.equal(
			overviewTarget.querySelector('[data-testid="scheduled-changes"]'),
			null,
			'the Overview section disappears when the batch closes'
		);
		assertVisibleFocus('overview');
	} finally {
		cleanup();
	}
});

test('scheduling waits for the batch read and a failed read offers a visible retry', async () => {
	let read = deferred<void>();
	let failRead = true;
	(rpcClient as unknown as { config: Record<string, unknown> }).config = {
		getServerConfig: async () => ({ categories: config('live') }),
		getUpdateBatch: async () => {
			await read.promise;
			if (failRead) throw new Error('batch read unavailable');
			return closedBatch();
		},
		updateServerConfig: async () => ({ categories: config('live') }),
		discardUpdateBatch: async () => ({})
	};

	const configTarget = document.createElement('div');
	const overviewTarget = document.createElement('div');
	const barTarget = document.createElement('div');
	document.body.append(configTarget, overviewTarget, barTarget);
	const configUi = createClassComponent({
		component: ServerConfiguration as never,
		target: configTarget,
		props: { server }
	});
	const barUi = mount(CarbonFloatingActionBar as never, {
		target: barTarget,
		props: { serverId: server.id }
	});
	const overviewUi = mount(ScheduledChanges as never, {
		target: overviewTarget,
		props: { serverId: server.id }
	});

	try {
		await flush();
		editMotd(configTarget, 'wait for the batch');
		await flush(20);
		assert.equal(
			button(barTarget, 'Schedule changes'),
			undefined,
			'scheduling is not offered while the batch read is still in flight'
		);

		read.resolve();
		await flush();
		const barAlert = barTarget.querySelector('[role="alert"]');
		assert.ok(barAlert, 'the floating bar renders the read error');
		assert.match(barAlert.textContent ?? '', /Could not read scheduled changes/);
		assert.ok(button(barTarget, 'Retry'), 'the bar offers a retry');
		assert.equal(
			button(barTarget, 'Schedule changes'),
			undefined,
			'an unknown batch state never offers scheduling'
		);

		const overviewAlert = overviewTarget.querySelector('[role="alert"]');
		assert.ok(overviewAlert, 'Overview also renders the read error');
		assert.ok(button(overviewTarget, 'Retry'), 'Overview offers a retry');

		// Retry clears the visible error before its replacement read settles.
		// During that gap the old loaded=true state must not re-offer scheduling.
		failRead = false;
		read = deferred<void>();
		button(barTarget, 'Retry')!.click();
		await flush(20);
		assert.equal(barTarget.querySelector('[role="alert"]'), null, 'the error clears after retry');
		const duringRetry = button(barTarget, 'Schedule changes');
		assert.ok(
			!duringRetry || duringRetry.disabled,
			'scheduling is absent or disabled while the replacement read is in flight'
		);

		read.resolve();
		await flush();
		const settled = button(barTarget, 'Schedule changes');
		assert.ok(settled, 'scheduling appears once the closed batch read settles');
		assert.equal(settled.disabled, false, 'scheduling is enabled after the successful retry');
	} finally {
		unmount(barUi);
		unmount(overviewUi);
		configUi.$destroy();
		configTarget.remove();
		overviewTarget.remove();
		barTarget.remove();
	}
});

test('Overview locks every batch action while a replacement read is in flight', async () => {
	const retryGate = deferred<void>();
	let mode: 'ok' | 'fail' | 'hold' = 'ok';
	const openBatch = {
		open: true,
		batchId: 'batch-1',
		window: ConfigApplyWindow.NEXT_RESTART,
		applyAtUnix: 0n,
		idleMinutes: 0,
		revision: 1n,
		items: [{ id: 'item-1', kind: 'config', action: 'update', summary: 'config: motd (live)' }]
	};
	(rpcClient as unknown as { config: Record<string, unknown> }).config = {
		getServerConfig: async () => ({ categories: config('live') }),
		getUpdateBatch: async () => {
			if (mode === 'fail') throw new Error('batch refresh unavailable');
			if (mode === 'hold') await retryGate.promise;
			return { ...openBatch, items: [...openBatch.items] };
		},
		updateServerConfig: async () => ({ categories: config('live') }),
		discardUpdateBatch: async () => ({})
	};

	const configTarget = document.createElement('div');
	const overviewTarget = document.createElement('div');
	document.body.append(configTarget, overviewTarget);
	const configUi = createClassComponent({
		component: ServerConfiguration as never,
		target: configTarget,
		props: { server }
	});
	const overviewUi = mount(ScheduledChanges as never, {
		target: overviewTarget,
		props: { serverId: server.id }
	});

	try {
		await flush();
		editMotd(configTarget, 'pending add');
		await flush(20);
		const add = button(overviewTarget, 'Add unsaved changes');
		assert.ok(add, 'the add action starts enabled');
		const itemDelete = Array.from(
			overviewTarget.querySelectorAll<HTMLButtonElement>('button')
		).find((candidate) =>
			candidate.getAttribute('aria-label')?.startsWith('Delete scheduled change')
		);
		assert.ok(itemDelete, 'the item delete starts enabled');

		// Produce a read error over the still-open batch, then hold the retry.
		mode = 'fail';
		await loadScheduledBatch(server.id);
		await flush();
		assert.ok(button(overviewTarget, 'Retry'), 'the error offers a retry');

		mode = 'hold';
		button(overviewTarget, 'Retry')!.click();
		await flush(20);
		assert.equal(button(overviewTarget, 'Edit schedule')?.disabled, true, 'edit is locked');
		assert.equal(button(overviewTarget, 'Delete batch')?.disabled, true, 'batch delete is locked');
		assert.equal(add.disabled, true, 'add is locked');
		assert.equal(itemDelete.disabled, true, 'item delete is locked');

		retryGate.resolve();
		await flush();
		assert.equal(button(overviewTarget, 'Edit schedule')?.disabled, false, 'edit unlocks');
		assert.equal(button(overviewTarget, 'Delete batch')?.disabled, false, 'batch delete unlocks');
		assert.equal(add.disabled, false, 'add unlocks');
		assert.equal(itemDelete.disabled, false, 'item delete unlocks');
	} finally {
		unmount(overviewUi);
		configUi.$destroy();
		configTarget.remove();
		overviewTarget.remove();
	}
});

test('a concurrent window retarget refuses a stale add and refreshes the store', async () => {
	const requests: Array<Record<string, unknown>> = [];
	let batch = {
		open: true,
		batchId: 'batch-1',
		window: ConfigApplyWindow.NEXT_RESTART,
		applyAtUnix: 0n,
		idleMinutes: 0,
		revision: 1n,
		items: [{ id: 'item-1', kind: 'config', action: 'update', summary: 'config: motd (live)' }]
	};
	const configClient = {
		getServerConfig: async () => ({ categories: config('live') }),
		getUpdateBatch: async () => ({ ...batch, items: [...batch.items] }),
		updateServerConfig: async (request: Record<string, unknown>) => {
			requests.push(request);
			if (request.stage) {
				const expected = Number(request.expectedBatchRevision ?? 0);
				if (
					String(request.expectedBatchId ?? '') !== batch.batchId ||
					expected !== Number(batch.revision)
				) {
					// Mirror the interceptor: it reports the failure once and tags
					// the rejected error so a caller with its own UI stays quiet.
					const refusal = Object.assign(
						new Error('The scheduled batch changed since it was reviewed.'),
						{ __rpcToasted: true }
					);
					toasts.push(`error:${refusal.message}`);
					throw refusal;
				}
				batch = {
					...batch,
					revision: batch.revision + 1n,
					items: [
						...batch.items,
						{
							id: 'item-2',
							kind: 'config',
							action: 'update',
							summary: `config: motd (${String((request.updates as Record<string, string>).motd)})`
						}
					]
				};
			}
			return { categories: config('live') };
		},
		discardUpdateBatch: async () => ({})
	};
	(rpcClient as unknown as { config: typeof configClient }).config = configClient;

	const configTarget = document.createElement('div');
	const overviewTarget = document.createElement('div');
	document.body.append(configTarget, overviewTarget);
	const configUi = createClassComponent({
		component: ServerConfiguration as never,
		target: configTarget,
		props: { server }
	});
	const overviewUi = mount(ScheduledChanges as never, {
		target: overviewTarget,
		props: { serverId: server.id }
	});

	try {
		await flush();
		editMotd(configTarget, 'stale add');
		await flush(20);
		assert.ok(button(overviewTarget, 'Add unsaved changes'), 'the add action starts enabled');

		// Another editor moves the same batch to an idle window and bumps the
		// revision after this view read it. The local store is now stale.
		batch = {
			...batch,
			window: ConfigApplyWindow.IDLE,
			idleMinutes: 5,
			revision: 2n
		};

		button(overviewTarget, 'Add unsaved changes')!.click();
		await flush(140);

		const stageAttempts = requests.filter((request) => request.stage === true);
		assert.equal(stageAttempts.length, 1, 'the stale add is attempted once');
		assert.equal(Number(stageAttempts[0].expectedBatchRevision), 1);
		assert.equal(batch.items.length, 1, 'the refused add does not join or retarget the batch');
		assert.equal(batch.window, ConfigApplyWindow.IDLE, 'the concurrent window is preserved');
		assert.equal(batch.idleMinutes, 5);
		const failureToasts = toasts.filter((entry) => entry.startsWith('error:'));
		assert.equal(failureToasts.length, 1, 'exactly one visible failure message');
		assert.equal(
			new Set(failureToasts).size,
			1,
			'the interceptor toast is not duplicated by the local add handler'
		);
		assert.match(failureToasts[0], /changed since it was reviewed/, 'the refusal explains itself');
		const inline = overviewTarget.querySelector('[data-testid="scheduled-refusal"]');
		assert.ok(inline, 'Overview shows the stale add refusal inline');
		assert.match(inline.textContent ?? '', /changed since it was reviewed/);
		assert.equal(
			overviewTarget.querySelectorAll('[role="alert"]').length,
			1,
			'Overview shows exactly one inline refusal'
		);
		assert.match(
			overviewTarget.textContent ?? '',
			/After 5 idle minutes/,
			'the store refreshes to the authoritative window after the refusal'
		);
	} finally {
		unmount(overviewUi);
		configUi.$destroy();
		configTarget.remove();
		overviewTarget.remove();
	}
});

// Happy DOM has no layout engine: setting a CSS custom property cannot emulate
// a narrow viewport or prove overflow. The real 320px/overflow check belongs to
// the browser review harness; here we exercise both themes and keep every
// action reachable through the component's public DOM. The source contract
// (`scheduling-ui.contract.test.ts`) pins the wrap/min-width/no-overflow rules.
test('both themes keep every scheduling action reachable', async () => {
	const previousTheme = document.documentElement.dataset.theme;
	(rpcClient as unknown as { config: Record<string, unknown> }).config = {
		getServerConfig: async () => ({ categories: config('live') }),
		getUpdateBatch: async () => ({
			open: true,
			batchId: 'batch-1',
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
	}
});

test('a replacement batch at revision zero refuses a stale add', async () => {
	let current = {
		open: true,
		batchId: 'batch-A',
		window: ConfigApplyWindow.NEXT_RESTART,
		applyAtUnix: 0n,
		idleMinutes: 0,
		revision: 0n,
		items: [{ id: 'item-A', kind: 'config', action: 'update', summary: 'config: motd (A)' }]
	};
	const stageRequests: Array<Record<string, unknown>> = [];
	const configClient = {
		getServerConfig: async () => ({ categories: config('live') }),
		getUpdateBatch: async () => ({ ...current, items: [...current.items] }),
		updateServerConfig: async (request: Record<string, unknown>, options?: unknown) => {
			stageRequests.push(request);
			if (request.stage) {
				const expectedId = String(request.expectedBatchId ?? '');
				const expectedRevision = Number(request.expectedBatchRevision ?? 0);
				if (
					!current.open ||
					expectedId !== current.batchId ||
					expectedRevision !== Number(current.revision)
				) {
					const refusal = Object.assign(
						new Error('The scheduled batch changed since it was reviewed.'),
						{ __rpcToasted: true }
					);
					if (!hasSilentHeader(options)) toasts.push(`error:${refusal.message}`);
					throw refusal;
				}
			}
			return { categories: config('live') };
		},
		discardUpdateBatch: async () => ({})
	};
	(rpcClient as unknown as { config: typeof configClient }).config = configClient;

	const configTarget = document.createElement('div');
	const overviewTarget = document.createElement('div');
	document.body.append(configTarget, overviewTarget);
	const configUi = createClassComponent({
		component: ServerConfiguration as never,
		target: configTarget,
		props: { server }
	});
	const overviewUi = mount(ScheduledChanges as never, {
		target: overviewTarget,
		props: { serverId: server.id }
	});

	try {
		await flush();
		editMotd(configTarget, 'stale add');
		await flush(20);

		// Read A at revision zero, then another surface replaces it with B,
		// also at revision zero. The stale add must not join B.
		current = {
			open: true,
			batchId: 'batch-B',
			window: ConfigApplyWindow.NEXT_RESTART,
			applyAtUnix: 0n,
			idleMinutes: 0,
			revision: 0n,
			items: [{ id: 'item-B', kind: 'config', action: 'update', summary: 'config: motd (B)' }]
		};
		button(overviewTarget, 'Add unsaved changes')!.click();
		await flush(140);

		assert.equal(stageRequests.length, 1, 'the stale add is attempted once');
		assert.equal(stageRequests[0].expectedBatchId, 'batch-A');
		assert.equal(Number(stageRequests[0].expectedBatchRevision), 0);
		assert.equal(current.batchId, 'batch-B');
		assert.equal(current.items.length, 1, 'the refused add did not join the replacement');
		assert.equal(current.items[0].id, 'item-B');
		const failures = toasts.filter((entry) => entry.startsWith('error:'));
		assert.equal(failures.length, 1, 'the refusal is reported once');
		assert.match(failures[0], /changed since it was reviewed/);
		const inline = overviewTarget.querySelector('[data-testid="scheduled-refusal"]');
		assert.ok(inline, 'Overview shows the replacement-batch refusal inline');
		assert.match(inline.textContent ?? '', /changed since it was reviewed/);
	} finally {
		unmount(overviewUi);
		configUi.$destroy();
		configTarget.remove();
		overviewTarget.remove();
	}
});

test('a stale delete refusal refreshes the replacement batch and reports once', async () => {
	let refused = false;
	const current = {
		open: true,
		batchId: 'batch-A',
		window: ConfigApplyWindow.NEXT_RESTART,
		applyAtUnix: 0n,
		idleMinutes: 0,
		revision: 0n,
		items: [{ id: 'item-A', kind: 'config', action: 'update', summary: 'config: motd (A)' }]
	};
	const replacement = {
		open: true,
		batchId: 'batch-B',
		window: ConfigApplyWindow.IDLE,
		applyAtUnix: 0n,
		idleMinutes: 9,
		revision: 2n,
		items: [
			{ id: 'item-B', kind: 'config', action: 'update', summary: 'config: motd (replacement)' }
		]
	};
	const configClient = {
		getServerConfig: async () => ({ categories: config('live') }),
		getUpdateBatch: async () => ({
			...(refused ? replacement : current),
			items: [...(refused ? replacement : current).items]
		}),
		updateServerConfig: async () => ({ categories: config('live') }),
		discardUpdateBatch: async () => {
			refused = true;
			const refusal = Object.assign(
				new Error('[failed_precondition] The scheduled batch changed since it was reviewed.'),
				{ __rpcToasted: true }
			);
			toasts.push(`error:${refusal.message}`);
			throw refusal;
		}
	};
	(rpcClient as unknown as { config: typeof configClient }).config = configClient;

	const overviewTarget = document.createElement('div');
	document.body.append(overviewTarget);
	const overviewUi = mount(ScheduledChanges as never, {
		target: overviewTarget,
		props: { serverId: server.id }
	});

	try {
		await flush();
		assert.match(overviewTarget.textContent ?? '', /config: motd \(A\)/);
		button(overviewTarget, 'Delete batch')!.click();
		await flush(120);
		button(dialog('Delete the scheduled batch?')!, 'Delete batch')!.click();
		await flush(160);

		const failures = toasts.filter((entry) => entry.startsWith('error:'));
		assert.equal(failures.length, 1, 'the interceptor toast is not repeated by the delete handler');
		const alerts = overviewTarget.querySelectorAll('[role="alert"]');
		assert.equal(alerts.length, 1, 'Overview shows exactly one inline refusal');
		assert.match(alerts[0].textContent ?? '', /changed since it was reviewed/);
		assert.doesNotMatch(
			alerts[0].textContent ?? '',
			/\[failed_precondition\]/,
			'the inline copy strips the transport prefix'
		);
		assert.match(
			overviewTarget.textContent ?? '',
			/config: motd \(replacement\)/,
			'the replacement batch becomes visible after the stale refusal'
		);
		assert.match(overviewTarget.textContent ?? '', /After 9 idle minutes/);
		assert.doesNotMatch(overviewTarget.textContent ?? '', /config: motd \(A\)/);
	} finally {
		unmount(overviewUi);
		overviewTarget.remove();
	}
});

test('edit-schedule refusal shows one inline error and one toast', async () => {
	const configClient = {
		getServerConfig: async () => ({ categories: config('live') }),
		getUpdateBatch: async () => ({
			open: true,
			batchId: 'batch-A',
			window: ConfigApplyWindow.NEXT_RESTART,
			applyAtUnix: 0n,
			idleMinutes: 0,
			revision: 0n,
			items: [{ id: 'item-A', kind: 'config', action: 'update', summary: 'config: motd (A)' }]
		}),
		updateServerConfig: async (_request: Record<string, unknown>, options?: unknown) => {
			const refusal = new Error(
				'[failed_precondition] The scheduled batch changed since it was reviewed.'
			);
			if (!hasSilentHeader(options)) toasts.push(`error:${refusal.message}`);
			throw refusal;
		},
		discardUpdateBatch: async () => ({})
	};
	(rpcClient as unknown as { config: typeof configClient }).config = configClient;

	const overviewTarget = document.createElement('div');
	document.body.append(overviewTarget);
	const overviewUi = mount(ScheduledChanges as never, {
		target: overviewTarget,
		props: { serverId: server.id }
	});

	try {
		await flush();
		button(overviewTarget, 'Edit schedule')!.click();
		await flush(120);
		const editDialog = dialog('Edit schedule');
		assert.ok(editDialog, 'the edit dialog is open');
		button(editDialog, 'Save schedule')!.click();
		await flush(140);

		const alert = editDialog.querySelector('[role="alert"]');
		assert.ok(alert, 'the dialog owns the inline refusal');
		assert.match(alert.textContent ?? '', /changed since it was reviewed/);
		assert.doesNotMatch(
			alert.textContent ?? '',
			/\[failed_precondition\]/,
			'the inline copy strips the transport prefix'
		);
		const failures = toasts.filter((entry) => entry.startsWith('error:'));
		assert.equal(failures.length, 1, 'the silent refusal raises exactly one toast');
		assert.doesNotMatch(failures[0], /\[failed_precondition\]/);
	} finally {
		unmount(overviewUi);
		overviewTarget.remove();
	}
});

test('initial scheduling refusal shows one inline error and one toast', async () => {
	const configClient = {
		getServerConfig: async () => ({ categories: config('live') }),
		getUpdateBatch: async () => closedBatch(),
		updateServerConfig: async (_request: Record<string, unknown>, options?: unknown) => {
			const refusal = new Error(
				'[failed_precondition] The scheduled batch changed since it was reviewed.'
			);
			if (!hasSilentHeader(options)) toasts.push(`error:${refusal.message}`);
			throw refusal;
		},
		discardUpdateBatch: async () => ({})
	};
	(rpcClient as unknown as { config: typeof configClient }).config = configClient;

	const configTarget = document.createElement('div');
	const barTarget = document.createElement('div');
	document.body.append(configTarget, barTarget);
	const configUi = createClassComponent({
		component: ServerConfiguration as never,
		target: configTarget,
		props: { server }
	});
	const barUi = mount(CarbonFloatingActionBar as never, {
		target: barTarget,
		props: { serverId: server.id }
	});

	try {
		await flush();
		editMotd(configTarget, 'initial stale');
		await flush(20);
		button(barTarget, 'Schedule changes')!.click();
		await flush(120);
		const scheduleDialog = dialog('Schedule changes');
		assert.ok(scheduleDialog, 'the initial schedule dialog is open');
		button(scheduleDialog, 'Schedule changes')!.click();
		await flush(160);

		const alert = scheduleDialog.querySelector('[role="alert"]');
		assert.ok(alert, 'the dialog owns the inline refusal');
		assert.match(alert.textContent ?? '', /changed since it was reviewed/);
		assert.doesNotMatch(
			alert.textContent ?? '',
			/\[failed_precondition\]/,
			'the inline copy strips the transport prefix'
		);
		const failures = toasts.filter((entry) => entry.startsWith('error:'));
		assert.equal(failures.length, 1, 'the silent refusal raises exactly one toast');
		assert.doesNotMatch(failures[0], /\[failed_precondition\]/);
	} finally {
		unmount(barUi);
		configUi.$destroy();
		configTarget.remove();
		barTarget.remove();
	}
});

test('scheduling re-reads the batch and refuses when one appeared before submit', async () => {
	let current: FakeBatch = closedBatch();
	const stageRequests: Array<Record<string, unknown>> = [];
	const configClient = {
		getServerConfig: async () => ({ categories: config('live') }),
		getUpdateBatch: async () => ({ ...current, items: [...(current.items ?? [])] }),
		updateServerConfig: async (request: Record<string, unknown>) => {
			stageRequests.push(request);
			return { categories: config('live') };
		},
		discardUpdateBatch: async () => ({})
	};
	(rpcClient as unknown as { config: typeof configClient }).config = configClient;

	const configTarget = document.createElement('div');
	const barTarget = document.createElement('div');
	document.body.append(configTarget, barTarget);
	const configUi = createClassComponent({
		component: ServerConfiguration as never,
		target: configTarget,
		props: { server }
	});
	const barUi = mount(CarbonFloatingActionBar as never, {
		target: barTarget,
		props: { serverId: server.id }
	});

	try {
		await flush();
		editMotd(configTarget, 'race the batch');
		await flush(20);
		button(barTarget, 'Schedule changes')!.click();
		await flush(120);
		const scheduleDialog = dialog('Schedule changes');
		assert.ok(scheduleDialog, 'the schedule dialog is open');

		// A different surface opens a batch after this dialog was offered.
		current = {
			open: true,
			batchId: 'batch-B',
			window: ConfigApplyWindow.NEXT_RESTART,
			applyAtUnix: 0n,
			idleMinutes: 0,
			revision: 0n,
			items: [{ id: 'item-B', kind: 'config', action: 'update', summary: 'config: motd (B)' }]
		};
		button(scheduleDialog, 'Schedule changes')!.click();
		await flush(160);

		assert.equal(stageRequests.length, 0, 'the bar refuses before staging into the new batch');
		const alert = scheduleDialog.querySelector('[role="alert"]');
		assert.ok(alert, 'the dialog shows why scheduling was refused');
		assert.match(alert.textContent ?? '', /already open/i);
	} finally {
		unmount(barUi);
		configUi.$destroy();
		configTarget.remove();
		barTarget.remove();
	}
});
