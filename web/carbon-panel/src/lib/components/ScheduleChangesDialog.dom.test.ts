// SPDX-License-Identifier: MPL-2.0
// The empty at-time input must ask for a time instead of showing an invented
// 1970 instant. Happy DOM keeps the real native input element, so this checks
// the placeholder and value the operator actually sees.
import test from 'node:test';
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

const { mount, unmount } = await import('svelte');
const { default: ScheduleChangesDialog } = await import('./ScheduleChangesDialog.svelte');

const flush = async (ms = 80) => {
	await new Promise((resolve) => setTimeout(resolve, ms));
};

test('an empty at-time input shows the Choose a time placeholder, not 1970', async () => {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const instance = mount(ScheduleChangesDialog as never, {
		target,
		props: {
			open: true,
			mode: 'schedule',
			onsubmit: async () => {}
		}
	});

	try {
		await flush(0);
		const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
		assert.ok(dialog, 'the schedule dialog is open');
		const atTime = dialog.querySelector<HTMLInputElement>('input[type="radio"][value="at_time"]');
		assert.ok(atTime, 'the at-time choice renders');
		atTime.click();
		await flush(20);

		const field = dialog.querySelector<HTMLInputElement>('input[type="datetime-local"]');
		assert.ok(field, 'the datetime input renders for at-time');
		assert.equal(field.value, '', 'no timestamp is invented for an empty at-time draft');
		assert.equal(field.placeholder, 'Choose a time');
		assert.doesNotMatch(dialog.textContent ?? '', /1970/);
		assert.match(dialog.textContent ?? '', /Choose a time/);
	} finally {
		unmount(instance);
		target.remove();
	}
});
