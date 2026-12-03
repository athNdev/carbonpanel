// SPDX-License-Identifier: MPL-2.0
// Real-DOM regression for the map-dialog keyboard boundary. A renderer iframe
// inside CarbonModal must not be a tab stop: if it were, Tab could move focus
// into the embedded document and escape the dialog's focus trap.
import test from 'node:test';
import assert from 'node:assert/strict';
import '../../../../test/dom-setup.mjs';

const { createRawSnippet, mount, unmount } = await import('svelte');
const { default: CarbonModal } = await import('./CarbonModal.svelte');

const flush = async (ms = 80) => {
	await new Promise((resolve) => setTimeout(resolve, ms));
};

const mapContent = createRawSnippet(() => ({
	render: () => `
		<div data-testid="modal-content">
			<button type="button" data-testid="first-control">First</button>
			<iframe data-testid="map-frame" title="World map" tabindex="-1" srcdoc="<p>map</p>"></iframe>
			<button type="button" data-testid="last-control">Last</button>
		</div>
	`
}));

function press(key: string, shiftKey = false) {
	window.dispatchEvent(
		new KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true })
	);
}

test('a non-tabbable map iframe cannot escape the modal Tab trap or Escape close', async () => {
	const host = document.createElement('div');
	document.body.appendChild(host);
	const instance = mount(CarbonModal as never, {
		target: host,
		props: {
			open: true,
			title: 'World View',
			description: 'Running world map',
			hasFooter: false,
			children: mapContent
		}
	});

	try {
		await flush(100);
		const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
		assert.ok(dialog, 'the modal rendered');

		const iframe = dialog.querySelector<HTMLIFrameElement>('[data-testid="map-frame"]');
		assert.ok(iframe, 'the map iframe rendered inside the dialog');
		assert.equal(iframe.tabIndex, -1, 'the iframe is not a keyboard tab stop');
		assert.equal(
			iframe.matches('[tabindex]:not([tabindex="-1"])'),
			false,
			'the modal focusable selector excludes the map iframe'
		);

		const firstControl = dialog.querySelector<HTMLButtonElement>('[data-testid="first-control"]');
		const lastControl = dialog.querySelector<HTMLButtonElement>('[data-testid="last-control"]');
		const close = dialog.querySelector<HTMLButtonElement>('button[aria-label="Close modal"]');
		assert.ok(firstControl && lastControl && close);

		lastControl.focus();
		press('Tab');
		assert.equal(document.activeElement, close, 'Tab wraps to the first dialog control');
		assert.notEqual(document.activeElement, iframe, 'Tab never lands on the map iframe');

		close.focus();
		press('Tab', true);
		assert.equal(document.activeElement, lastControl, 'Shift+Tab wraps to the last dialog control');
		assert.notEqual(document.activeElement, iframe, 'Shift+Tab never lands on the map iframe');

		press('Escape');
		await flush(100);
		assert.equal(
			document.querySelector('[role="dialog"]'),
			null,
			'Escape still closes the modal with the map iframe present'
		);
	} finally {
		unmount(instance);
		host.remove();
	}
});
