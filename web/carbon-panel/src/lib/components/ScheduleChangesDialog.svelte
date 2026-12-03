<!--
SPDX-License-Identifier: MPL-2.0
This Source Code Form is subject to the terms of the Mozilla Public
License, v. 2.0. If a copy of the MPL was not distributed with this
file, You can obtain one at https://mozilla.org/MPL/2.0/.
-->

<script lang="ts">
	import { CarbonButton, CarbonModal, CarbonTag } from '$lib/components/carbon';
	import { inlineRpcMessage } from '$lib/api/rpc-error';
	import {
		DEFAULT_IDLE_MINUTES,
		localDateTimeValue,
		scheduleWindowLabel,
		unixFromLocalInput,
		utcDateTimeLabel,
		type ScheduleChoice,
		type ScheduleWindowDraft
	} from '$lib/features/servers/schedule-window';
	import { CalendarClock, Clock3, Info, Loader2, Moon, RotateCcw } from '@lucide/svelte';

	interface Props {
		open?: boolean;
		mode?: 'schedule' | 'edit';
		/** Number of existing items; copy names the reviewed batch for edits. */
		itemCount?: number;
		/** Initial choice when editing an open batch. */
		initial?: ScheduleWindowDraft;
		/** Stable element to regain focus after success or cancel. */
		restoreFocusTo?: HTMLElement | null;
		onsubmit: (window: ScheduleWindowDraft) => Promise<void>;
		onclose?: () => void;
	}

	let {
		open = $bindable(false),
		mode = 'schedule',
		itemCount = 0,
		initial,
		restoreFocusTo = null,
		onsubmit,
		onclose
	}: Props = $props();

	const prefix = $props.id();
	let choice = $state<ScheduleChoice>('next_restart');
	let applyAtLocal = $state('');
	let idleMinutes = $state(DEFAULT_IDLE_MINUTES);
	let submitting = $state(false);
	let errorMessage = $state('');
	let wasOpen = false;

	function reset() {
		const next = initial;
		choice = next?.choice ?? 'next_restart';
		applyAtLocal = next?.choice === 'at_time' ? localDateTimeValue(next.applyAtUnix) : '';
		idleMinutes =
			next?.choice === 'idle' && next.idleMinutes > 0 ? next.idleMinutes : DEFAULT_IDLE_MINUTES;
		errorMessage = '';
		submitting = false;
	}

	$effect(() => {
		if (open && !wasOpen) reset();
		wasOpen = open;
	});

	let applyAtUnix = $derived(unixFromLocalInput(applyAtLocal));
	let draft = $derived<ScheduleWindowDraft>({
		choice,
		applyAtUnix: choice === 'at_time' ? applyAtUnix : 0,
		idleMinutes: choice === 'idle' ? Math.max(1, Math.floor(idleMinutes || 1)) : 0
	});
	let summary = $derived(scheduleWindowLabel(draft));

	function close() {
		if (submitting) return;
		open = false;
		onclose?.();
	}

	async function submit() {
		if (submitting) return;
		errorMessage = '';
		if (choice === 'at_time') {
			if (!applyAtLocal || applyAtUnix === 0) {
				errorMessage = 'Choose the local date and time for this schedule.';
				return;
			}
			if (applyAtUnix <= Math.floor(Date.now() / 1000)) {
				errorMessage = 'Choose a time in the future. A past time would publish immediately.';
				return;
			}
		}
		if (choice === 'idle' && (!Number.isFinite(idleMinutes) || idleMinutes < 1)) {
			errorMessage = 'Idle minutes must be at least 1.';
			return;
		}
		submitting = true;
		try {
			await onsubmit(draft);
			open = false;
		} catch (error) {
			errorMessage = inlineRpcMessage(error, 'The schedule could not be saved.');
		} finally {
			submitting = false;
		}
	}
</script>

<CarbonModal
	bind:open
	title={mode === 'edit' ? 'Edit schedule' : 'Schedule changes'}
	description={mode === 'edit'
		? `Change when the ${itemCount === 1 ? 'staged change' : `${itemCount} staged changes`} apply. The changes stay staged.`
		: 'Choose when the unsaved configuration changes apply. Nothing is written to the live server yet.'}
	size="lg"
	{restoreFocusTo}
	onclose={close}
>
	<div class="schedule-dialog">
		<form
			onsubmit={(event) => {
				event.preventDefault();
				void submit();
			}}
		>
			<fieldset>
				<legend>When should these changes apply?</legend>
				<div class="schedule-choices" role="radiogroup" aria-label="Apply window">
					<label class:selected={choice === 'next_restart'}>
						<input
							type="radio"
							name={`${prefix}-window`}
							value="next_restart"
							bind:group={choice}
						/>
						<span class="choice-icon" aria-hidden="true"><RotateCcw size={16} /></span>
						<span class="choice-copy">
							<strong>Next restart</strong>
							<span>The batch waits for the next start or restart.</span>
						</span>
					</label>
					<label class:selected={choice === 'idle'}>
						<input type="radio" name={`${prefix}-window`} value="idle" bind:group={choice} />
						<span class="choice-icon" aria-hidden="true"><Moon size={16} /></span>
						<span class="choice-copy">
							<strong>When empty</strong>
							<span>Wait until nobody has been online for a while.</span>
						</span>
					</label>
					<label class:selected={choice === 'at_time'}>
						<input type="radio" name={`${prefix}-window`} value="at_time" bind:group={choice} />
						<span class="choice-icon" aria-hidden="true"><CalendarClock size={16} /></span>
						<span class="choice-copy">
							<strong>Pick a time</strong>
							<span>Publish once at a local date and time.</span>
						</span>
					</label>
				</div>
			</fieldset>

			{#if choice === 'at_time'}
				<label class="schedule-field" for={`${prefix}-apply-at`}>
					<span>Local date and time</span>
					<input
						id={`${prefix}-apply-at`}
						type="datetime-local"
						placeholder="Choose a time"
						bind:value={applyAtLocal}
						required
					/>
					<span class="field-help">
						Saved as UTC{applyAtUnix ? ` · ${utcDateTimeLabel(applyAtUnix)}` : ''}. The panel's
						timezone is used for this picker.
					</span>
				</label>
			{:else if choice === 'idle'}
				<label class="schedule-field" for={`${prefix}-idle`}>
					<span>Minutes with nobody online</span>
					<input
						id={`${prefix}-idle`}
						type="number"
						min="1"
						step="1"
						bind:value={idleMinutes}
						required
					/>
					<span class="field-help">A player joining resets the wait.</span>
				</label>
			{/if}

			<div class="schedule-summary" aria-live="polite">
				<Clock3 size={15} aria-hidden="true" />
				<span>{summary}</span>
				<CarbonTag type="blue" size="sm">not yet applied</CarbonTag>
			</div>

			<details class="schedule-consequences">
				<summary><Info size={14} aria-hidden="true" /> What happens when this runs?</summary>
				<p>
					Staging leaves the live configuration, files, and server state unchanged. At the window, a
					running server saves and restarts once. A stopped or deep-sleeping server stays stopped.
					If publishing fails, the previous configuration and files are restored and the batch stays
					staged for review.
				</p>
				{#if choice === 'idle'}
					<p>The idle clock starts after the last player leaves and is cleared by a join.</p>
				{:else if choice === 'at_time'}
					<p>
						If the panel is down at the chosen time, the batch publishes at the next scheduler tick
						after startup.
					</p>
				{:else}
					<p>
						The next start or restart commits this batch, including a scheduled or panel-boot start.
						It stays staged until then.
					</p>
				{/if}
			</details>

			{#if errorMessage}
				<p class="schedule-error" role="alert">{errorMessage}</p>
			{/if}
		</form>
	</div>

	{#snippet footer()}
		<div class="dialog-footer">
			<CarbonButton kind="secondary" size="lg" class="flex-1" onclick={close} disabled={submitting}>
				Cancel
			</CarbonButton>
			<CarbonButton
				kind="primary"
				size="lg"
				class="flex-1"
				onclick={() => void submit()}
				disabled={submitting}
			>
				{#if submitting}
					<Loader2 class="mr-1.5 h-4 w-4 animate-spin" aria-hidden="true" />
				{/if}
				{mode === 'edit' ? 'Save schedule' : 'Schedule changes'}
			</CarbonButton>
		</div>
	{/snippet}
</CarbonModal>

<style>
	.schedule-dialog {
		min-width: 0;
	}
	form {
		display: grid;
		gap: 18px;
	}
	fieldset {
		margin: 0;
		padding: 0;
		border: 0;
		min-width: 0;
	}
	legend {
		padding: 0;
		margin-bottom: 10px;
		font-size: 0.8125rem;
		font-weight: 600;
		color: var(--foreground);
	}
	.schedule-choices {
		display: grid;
		gap: 6px;
	}
	.schedule-choices label {
		position: relative;
		display: grid;
		grid-template-columns: auto minmax(0, 1fr);
		align-items: start;
		gap: 10px;
		padding: 12px;
		cursor: pointer;
		border: 1px solid var(--border);
		background: var(--background);
		color: var(--muted-foreground);
	}
	.schedule-choices label.selected {
		border-color: var(--accent-text);
		box-shadow: inset 3px 0 var(--accent-text);
		background: var(--card);
		color: var(--foreground);
	}
	.schedule-choices input {
		position: absolute;
		width: 1px;
		height: 1px;
		opacity: 0;
	}
	.schedule-choices label:has(input:focus-visible) {
		outline: 2px solid var(--ring);
		outline-offset: 2px;
	}
	.choice-icon {
		display: grid;
		place-items: center;
		width: 28px;
		height: 28px;
		background: var(--field-surface);
		color: var(--accent-text);
	}
	.choice-copy {
		display: grid;
		gap: 2px;
		min-width: 0;
	}
	.choice-copy strong {
		font-size: 0.875rem;
		font-weight: 500;
	}
	.choice-copy span {
		font-size: 0.75rem;
		line-height: 1.5;
		overflow-wrap: anywhere;
	}
	.schedule-field {
		display: grid;
		gap: 6px;
		font-size: 0.8125rem;
		color: var(--foreground);
	}
	.schedule-field input {
		width: 100%;
		min-width: 0;
		height: var(--carbon-control-md);
		padding: 0 10px;
		border-radius: 0;
		background: var(--field-surface);
		color: var(--foreground);
		color-scheme: inherit;
	}
	.schedule-field input[type='number'] {
		max-width: 10rem;
	}
	.field-help {
		font-size: 0.75rem;
		line-height: 1.5;
		color: var(--muted-foreground);
	}
	.schedule-summary {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		padding: 10px 12px;
		background: var(--card);
		border-left: 2px solid var(--accent-text);
		font-size: 0.8125rem;
		color: var(--foreground);
	}
	.schedule-summary span:first-of-type {
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.schedule-consequences {
		font-size: 0.75rem;
		line-height: 1.6;
		color: var(--muted-foreground);
	}
	.schedule-consequences summary {
		display: flex;
		align-items: center;
		gap: 6px;
		cursor: pointer;
		color: var(--foreground);
	}
	.schedule-consequences p {
		margin: 8px 0 0;
	}
	.schedule-error {
		margin: 0;
		padding: 10px 12px;
		border-left: 2px solid var(--destructive);
		background: var(--destructive-muted, var(--card));
		color: var(--destructive-text);
		font-size: 0.8125rem;
	}
	.dialog-footer {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		padding: 12px;
	}
	@media (max-width: 30rem) {
		.schedule-choices label {
			padding: 10px;
		}
		.dialog-footer :global(button) {
			flex: 1 1 100%;
		}
	}
</style>
