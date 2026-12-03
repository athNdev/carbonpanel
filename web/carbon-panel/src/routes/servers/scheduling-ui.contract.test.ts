// SPDX-License-Identifier: MPL-2.0
// Contract checks around the route-level scheduling DOM journey: the dialog
// uses Carbon's modal focus model and theme tokens, the narrow layout stacks,
// and the configuration screen no longer owns an inline batch block.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (path: string): string =>
	readFileSync(new URL(path, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

const dialog = read('../../lib/components/ScheduleChangesDialog.svelte');
const overview = read('../../lib/components/server-ui/ScheduledChanges.svelte');
const bar = read('../../lib/components/carbon/CarbonFloatingActionBar.svelte');
const configuration = read('../../lib/components/server-configuration.svelte');
const route = read('./[id]/+page.svelte');

test('the schedule dialog is a Carbon modal with one labelled decision', () => {
	assert.match(dialog, /<CarbonModal/);
	assert.match(dialog, /title=\{mode === 'edit' \? 'Edit schedule' : 'Schedule changes'\}/);
	assert.match(dialog, /<fieldset>/);
	assert.match(dialog, /<legend>When should these changes apply\?<\/legend>/);
	assert.match(dialog, /role="radiogroup"/);
	for (const label of ['Next restart', 'When empty', 'Pick a time']) {
		assert.ok(dialog.includes(label), `${label} is an offered window`);
	}
	assert.match(dialog, /type="datetime-local"/);
	assert.match(dialog, /type="datetime-local"[\s\S]*?placeholder="Choose a time"/);
	assert.match(dialog, /Saved as UTC/);
	assert.match(dialog, /role="alert"/);
	assert.match(dialog, /role="status"|aria-live="polite"/);
	assert.doesNotMatch(dialog, /skip while running|idle fallback|cron/i);
});

test('both themes use Carbon tokens rather than fixed colors', () => {
	for (const [name, source] of [
		['dialog', dialog],
		['overview', overview],
		['bar', bar]
	] as const) {
		assert.ok(source.includes('var(--card)') || source.includes('bg-card'), name);
		assert.ok(source.includes('accent-text'), name);
		assert.ok(source.includes('var(--border)') || source.includes('border-border'), name);
		assert.doesNotMatch(source, /#[0-9a-fA-F]{3,8}\b/, `${name} must not hard-code a theme color`);
	}
});

test('narrow layouts stack the dialog and Overview without horizontal overflow', () => {
	assert.match(dialog, /@media \(max-width: 30rem\)/);
	assert.match(dialog, /\.dialog-footer :global\(button\) \{[\s\S]*?flex: 1 1 100%/);
	assert.match(overview, /@media \(max-width: 30rem\)/);
	assert.match(overview, /flex-wrap: wrap/);
	assert.match(overview, /min-width: 0/);
	assert.match(overview, /overflow-wrap: anywhere/);
});

test('focus anchors sit below the fixed 48px header with a visible 2px ring', () => {
	for (const [name, source] of [
		['overview', overview],
		['bar', bar]
	] as const) {
		const idle = /:global\(\.schedule-focus-anchor\)\s*\{([^}]*)\}/.exec(source)?.[1] ?? '';
		const focused =
			/:global\(\.schedule-focus-anchor:focus\),\s*:global\(\.schedule-focus-anchor:focus-visible\)\s*\{([^}]*)\}/.exec(
				source
			)?.[1] ?? '';
		assert.match(idle, /position:\s*fixed/, `${name} anchor stays out of flow`);
		assert.match(idle, /top:\s*3\.5rem/, `${name} anchor clears the 48px header`);
		assert.match(idle, /pointer-events:\s*none/, `${name} anchor cannot intercept clicks`);
		assert.match(focused, /clip-path:\s*none/, `${name} focused anchor is not clipped`);
		assert.match(focused, /outline:\s*2px solid/, `${name} focused anchor draws a 2px ring`);
	}
});

test('the Overview focus anchor clears the fixed 256px desktop sidebar', () => {
	const idle = /:global\(\.schedule-focus-anchor\)\s*\{([^}]*)\}/.exec(overview)?.[1] ?? '';
	const desktop =
		/@media \(min-width: 48rem\)\s*\{[\s\S]*?:global\(\.schedule-focus-anchor\)\s*\{([^}]*)\}/.exec(
			overview
		)?.[1] ?? '';
	assert.match(idle, /left:\s*0\.5rem/, 'below the breakpoint the anchor stays below the header');
	assert.match(
		desktop,
		/left:\s*calc\(16rem \+ 0\.5rem\)/,
		'from md the anchor starts just right of the fixed 256px sidebar'
	);
});

test('Overview reserves dynamic scroll room for the floating bar', () => {
	assert.match(overview, /class="scheduled-bar-clearance"/);
	assert.match(overview, /<\/CarbonTile>[\s\S]*?class="scheduled-bar-clearance"/);
	const idle = /\.scheduled-bar-clearance\s*\{([^}]*)\}/.exec(overview)?.[1] ?? '';
	const visible =
		/:global\(html\[data-carbon-floating-bar-visible\] \.scheduled-bar-clearance\)\s*\{([^}]*)\}/.exec(
			overview
		)?.[1] ?? '';
	assert.match(idle, /display:\s*none/, 'the spacer collapses while the bar is absent');
	assert.match(visible, /display:\s*block/, 'the spacer appears while the bar is mounted');
	assert.match(
		visible,
		/height:\s*calc\(var\(--carbon-floating-bar-clearance, 5rem\) \+ 1rem\)/,
		'the spacer tracks the measured bar height plus a gap'
	);
});

test('configuration has no inline staged batch or scheduling entry, and Overview owns review actions', () => {
	assert.doesNotMatch(configuration, /<UpdateBatch/);
	assert.doesNotMatch(configuration, /Apply window/);
	assert.doesNotMatch(configuration, /Staged changes/);
	assert.doesNotMatch(
		configuration,
		/<ScheduleChangesDialog|Schedule changes/,
		'scheduling lives only in the Unsaved changes dialog'
	);
	assert.match(route, /<ScheduledChanges serverId=\{server\.id\} \/>/);
	assert.match(overview, /Edit schedule/);
	assert.match(overview, /Add unsaved changes/);
	assert.match(overview, /Delete scheduled change:/);
	assert.match(overview, /Delete batch/);
	assert.match(overview, /<CarbonConfirm/);
	assert.match(overview, /Legacy cron/);
	assert.match(overview, /legacyCron/);
});

test('the floating bar offers scheduling only after a settled, closed batch read', () => {
	assert.match(
		bar,
		/const batchLoaded = \$derived\(batch\.serverId === serverId && batch\.loaded\)/
	);
	assert.match(
		bar,
		/const batchLoading = \$derived\(batch\.serverId === serverId && batch\.loading\)/
	);
	assert.match(bar, /const batchError = \$derived\(batchLoaded && !!batch\.error\)/);
	assert.match(
		bar,
		/batchLoaded && !batchLoading && !batchError && !pendingBatch && schedulable\.length > 0/
	);
	assert.match(bar, /Schedule changes/);
	assert.match(bar, /Could not read scheduled changes/);
	assert.match(bar, /Retry/);
	assert.match(bar, /pendingBatch[\s\S]*?'Discard all'[\s\S]*?: 'Discard'/);
	assert.match(bar, /'Apply all now'/);
	assert.match(bar, /\?\s*'Undo all'/);
	assert.match(
		bar,
		/<ScheduleChangesDialog[\s\S]*?bind:open=\{scheduleOpen\}[\s\S]*?restoreFocusTo=\{focusTarget\}[\s\S]*?onsubmit=\{scheduleAll\}/
	);
	assert.match(
		bar,
		/dirtyList\.filter\(\(entry\) => entry\.schedule && entry\.scheduleReady\?\.\(\) !== false\)/
	);
	assert.match(bar, /await refreshScheduledBatch\(serverId\)[\s\S]*?if \(reviewed\.open\)/);
	assert.match(bar, /entry\.schedule!\(window, reviewed\.revision, reviewed\.batchId/);
});

test('Overview locks its batch actions while a replacement read is in flight', () => {
	assert.match(
		overview,
		/let batchLoading = \$derived\(batch\.serverId === serverId && batch\.loading\)/
	);
	assert.match(overview, /let batchBusy = \$derived\(batchLoading \|\| batchError\)/);
	assert.match(overview, /canAddUnsaved[\s\S]*?!batchBusy/);
	assert.match(
		overview,
		/onclick=\{\(\) => \(editOpen = true\)\}[\s\S]{0,80}disabled=\{batchBusy\}/
	);
	assert.match(
		overview,
		/onclick=\{\(\) => askDelete\(item\.id\)\}[\s\S]{0,80}disabled=\{batchBusy\}/
	);
	assert.match(overview, /onclick=\{\(\) => askDelete\(''\)\}[\s\S]{0,80}disabled=\{batchBusy\}/);
});
