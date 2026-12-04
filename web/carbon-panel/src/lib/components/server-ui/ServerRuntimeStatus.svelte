<!-- SPDX-License-Identifier: MPL-2.0 -->
<script lang="ts">
	import {
		serverStatusLabel as getStatusDisplayName,
		serverStatusTone as getStatusTagType
	} from '$lib/features/servers/presentation';
	import { ServerStatus } from '$lib/proto/carbonpanel/v1/common_pb';
	import { exitFailureCopy } from '$lib/utils/resource-enforcement';
	import { motion } from '$lib/display-preferences.svelte';
	import { prefersReducedMotion } from 'svelte/motion';

	let {
		status,
		statusReason,
		proxied
	}: { status: ServerStatus; statusReason: string; proxied: boolean } = $props();

	let ink = $derived(`var(--tag-${getStatusTagType(status)}-text)`);

	let statusDetail = $derived.by(() => {
		switch (status) {
			case ServerStatus.CREATING:
				return 'Checking the image and provisioning the container.';
			case ServerStatus.STARTING:
				return 'Modpack downloads may take several minutes.';
			case ServerStatus.DEEPSLEEP:
				return proxied
					? 'Container stopped. Join through the proxy to wake.'
					: 'Container stopped. Join on the server port to wake.';
			case ServerStatus.PAUSED:
				return 'Resume the current container.';
			case ServerStatus.UNHEALTHY:
				return 'Server running but failing health checks';
			case ServerStatus.STOPPING:
				return 'Gracefully shutting down';
			case ServerStatus.ERROR:
				return exitFailureCopy(statusReason);
			default:
				return '';
		}
	});

	/*
	 * The sigil is a Carbon aperture: four square corner rules around a
	 * state-shaped core. Stable states are still; only the transitional
	 * lifecycle states carry a slow, non-determinate orbit. Shape, text and
	 * color all identify the state, so no meaning survives only in motion.
	 */
	const sigilStates: Record<number, string> = {
		[ServerStatus.CREATING]: 'creating',
		[ServerStatus.STARTING]: 'starting',
		[ServerStatus.RUNNING]: 'running',
		[ServerStatus.STOPPING]: 'stopping',
		[ServerStatus.STOPPED]: 'stopped',
		[ServerStatus.RESTARTING]: 'restarting',
		[ServerStatus.ERROR]: 'error',
		[ServerStatus.UNHEALTHY]: 'unhealthy',
		[ServerStatus.PAUSED]: 'paused',
		[ServerStatus.DEEPSLEEP]: 'deep-sleep'
	};
	let sigilState = $derived(sigilStates[status] ?? 'unknown');
	let busy = $derived(
		[
			ServerStatus.CREATING,
			ServerStatus.STARTING,
			ServerStatus.RESTARTING,
			ServerStatus.STOPPING
		].includes(status)
	);

	let previousStatus: ServerStatus | undefined;
	let shiftedTo = $state<ServerStatus>();
	$effect(() => {
		if ($motion === 'reduced' || prefersReducedMotion.current) shiftedTo = undefined;
		else if (previousStatus !== undefined && status !== previousStatus) shiftedTo = status;
		previousStatus = status;
	});

	let shiftDirection = $derived.by(() => {
		switch (shiftedTo) {
			case ServerStatus.ERROR:
			case ServerStatus.UNHEALTHY:
				return 'alert';
			case ServerStatus.STOPPING:
			case ServerStatus.STOPPED:
			case ServerStatus.PAUSED:
			case ServerStatus.DEEPSLEEP:
				return 'settle';
			default:
				return 'engage';
		}
	});

	function clearShift() {
		shiftedTo = undefined;
	}
</script>

<div
	data-testid="showcase-runtime-tile"
	class="flex min-h-48 flex-col justify-between gap-3 border border-border bg-card p-4 sm:p-5"
	style:--runtime-ink={ink}
>
	<h2 class="text-sm font-semibold">Runtime status</h2>
	<div class="runtime-instrument" aria-hidden="true">
		<div class="runtime-field"></div>
		{#key shiftedTo}
			{#if shiftedTo !== undefined}
				<div class="runtime-contour" data-shift={shiftDirection}>
					<span class="contour contour--outer"></span>
					<span class="contour contour--inner" onanimationend={clearShift}></span>
				</div>
			{/if}
		{/key}
		<div class="runtime-sigil" data-state={sigilState}>
			<svg viewBox="0 0 96 96" aria-hidden="true">
				<g class="sigil-brackets">
					<path class="bracket bracket--tl" d="M28 10H10v18" />
					<path class="bracket bracket--tr" d="M68 10h18v18" />
					<path class="bracket bracket--br" d="M86 68v18H68" />
					<path class="bracket bracket--bl" d="M28 86H10V68" />
				</g>

				{#if sigilState === 'running'}
					<path
						class="core core--running"
						d="M48 33 63 48 48 63 33 48Zm0 8 7 7-7 7-7-7Z"
						fill-rule="evenodd"
					/>
				{:else if sigilState === 'creating' || sigilState === 'starting'}
					<path class="core" d="M48 34 62 48 48 62 34 48Z" />
				{:else if sigilState === 'restarting'}
					<path class="core" d="M48 36 60 48 48 60 36 48Z" />
					<path class="core core--echo" d="M48 30 66 48 48 66 30 48Z" />
				{:else if sigilState === 'stopping'}
					<path class="core core--small" d="M48 38 58 48 48 58 38 48Z" />
				{:else if sigilState === 'stopped'}
					<path class="core core--small" d="M48 38 58 48 48 58 38 48Z" />
				{:else if sigilState === 'paused'}
					<rect class="core core--fill" x="38" y="36" width="7" height="24" />
					<rect class="core core--fill" x="51" y="36" width="7" height="24" />
				{:else if sigilState === 'deep-sleep'}
					<path class="core" d="M48 35 62 48 48 61 34 48Z" />
					<path class="core core--fill core--dim" d="M48 35 34 48 48 61Z" />
				{:else if sigilState === 'unhealthy'}
					<path class="core core--broken" d="M48 35 62 48M48 61 34 48" />
					<path class="core core--fault" d="M64 34h6" />
				{:else if sigilState === 'error'}
					<path class="core core--small" d="M48 37 59 48 48 59 37 48Z" />
					<path class="core core--broken" d="M42 42 54 54M54 42 42 54" />
				{:else}
					<path class="core core--small" d="M48 38 58 48 48 58 38 48Z" />
				{/if}

				{#if busy}
					<g class="sigil-orbit sigil-orbit--a">
						<rect x="45.5" y="4" width="5" height="5" />
					</g>
					{#if sigilState === 'restarting'}
						<g class="sigil-orbit sigil-orbit--b">
							<rect x="45.5" y="87" width="5" height="5" />
						</g>
					{/if}
				{/if}
			</svg>
		</div>
	</div>
	<div class="space-y-1 border-t border-border pt-2.5" aria-live="polite" aria-atomic="true">
		<p class="text-xl leading-tight font-medium first-letter:uppercase">
			{getStatusDisplayName(status).toLowerCase()}
		</p>
		{#if statusDetail}
			<p class="text-xs leading-relaxed text-muted-foreground">{statusDetail}</p>
		{/if}
	</div>
</div>

<style>
	.runtime-instrument {
		position: relative;
		display: grid;
		min-height: 6.5rem;
		flex: 1;
		place-items: center;
		isolation: isolate;
		overflow: hidden;
		border-block: 1px solid var(--border);
		background: color-mix(in srgb, var(--card) 72%, var(--background));
		color: var(--runtime-ink);
	}

	/* A quiet technical field: edge ticks and a single horizon rule, never a
	 * bright wash behind the mark. */
	.runtime-field {
		position: absolute;
		inset: 0;
		background: linear-gradient(90deg, transparent, var(--border) 18% 82%, transparent) center /
			100% 1px no-repeat;
		opacity: 0.8;
	}
	.runtime-field::before,
	.runtime-field::after {
		position: absolute;
		inset-inline: 9%;
		height: 5px;
		background: repeating-linear-gradient(
			90deg,
			color-mix(in srgb, currentColor 24%, transparent) 0 1px,
			transparent 1px 9px
		);
		content: '';
	}
	.runtime-field::before {
		inset-block-start: 5px;
	}
	.runtime-field::after {
		inset-block-end: 5px;
	}

	.runtime-sigil {
		position: relative;
		z-index: 1;
		display: grid;
		width: min(7rem, 50%);
		aspect-ratio: 1;
		place-items: center;
	}
	.runtime-sigil svg {
		width: 100%;
		height: 100%;
		overflow: visible;
	}

	.sigil-brackets {
		transform-box: view-box;
		transform-origin: center;
		transition: transform var(--motion-surface) var(--ease-out-quart);
	}
	.bracket {
		fill: none;
		stroke: currentColor;
		stroke-width: 1.75;
		stroke-linecap: square;
		stroke-opacity: 0.6;
	}
	.runtime-sigil[data-state='stopping'] .sigil-brackets,
	.runtime-sigil[data-state='stopped'] .sigil-brackets {
		transform: scale(0.82);
	}
	.runtime-sigil[data-state='paused'] .sigil-brackets,
	.runtime-sigil[data-state='deep-sleep'] .sigil-brackets {
		transform: scale(0.88);
	}
	.runtime-sigil[data-state='unhealthy'] .sigil-brackets {
		transform: translate(2px, -2px);
	}

	.core {
		fill: none;
		stroke: currentColor;
		stroke-width: 2;
		stroke-linecap: square;
		stroke-linejoin: miter;
	}
	.core--running {
		fill: currentColor;
		stroke: none;
	}
	.core--fill {
		fill: currentColor;
		stroke: none;
	}
	.core--dim {
		fill-opacity: 0.55;
	}
	.core--small {
		stroke-opacity: 0.7;
	}
	.core--echo {
		stroke-opacity: 0.3;
	}
	.core--broken {
		stroke-opacity: 0.8;
	}
	.core--fault {
		stroke-width: 2;
		stroke-opacity: 0.9;
	}

	/* The orbit is deliberately slower than a spinner and has no filled track,
	 * so it reports activity rather than progress. */
	.sigil-orbit {
		transform-box: view-box;
		transform-origin: center;
		animation: runtime-orbit calc(var(--carbon-motion-pulse-duration) * 4) linear infinite;
	}
	.sigil-orbit rect {
		fill: currentColor;
		opacity: 0.7;
	}
	.sigil-orbit--b {
		animation-direction: reverse;
		animation-duration: calc(var(--carbon-motion-pulse-duration) * 5);
	}
	.runtime-sigil[data-state='stopping'] .sigil-orbit {
		animation-direction: reverse;
		animation-duration: calc(var(--carbon-motion-pulse-duration) * 5);
	}
	.runtime-sigil[data-state='restarting'] .sigil-orbit--a {
		animation-direction: reverse;
	}
	@keyframes runtime-orbit {
		to {
			transform: rotate(360deg);
		}
	}

	/* A one-shot contour around the mark. Engage opens and rotates the square;
	 * settle contracts it; alert fractures it into two halves. All three are
	 * stroke-only, so no state arrives as a background glow. */
	.runtime-contour {
		position: absolute;
		inset: 0;
		z-index: 0;
		display: grid;
		pointer-events: none;
		place-items: center;
	}
	.contour {
		position: absolute;
		width: 5.25rem;
		aspect-ratio: 1;
		border: 1.5px solid currentColor;
		opacity: 0;
	}
	.contour--inner {
		width: 3.5rem;
	}
	.runtime-contour[data-shift='engage'] .contour {
		animation: runtime-engage calc(var(--motion-surface) + var(--motion-instant))
			var(--ease-out-quart) both;
	}
	.runtime-contour[data-shift='engage'] .contour--inner {
		animation-delay: calc(var(--motion-stagger-step) * 2);
	}
	.runtime-contour[data-shift='settle'] .contour {
		animation: runtime-settle calc(var(--motion-surface) + var(--motion-instant))
			var(--ease-out-quart) both;
	}
	.runtime-contour[data-shift='settle'] .contour--inner {
		animation-delay: calc(var(--motion-stagger-step) * 2);
	}
	.runtime-contour[data-shift='alert'] .contour {
		width: 5rem;
		animation: runtime-alert calc(var(--motion-surface) + var(--motion-base)) var(--ease-out-quart)
			both;
	}
	.runtime-contour[data-shift='alert'] .contour--outer {
		clip-path: inset(0 50% 0 0);
		animation-name: runtime-alert-left;
	}
	.runtime-contour[data-shift='alert'] .contour--inner {
		clip-path: inset(0 0 0 50%);
		animation-name: runtime-alert-right;
	}
	@keyframes runtime-engage {
		0% {
			transform: scale(0.72) rotate(-45deg);
			opacity: 0;
		}
		30% {
			opacity: 0.55;
		}
		100% {
			transform: scale(1.3) rotate(0);
			opacity: 0;
		}
	}
	@keyframes runtime-settle {
		0% {
			transform: scale(1.28) rotate(45deg);
			opacity: 0.5;
		}
		100% {
			transform: scale(0.78) rotate(0);
			opacity: 0;
		}
	}
	@keyframes runtime-alert-left {
		0% {
			transform: translateX(0);
			opacity: 0;
		}
		25% {
			opacity: 0.6;
		}
		100% {
			transform: translateX(-0.55rem);
			opacity: 0;
		}
	}
	@keyframes runtime-alert-right {
		0% {
			transform: translateX(0);
			opacity: 0;
		}
		25% {
			opacity: 0.6;
		}
		100% {
			transform: translateX(0.55rem);
			opacity: 0;
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.sigil-orbit,
		.runtime-contour .contour {
			animation: none;
		}
		.sigil-brackets {
			transition: none;
		}
	}
	:global([data-carbon-motion='reduced']) .sigil-orbit,
	:global([data-carbon-motion='reduced']) .runtime-contour .contour {
		animation: none;
	}
	:global([data-carbon-motion='reduced']) .sigil-brackets {
		transition: none;
	}
</style>
