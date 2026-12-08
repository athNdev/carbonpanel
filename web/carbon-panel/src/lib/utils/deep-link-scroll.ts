// SPDX-License-Identifier: MPL-2.0
//
// OSS-547: keep a deep-linked tab panel aligned with the app scrollport while
// its async content settles. The panel grows after the first frame (the Players
// roster in particular), so a one-shot scroll stops short. This helper owns the
// observer, the settle timer and the user-scroll cancellation, and returns one
// teardown function the effect can run on component teardown or SPA navigation.
// A detached panel never scrolls the scroller: its queued observer callback can
// still fire after a tab switch or route change.

export interface DeepLinkScrollOptions {
	panel: HTMLElement;
	scroller: HTMLElement | null;
	/** Whether the deep-linked tab is still the active one. */
	isActive: () => boolean;
	/** Injected for tests; defaults to the platform constructor when present. */
	resizeObserver?: typeof ResizeObserver | null;
	/** How long content must stay quiet before the observer stops. */
	settleMs?: number;
}

/** Align `panel` with the top of `scroller` and track its growth until settled. */
export function trackDeepLinkPanel({
	panel,
	scroller,
	isActive,
	resizeObserver,
	settleMs = 150
}: DeepLinkScrollOptions): () => void {
	let stopped = false;
	let settleTimer: ReturnType<typeof setTimeout> | undefined;
	let observer: ResizeObserver | null = null;

	const stop = () => {
		if (stopped) return;
		stopped = true;
		observer?.disconnect();
		observer = null;
		if (settleTimer !== undefined) {
			clearTimeout(settleTimer);
			settleTimer = undefined;
		}
		scroller?.removeEventListener('wheel', stop);
		scroller?.removeEventListener('touchmove', stop);
	};

	const align = () => {
		if (stopped || !isActive() || !panel.isConnected) return;
		if (scroller?.contains(panel)) {
			const margin = Number.parseFloat(getComputedStyle(panel).scrollMarginTop) || 0;
			const top =
				panel.getBoundingClientRect().top -
				scroller.getBoundingClientRect().top +
				scroller.scrollTop -
				margin;
			scroller.scrollTo({ top: Math.max(0, top) });
		} else {
			panel.scrollIntoView({ block: 'start' });
		}
	};

	align();

	const Observer =
		resizeObserver === undefined
			? typeof ResizeObserver === 'undefined'
				? null
				: ResizeObserver
			: resizeObserver;
	if (!scroller?.contains(panel) || !Observer) return stop;

	observer = new Observer(() => {
		if (stopped || !panel.isConnected) {
			stop();
			return;
		}
		align();
		if (settleTimer !== undefined) clearTimeout(settleTimer);
		settleTimer = setTimeout(stop, settleMs);
	});
	observer.observe(panel);

	// Never fight a user who starts scrolling before the content settles.
	scroller.addEventListener('wheel', stop, { passive: true });
	scroller.addEventListener('touchmove', stop, { passive: true });

	return stop;
}
