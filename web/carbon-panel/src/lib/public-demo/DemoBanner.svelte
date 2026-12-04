<!--
SPDX-License-Identifier: MPL-2.0
Public-demo banner. Only the demo build aliases to this component.
-->
<script lang="ts">
	import CarbonButton from '$lib/components/carbon/CarbonButton.svelte';
	import CarbonTag from '$lib/components/carbon/CarbonTag.svelte';
	import { getPublicDemoProperties } from './runtime';
	import { resetPublicDemo } from './reset';

	const properties = getPublicDemoProperties();
	const source =
		properties.sourceRevision.length > 12
			? properties.sourceRevision.slice(0, 12)
			: properties.sourceRevision;

	let resetting = $state(false);

	function handleReset() {
		resetting = true;
		resetPublicDemo();
	}
</script>

<aside
	aria-label="Public demo"
	class="fixed right-0 bottom-0 left-0 z-50 border-t border-border bg-background p-2 shadow-[var(--carbon-shadow-overlay)] sm:right-3 sm:bottom-3 sm:left-auto sm:w-80 sm:border sm:p-3"
>
	<div class="flex items-start justify-between gap-3">
		<div class="flex items-center gap-2">
			<CarbonTag data-demo-badge type="blue" size="sm" style="text-transform: none">Demo</CarbonTag>
			<span class="font-mono text-xs text-muted-foreground">synthetic session</span>
		</div>
		<CarbonButton
			data-demo-reset
			kind="tertiary"
			size="sm"
			loading={resetting}
			onclick={handleReset}
		>
			Reset demo
		</CarbonButton>
	</div>
	<p class="mt-2 hidden text-xs leading-snug text-muted-foreground sm:block">
		Servers, players and infrastructure are simulated in this tab. No real controller or Docker host
		is connected.
	</p>
	<p class="mt-1 hidden font-mono text-[11px] text-muted-foreground sm:block">Source {source}</p>
</aside>
