// SPDX-License-Identifier: MPL-2.0
// Real-DOM coverage for the server-detail form clearance contract. The fixed
// Unsaved changes bar reserves its published height in the form scrollport and
// follows focus, so a field that was focused before the bar appeared is lifted
// above it instead of sitting behind it.
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import '../../../../test/dom-setup.mjs';

const { mount, unmount, createRawSnippet } = await import('svelte');
const { default: ServerTabPanel } = await import('./ServerTabPanel.svelte');

const flush = async (ms = 40) => {
	await new Promise((resolve) => setTimeout(resolve, ms));
};

function mountPanel(reserveFloatingBar: boolean) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const children = createRawSnippet(() => ({
		render: () => '<div id="scroller" style="overflow-y: auto"><input id="late-field" /></div>'
	}));
	const instance = mount(ServerTabPanel as never, {
		target,
		props: {
			title: 'Server Settings',
			mode: 'form',
			reserveFloatingBar,
			children
		}
	});
	return {
		target,
		unmount() {
			unmount(instance);
			target.remove();
		}
	};
}

function mountBar(top: number) {
	const bar = document.createElement('div');
	bar.setAttribute('data-carbon-floating-action-bar', 'true');
	bar.getBoundingClientRect = () =>
		({ top, bottom: top + 80, left: 0, right: 390, width: 390, height: 80 }) as DOMRect;
	document.body.appendChild(bar);
	return bar;
}

function defineBox(
	element: HTMLElement,
	box: { scrollHeight: number; clientHeight: number; bottom: number }
) {
	Object.defineProperty(element, 'scrollHeight', { configurable: true, value: box.scrollHeight });
	Object.defineProperty(element, 'clientHeight', { configurable: true, value: box.clientHeight });
	element.getBoundingClientRect = () =>
		({
			top: box.bottom - 24,
			bottom: box.bottom,
			left: 0,
			right: 390,
			width: 390,
			height: 24
		}) as DOMRect;
}

afterEach(() => {
	document.documentElement.removeAttribute('style');
	document.documentElement.removeAttribute('data-carbon-floating-bar-visible');
	document.querySelectorAll('[data-carbon-floating-action-bar]').forEach((bar) => bar.remove());
});

test('a reserved form body carries the bar clearance spacer and scroll padding', () => {
	const ui = mountPanel(true);
	try {
		const section = ui.target.querySelector('[data-server-tab-panel]');
		assert.equal(section?.getAttribute('data-reserve-floating-bar'), 'true');
		const spacer = ui.target.querySelector('[data-server-tab-bar-clearance]');
		assert.ok(spacer, 'the trailing spacer extends the scroll extent');
		assert.ok(
			spacer?.closest('.server-tab-body--form'),
			'the spacer lives inside the form scrollport, not the page flow'
		);
	} finally {
		ui.unmount();
	}
});

test('focus in a reserved form lifts the field above a mounted bar', async () => {
	const bar = mountBar(600);
	const ui = mountPanel(true);
	try {
		const scroller = ui.target.querySelector<HTMLElement>('#scroller');
		const input = ui.target.querySelector<HTMLInputElement>('#late-field');
		assert.ok(scroller);
		assert.ok(input);
		defineBox(scroller, { scrollHeight: 1200, clientHeight: 400, bottom: 900 });
		defineBox(input, { scrollHeight: 0, clientHeight: 24, bottom: 640 });
		bar.getBoundingClientRect = () =>
			({ top: 600, bottom: 680, left: 0, right: 390, width: 390, height: 80 }) as DOMRect;

		input.focus();
		await flush();

		assert.equal(
			scroller.scrollTop,
			48,
			'40px covered plus the 8px gap is scrolled out of the form scrollport'
		);
	} finally {
		ui.unmount();
	}
});

test('a bar that mounts after focus still brings the focused field clear', async () => {
	const ui = mountPanel(true);
	try {
		const scroller = ui.target.querySelector<HTMLElement>('#scroller');
		const input = ui.target.querySelector<HTMLInputElement>('#late-field');
		assert.ok(scroller);
		assert.ok(input);
		defineBox(scroller, { scrollHeight: 1200, clientHeight: 400, bottom: 900 });
		defineBox(input, { scrollHeight: 0, clientHeight: 24, bottom: 640 });

		input.focus();
		await flush();
		assert.equal(scroller.scrollTop, 0, 'no bar means no clearance scroll');

		mountBar(600);
		document.documentElement.setAttribute('data-carbon-floating-bar-visible', 'true');
		document.documentElement.style.setProperty('--carbon-floating-bar-clearance', '380px');
		await flush();

		assert.equal(scroller.scrollTop, 48, 'the bar mount re-reveals the focused field');
	} finally {
		ui.unmount();
	}
});

test('a panel without the reserve contract keeps its old scroll behavior', async () => {
	mountBar(600);
	const ui = mountPanel(false);
	try {
		const scroller = ui.target.querySelector<HTMLElement>('#scroller');
		const input = ui.target.querySelector<HTMLInputElement>('#late-field');
		assert.ok(scroller);
		assert.ok(input);
		defineBox(scroller, { scrollHeight: 1200, clientHeight: 400, bottom: 900 });
		defineBox(input, { scrollHeight: 0, clientHeight: 24, bottom: 640 });

		assert.equal(ui.target.querySelector('[data-server-tab-bar-clearance]'), null);

		input.focus();
		await flush(80);
		assert.equal(scroller.scrollTop, 0, 'only opted-in server-detail forms move');
	} finally {
		ui.unmount();
	}
});
