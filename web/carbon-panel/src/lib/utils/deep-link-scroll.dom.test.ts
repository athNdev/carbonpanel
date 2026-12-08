// SPDX-License-Identifier: MPL-2.0
//
// OSS-547: the Players deep link re-aligns #carbon-main while async tab content
// grows the panel. Teardown must remove every listener and observer, and a
// queued observer callback must never scroll for a panel that has already been
// detached by a tab switch or SPA navigation.
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import '../../../test/dom-setup.mjs';

const { trackDeepLinkPanel } = await import('./deep-link-scroll');

class FakeResizeObserver {
	static instances: FakeResizeObserver[] = [];
	observed: Element[] = [];
	disconnected = false;
	callback: ResizeObserverCallback;

	constructor(callback: ResizeObserverCallback) {
		this.callback = callback;
		FakeResizeObserver.instances.push(this);
	}

	observe(element: Element) {
		this.observed.push(element);
	}

	unobserve() {}

	disconnect() {
		this.disconnected = true;
	}

	trigger() {
		this.callback([], this as unknown as ResizeObserver);
	}
}

interface Fixture {
	scroller: HTMLElement;
	panel: HTMLElement;
	added: string[];
	removed: string[];
	scrolls: number[];
	observer: FakeResizeObserver;
	cleanup: () => void;
}

function mountFixture(): Fixture {
	const scroller = document.createElement('div');
	const panel = document.createElement('div');
	scroller.appendChild(panel);
	document.body.appendChild(scroller);

	const added: string[] = [];
	const removed: string[] = [];
	const scrolls: number[] = [];
	const nativeAdd = scroller.addEventListener.bind(scroller);
	const nativeRemove = scroller.removeEventListener.bind(scroller);
	scroller.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: AddEventListenerOptions) => {
		added.push(type);
		nativeAdd(type, listener, options);
	}) as typeof scroller.addEventListener;
	scroller.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: EventListenerOptions) => {
		removed.push(type);
		nativeRemove(type, listener, options);
	}) as typeof scroller.removeEventListener;
	scroller.scrollTo = ((options?: ScrollToOptions) => {
		scrolls.push(options?.top ?? 0);
	}) as typeof scroller.scrollTo;

	FakeResizeObserver.instances = [];
	const cleanup = trackDeepLinkPanel({
		panel,
		scroller,
		isActive: () => true,
		resizeObserver: FakeResizeObserver as unknown as typeof ResizeObserver
	});

	const observer = FakeResizeObserver.instances[0];
	assert.ok(observer, 'the helper observes the settled panel');
	return { scroller, panel, added, removed, scrolls, observer, cleanup };
}

afterEach(() => {
	document.body.replaceChildren();
});

test('teardown removes the scroll listeners and disconnects the observer', () => {
	const fixture = mountFixture();
	try {
		assert.deepEqual(fixture.added, ['wheel', 'touchmove']);
		assert.deepEqual(fixture.observer.observed, [fixture.panel]);

		fixture.cleanup();

		assert.deepEqual(fixture.removed.sort(), ['touchmove', 'wheel']);
		assert.equal(fixture.observer.disconnected, true, 'the observer stops tracking a closed panel');
	} finally {
		fixture.scroller.remove();
	}
});

test('aligning the shell scrollport leaves the document scroll position alone', () => {
	const fixture = mountFixture();
	const originalScrollTo = window.scrollTo;
	let windowScrolls = 0;
	window.scrollTo = (() => {
		windowScrolls += 1;
	}) as typeof window.scrollTo;
	try {
		fixture.observer.trigger();

		assert.ok(fixture.scrolls.length > 0, 'the shell scrollport receives the alignment');
		assert.equal(windowScrolls, 0, 'window scrolling is never used to reach the panel');
		assert.equal(window.scrollY, 0, 'the page stays at the top for the deep link');
	} finally {
		window.scrollTo = originalScrollTo;
		fixture.cleanup();
		fixture.scroller.remove();
	}
});

test('a detached panel does not scroll the scroller from a queued observer callback', () => {
	const fixture = mountFixture();
	try {
		const before = fixture.scrolls.length;
		fixture.panel.remove();
		assert.equal(fixture.panel.isConnected, false);

		fixture.observer.trigger();

		assert.equal(
			fixture.scrolls.length,
			before,
			'the scroller stays where it is once the panel is detached'
		);
		assert.equal(fixture.observer.disconnected, true, 'the stale observer stops itself');
	} finally {
		fixture.cleanup();
		fixture.scroller.remove();
	}
});
