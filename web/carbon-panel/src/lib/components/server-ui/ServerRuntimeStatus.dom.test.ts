// SPDX-License-Identifier: MPL-2.0
// Real-DOM coverage for the shared runtime status graphic: every state keeps a
// readable label, the reason survives an error, and the geometric mark is
// decorative rather than a second name for the status.

import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import '../../../../test/dom-setup.mjs';

// The shared harness defaults prefers-reduced-motion to match so JS transition
// tests snap. This component still needs its full-motion markup to mount; the
// reduced-motion paths are asserted from the scoped stylesheet separately.
const previousMatchMedia = globalThis.matchMedia;
globalThis.matchMedia = (query: string) => ({
	matches: false,
	media: query,
	onchange: null,
	addListener() {},
	removeListener() {},
	addEventListener() {},
	removeEventListener() {},
	dispatchEvent() {
		return false;
	}
});

const { mount, unmount } = await import('svelte');
const { ServerStatus } = await import('$lib/proto/carbonpanel/v1/common_pb');
const { default: ServerRuntimeStatus } = await import('./ServerRuntimeStatus.svelte');

let app: ReturnType<typeof mount> | undefined;

function teardown() {
	if (app) unmount(app);
	app = undefined;
	document.body.replaceChildren();
}

afterEach(teardown);

function render(status: number, statusReason = '', proxied = false) {
	const target = document.createElement('div');
	document.body.appendChild(target);
	app = mount(ServerRuntimeStatus, {
		target,
		props: { status, statusReason, proxied }
	});
	return target;
}

test('running keeps a still, labelled mark and no caption', () => {
	const target = render(ServerStatus.RUNNING);
	const tile = target.querySelector('[data-testid="showcase-runtime-tile"]');
	assert.ok(tile, 'the shared tile renders');
	assert.equal(tile.querySelector('.runtime-sigil')?.getAttribute('data-state'), 'running');
	assert.equal(tile.querySelectorAll('.sigil-orbit').length, 0, 'stable state is still');
	assert.equal(
		tile.querySelectorAll('.runtime-contour').length,
		0,
		'initial render does not flash'
	);
	assert.match(tile.textContent ?? '', /Running/i);
	assert.equal(tile.querySelectorAll('p').length, 1, 'running has no repeated caption');
	const region = tile.querySelector('[aria-live="polite"]');
	assert.ok(region, 'status changes stay in a polite live region');
	assert.ok(tile.querySelector('.runtime-instrument')?.getAttribute('aria-hidden') === 'true');
});

test('transitional states carry one non-determinate orbit, restarting two', () => {
	const starting = render(ServerStatus.STARTING);
	assert.equal(starting.querySelectorAll('.sigil-orbit').length, 1);
	assert.match(starting.textContent ?? '', /Modpack downloads may take several minutes/);

	teardown();

	const restarting = render(ServerStatus.RESTARTING);
	assert.equal(restarting.querySelectorAll('.sigil-orbit').length, 2);
	assert.match(restarting.textContent ?? '', /Restarting/i);
});

test('error names the recorded reason and unhealthy names the condition', () => {
	const failed = render(ServerStatus.ERROR, 'Fixture failure');
	assert.match(failed.textContent ?? '', /Server failed: Fixture failure/);
	assert.equal(failed.querySelector('.runtime-sigil')?.getAttribute('data-state'), 'error');

	teardown();

	const unhealthy = render(ServerStatus.UNHEALTHY);
	assert.match(unhealthy.textContent ?? '', /Server running but failing health checks/);
	assert.equal(unhealthy.querySelector('.runtime-sigil')?.getAttribute('data-state'), 'unhealthy');
});

test('deep sleep explains the wake path for proxied and direct joins', () => {
	const proxied = render(ServerStatus.DEEPSLEEP, '', true);
	assert.match(proxied.textContent ?? '', /Join through the proxy to wake/);

	teardown();

	const direct = render(ServerStatus.DEEPSLEEP, '', false);
	assert.match(direct.textContent ?? '', /Join on the server port to wake/);
});

test('the graphic uses Carbon ink for every state instead of a literal colour', () => {
	const target = render(ServerStatus.RUNNING);
	const tile = target.querySelector('[data-testid="showcase-runtime-tile"]') as HTMLElement;
	assert.match(tile.getAttribute('style') ?? '', /--runtime-ink:\s*var\(--tag-green-text\)/);
	assert.equal(tile.querySelectorAll('polygon').length, 0, 'the gear teeth are gone');
	assert.equal(tile.querySelectorAll('.drive-wheel, .runtime-shift').length, 0);
});

test.after(() => {
	globalThis.matchMedia = previousMatchMedia;
});
