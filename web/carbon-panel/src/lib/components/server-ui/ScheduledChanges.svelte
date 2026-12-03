<!--
SPDX-License-Identifier: MPL-2.0
This Source Code Form is subject to the terms of the Mozilla Public
License, v. 2.0. If a copy of the MPL was not distributed with this
file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
	import { onMount } from 'svelte';
	import { toast } from 'svelte-sonner';
	import {
		Box,
		CalendarClock,
		Clock3,
		FileText,
		Layers,
		Package,
		Settings2,
		Trash2,
		Plus
	} from '@lucide/svelte';
	import { CarbonButton, CarbonTag, CarbonTile } from '$lib/components/carbon';
	import CarbonConfirm from '$lib/components/carbon/CarbonConfirm.svelte';
	import ScheduleChangesDialog from '$lib/components/ScheduleChangesDialog.svelte';
	import { rpcClient, wasRpcErrorToasted } from '$lib/api/rpc-client';
	import { inlineRpcMessage } from '$lib/api/rpc-error';
	import { dirtySectionEntries } from '$lib/stores/dirty-sections.svelte';
	import {
		loadScheduledBatch,
		refreshScheduledBatch,
		rescheduleScheduledBatch,
		scheduledBatch
	} from '$lib/stores/scheduled-batch';
	import {
		draftFromStoredWindow,
		scheduleWindowLabel,
		utcDateTimeLabel,
		type ScheduleWindowDraft
	} from '$lib/features/servers/schedule-window';

	interface Props {
		serverId: string;
		/** Optional stable element; defaults to this section's own anchor. */
		restoreFocusTo?: HTMLElement | null;
	}

	let { serverId, restoreFocusTo = null }: Props = $props();
	let focusAnchor = $state<HTMLElement | null>(null);
	let focusTarget = $derived(restoreFocusTo ?? focusAnchor);

	const kindLabels: Record<string, string> = {
		config: 'Configuration',
		mod: 'Mod',
		datapack: 'Datapack',
		file: 'File',
		modpack: 'Modpack',
		module: 'Module'
	};
	const kindIcons: Record<string, typeof Settings2> = {
		config: Settings2,
		mod: Box,
		datapack: Layers,
		file: FileText,
		modpack: Package,
		module: Box
	};

	let batch = $derived($scheduledBatch);
	let active = $derived(batch.serverId === serverId && batch.open);
	let batchLoading = $derived(batch.serverId === serverId && batch.loading);
	let batchError = $derived(batch.serverId === serverId && batch.loaded && !!batch.error);
	/** No batch mutation while the read is in flight or its last result failed. */
	let batchBusy = $derived(batchLoading || batchError);
	let legacyCron = $derived(active && batch.legacyCron);
	let items = $derived(active ? batch.items : []);
	let currentWindow = $derived(
		draftFromStoredWindow(batch.window, batch.applyAtUnix, batch.idleMinutes)
	);
	let configurationEntry = $derived(
		$dirtySectionEntries.find((entry) => entry.id === 'configuration' && entry.schedule)
	);
	let canAddUnsaved = $derived(
		active &&
			!batchBusy &&
			!legacyCron &&
			!!configurationEntry?.isDirty() &&
			configurationEntry.scheduleReady?.() !== false &&
			!configurationEntry.saving()
	);

	let deleteTarget = $state<string | null>(null);
	let deleteOpen = $state(false);
	let editOpen = $state(false);
	let adding = $state(false);
	/** One inline refusal in Overview, replaced by the next batch action. */
	let refusal = $state('');

	onMount(() => {
		void loadScheduledBatch(serverId);
	});

	let previousServerId = '';
	$effect(() => {
		if (serverId === previousServerId) return;
		previousServerId = serverId;
		void loadScheduledBatch(serverId);
	});

	function askDelete(itemId: string) {
		deleteTarget = itemId;
		deleteOpen = true;
	}

	async function confirmDelete() {
		const itemId = deleteTarget ?? '';
		deleteOpen = false;
		refusal = '';
		try {
			await rpcClient.config.discardUpdateBatch({
				serverId,
				itemId,
				expectedBatchId: batch.batchId,
				expectedBatchRevision: BigInt(batch.revision)
			});
			await refreshScheduledBatch(serverId);
			toast.success(itemId ? 'Scheduled change deleted' : 'Scheduled batch deleted');
		} catch (error) {
			// A stale refusal must not leave the reviewed batch on screen as if
			// it still existed. Report it once inline, then read the replacement
			// batch so the operator can review what actually remains.
			const message = inlineRpcMessage(error, 'Failed to delete the scheduled change');
			refusal = message;
			if (!wasRpcErrorToasted(error)) toast.error(message);
			console.error(error);
			await refreshScheduledBatch(serverId).catch(() => {});
		} finally {
			deleteTarget = null;
		}
	}

	async function addUnsaved() {
		const entry = configurationEntry;
		if (!entry?.schedule || adding) return;
		adding = true;
		refusal = '';
		try {
			// Join the batch the operator reviewed. A concurrent window edit or a
			// replacement batch is refused instead of silently retargeting this
			// add to a batch the operator never saw.
			await entry.schedule(currentWindow, batch.revision, batch.batchId);
			await refreshScheduledBatch(serverId);
			toast.success('Unsaved configuration changes added to the scheduled batch');
		} catch (error) {
			// Show the authoritative window after a refusal; the stale local
			// copy must not keep offering the old schedule. The interceptor
			// owns the single toast, while Overview owns the inline copy.
			const message = inlineRpcMessage(error, 'Could not add the unsaved configuration changes');
			refusal = message;
			if (!wasRpcErrorToasted(error)) toast.error(message);
			await refreshScheduledBatch(serverId).catch(() => {});
		} finally {
			adding = false;
			focusTarget?.focus();
		}
	}

	async function saveSchedule(window: ScheduleWindowDraft) {
		refusal = '';
		try {
			await rescheduleScheduledBatch(serverId, window, batch.batchId, batch.revision);
			toast.success('Schedule updated');
		} catch (error) {
			// The edit dialog owns the inline refusal. The silent RPC leaves
			// this error untagged, so raise exactly one toast here; a tagged
			// interceptor failure must not be toasted a second time.
			const message = inlineRpcMessage(error, 'The schedule could not be updated');
			if (!wasRpcErrorToasted(error)) toast.error(message);
			throw new Error(message, { cause: error });
		}
	}
</script>

<!-- Stable focus target: the section can stay mounted while a confirmed
     delete closes the batch and removes every trigger button. The target is a
     skip-style control: clipped while idle, but a real on-screen 2px ring when
     focused, and focusing it scrolls it into view. -->
<span
	bind:this={focusAnchor}
	tabindex="-1"
	class="schedule-focus-anchor"
	data-schedule-focus-anchor="overview">Scheduled changes</span
>

{#if refusal}
	<p role="alert" class="scheduled-refusal" data-testid="scheduled-refusal">{refusal}</p>
{/if}

{#if batchError}
	<CarbonTile class="scheduled-error" data-testid="scheduled-error">
		<p role="alert" class="scheduled-error-copy">
			Could not read the scheduled changes. {batch.error}
		</p>
		<CarbonButton kind="secondary" size="sm" onclick={() => void loadScheduledBatch(serverId)}>
			Retry
		</CarbonButton>
	</CarbonTile>
{/if}

{#if active}
	<CarbonTile class="scheduled-changes" data-testid="scheduled-changes">
		<div class="scheduled-heading">
			<div class="min-w-0">
				<h3 class="flex items-center gap-2 text-base font-semibold text-foreground">
					<CalendarClock class="h-4 w-4 shrink-0 text-accent-text" aria-hidden="true" />
					Scheduled changes
				</h3>
				<p class="mt-1 text-xs text-muted-foreground">
					{items.length}
					{items.length === 1 ? 'change' : 'changes'} waiting. The live server is unchanged.
				</p>
			</div>
			<CarbonTag type="blue" size="sm">
				{legacyCron ? 'Legacy cron' : scheduleWindowLabel(currentWindow)}
			</CarbonTag>
		</div>

		<div class="window-line">
			<Clock3 class="h-4 w-4 shrink-0" aria-hidden="true" />
			<div class="min-w-0">
				<p class="font-medium">Apply window</p>
				{#if legacyCron}
					<p class="text-muted-foreground">
						This batch was recorded with an independent legacy cron trigger. Apply or delete it
						before changing the window or adding unsaved changes.
					</p>
				{:else}
					<p class="text-muted-foreground">
						{scheduleWindowLabel(currentWindow)}
						{#if currentWindow.choice === 'at_time' && currentWindow.applyAtUnix}
							· {utcDateTimeLabel(currentWindow.applyAtUnix)}
						{/if}
					</p>
					<p class="text-muted-foreground">
						{#if currentWindow.choice === 'idle'}
							A player joining resets the wait. A running server saves and restarts once.
						{:else if currentWindow.choice === 'at_time'}
							Published once at this time. A running server saves and restarts once.
						{:else}
							Applies with the next start or restart, including a scheduled or panel-boot start.
						{/if}
					</p>
				{/if}
			</div>
			{#if !legacyCron}
				<CarbonButton
					kind="secondary"
					size="sm"
					onclick={() => (editOpen = true)}
					disabled={batchBusy}
				>
					Edit schedule
				</CarbonButton>
			{/if}
		</div>

		<ul class="scheduled-list" aria-label="Changes in the scheduled batch">
			{#each items as item (item.id)}
				{@const Icon = kindIcons[item.kind] ?? FileText}
				<li>
					<span class="item-icon"><Icon size={16} strokeWidth={1.5} aria-hidden="true" /></span>
					<div class="min-w-0 flex-1">
						<div class="item-meta">
							<span>{kindLabels[item.kind] ?? item.kind ?? 'Change'}</span>
							{#if item.action}<span>{item.action}</span>{/if}
						</div>
						<p class="item-summary">{item.summary}</p>
					</div>
					<CarbonButton
						kind="ghost"
						size="sm"
						iconOnly
						class="text-destructive-text hover:bg-destructive/20"
						onclick={() => askDelete(item.id)}
						disabled={batchBusy}
						aria-label={`Delete scheduled change: ${item.summary}`}
						title={batchBusy ? 'Wait for the scheduled changes to load' : 'Delete scheduled change'}
					>
						<Trash2 class="h-3.5 w-3.5" aria-hidden="true" />
					</CarbonButton>
				</li>
			{/each}
		</ul>

		<div class="scheduled-actions">
			<CarbonButton kind="ghost" size="sm" onclick={() => askDelete('')} disabled={batchBusy}>
				Delete batch
			</CarbonButton>
			{#if configurationEntry?.isDirty()}
				<CarbonButton
					kind="primary"
					size="sm"
					onclick={() => void addUnsaved()}
					disabled={!canAddUnsaved || adding}
					title={legacyCron
						? 'Apply or delete the legacy cron change before adding unsaved edits'
						: canAddUnsaved
							? 'Add the unsaved configuration edits to this batch without applying them'
							: 'The unsaved configuration edits cannot join this batch right now'}
				>
					{#if adding}
						<Clock3 class="mr-1.5 h-3.5 w-3.5 animate-pulse" aria-hidden="true" />
					{:else}
						<Plus class="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
					{/if}
					Add unsaved changes
				</CarbonButton>
			{/if}
		</div>
	</CarbonTile>

	<!-- Reserve scroll room for the fixed floating save/undo bar. Without it
	     the bar's full-width mobile hit area covers the last action row, and a
	     pointer click on "Add unsaved changes" hits the bar instead. The bar
	     publishes its occupied height; the fallback only matters before the
	     measurement lands. -->
	<div class="scheduled-bar-clearance" aria-hidden="true"></div>

	<CarbonConfirm
		bind:open={deleteOpen}
		title={deleteTarget ? 'Delete scheduled change?' : 'Delete the scheduled batch?'}
		message={deleteTarget
			? 'This change is removed from the batch and will never apply. The live server is not touched.'
			: 'Every staged change in this batch is deleted and will never apply. The live server, files, and configuration are not touched.'}
		confirmLabel={deleteTarget ? 'Delete change' : 'Delete batch'}
		danger
		restoreFocusTo={focusTarget}
		onconfirm={confirmDelete}
		onclose={() => (deleteTarget = null)}
	/>

	<ScheduleChangesDialog
		bind:open={editOpen}
		mode="edit"
		itemCount={items.length}
		initial={currentWindow}
		restoreFocusTo={focusTarget}
		onsubmit={saveSchedule}
	/>
{/if}

<style>
	:global(.scheduled-changes) {
		display: grid;
		gap: 0;
		padding: 0;
		min-width: 0;
	}
	.scheduled-heading {
		display: flex;
		flex-wrap: wrap;
		align-items: start;
		justify-content: space-between;
		gap: 10px;
		padding: 16px;
		border-bottom: 1px solid var(--border);
	}
	.window-line {
		display: flex;
		flex-wrap: wrap;
		align-items: start;
		gap: 10px;
		padding: 14px 16px;
		background: var(--card);
		border-bottom: 1px solid var(--border);
		font-size: 0.75rem;
		line-height: 1.55;
	}
	.window-line > div {
		flex: 1 1 14rem;
	}
	.window-line p {
		margin: 0;
	}
	.window-line :global(button) {
		margin-left: auto;
	}
	.scheduled-list {
		list-style: none;
		margin: 0;
		padding: 0;
	}
	.scheduled-list li {
		display: flex;
		align-items: center;
		gap: 10px;
		padding: 12px 16px;
		border-bottom: 1px solid var(--border);
	}
	.item-icon {
		display: grid;
		place-items: center;
		width: 30px;
		height: 32px;
		flex: 0 0 auto;
		background: var(--card);
		color: var(--muted-foreground);
	}
	.item-meta {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		font: 9px/1.5 var(--carbon-font-mono);
		color: var(--muted-foreground);
		text-transform: uppercase;
	}
	.item-meta span + span::before {
		content: '·';
		margin-right: 8px;
	}
	.item-summary {
		margin: 2px 0 0;
		font-size: 0.8125rem;
		line-height: 1.5;
		overflow-wrap: anywhere;
	}
	.scheduled-actions {
		display: flex;
		flex-wrap: wrap;
		justify-content: space-between;
		gap: 8px;
		padding: 12px 16px;
	}
	:global(.scheduled-error) {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		justify-content: space-between;
		gap: 10px;
		padding: 14px 16px;
		border-left: 2px solid var(--destructive);
	}
	.scheduled-error-copy {
		margin: 0;
		min-width: 0;
		overflow-wrap: anywhere;
		font-size: 0.8125rem;
		color: var(--destructive-text);
	}
	.scheduled-refusal {
		margin: 0;
		padding: 10px 16px;
		border-left: 2px solid var(--destructive);
		background: var(--destructive-muted, var(--card));
		color: var(--destructive-text);
		font-size: 0.8125rem;
		overflow-wrap: anywhere;
	}
	.scheduled-bar-clearance {
		display: none;
	}
	:global(html[data-carbon-floating-bar-visible] .scheduled-bar-clearance) {
		display: block;
		height: calc(var(--carbon-floating-bar-clearance, 5rem) + 1rem);
	}
	:global(.schedule-focus-anchor) {
		position: fixed;
		/* Clear the 48px fixed app header. The focus outline is 2px wide with a
		   2px offset, so the box starts 8px below the header to keep the whole
		   ring visible at both viewport widths. */
		top: 3.5rem;
		left: 0.5rem;
		z-index: 60;
		width: 1px;
		height: 1px;
		padding: 0;
		margin: 0;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
		border: 0;
		pointer-events: none;
	}
	:global(.schedule-focus-anchor:focus),
	:global(.schedule-focus-anchor:focus-visible) {
		width: auto;
		height: auto;
		min-width: 1px;
		min-height: 1.5rem;
		padding: 0.125rem 0.375rem;
		overflow: visible;
		clip-path: none;
		white-space: nowrap;
		border: 1px solid var(--border);
		background: var(--card);
		color: var(--foreground);
		font-size: 0.75rem;
		outline: 2px solid;
		outline-color: var(--ring, currentColor);
		outline-offset: 2px;
	}
	/* The app sidebar is fixed over the left edge from the same 48rem (md)
	   breakpoint. Keep the focused anchor in the content area so the sidebar
	   cannot paint over its ring, even when it forms its own stacking context. */
	@media (min-width: 48rem) {
		:global(.schedule-focus-anchor) {
			left: calc(16rem + 0.5rem);
		}
	}
	@media (max-width: 30rem) {
		.window-line :global(button) {
			margin-left: 0;
			width: 100%;
			justify-content: center;
		}
		.scheduled-actions :global(button) {
			flex: 1 1 100%;
		}
	}
</style>
