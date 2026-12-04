// SPDX-License-Identifier: MPL-2.0

import test from 'node:test';
import assert from 'node:assert/strict';
import { create } from '@bufbuild/protobuf';
import { ServerStatus } from '$lib/proto/carbonpanel/v1/common_pb';
import { UpdateServerRequestSchema } from '$lib/proto/carbonpanel/v1/server_pb';
import { snapshotServerForm } from '$lib/components/server-settings-snapshot';
import {
	SCHEDULABLE_RUNTIME_FIELDS,
	SERVER_EDIT_FIELD_RULES,
	applyImmediateSaveToBaseline,
	buildImmediatePatch,
	buildServerScheduleIntent,
	isCachedStopped,
	modLoaderTakesVersion,
	planServerEdit,
	serverScheduleIntentError,
	validateServerMemoryMb,
	type ServerEditField
} from './server-edit-intent';

function baseForm() {
	return create(UpdateServerRequestSchema, {
		id: 'srv-1',
		name: 'alpha',
		description: 'a server',
		port: 25565,
		maxPlayers: 20,
		memory: 4096,
		modLoader: 'fabric',
		mcVersion: '1.21.1',
		loaderVersion: '0.16.5',
		dockerImage: 'image:one',
		autoStart: true,
		detached: false,
		tpsCommand: '',
		autoHibernate: false,
		idleTimeoutMinutes: 0,
		autoDeepSleep: false,
		deepSleepTimeoutMinutes: 0
	});
}

const stopped = { cachedStopped: true };
const active = { cachedStopped: false };

test('only the cached STOPPED status selects the stopped plan', () => {
	assert.equal(isCachedStopped(ServerStatus.STOPPED, ServerStatus.STOPPED), true);
	for (const status of [
		ServerStatus.UNSPECIFIED,
		ServerStatus.RUNNING,
		ServerStatus.PAUSED,
		ServerStatus.DEEPSLEEP,
		ServerStatus.STOPPING,
		ServerStatus.RESTARTING,
		ServerStatus.ERROR
	] as const) {
		assert.equal(
			isCachedStopped(status, ServerStatus.STOPPED),
			false,
			`status ${ServerStatus[status]} is not a cached stop`
		);
	}
});

test('a stale cached STOPPED still selects the stopped plan; the backend re-checks admission', () => {
	const baseline = baseForm();
	const form = snapshotServerForm(baseline);
	form.memory = 8192;

	// The UI cannot prove a stop from the cached enum. It keeps the historical
	// whole-form path, and OSS-510's authoritative admission refuses the write
	// if the owning node reports anything but stopped.
	const plan = planServerEdit(form, baseline, { cachedStopped: true });

	assert.equal(plan.cachedStopped, true);
	assert.deepEqual(plan.immediate, ['memory']);
	assert.deepEqual(plan.blocked, []);
	assert.equal(plan.canSchedule, false);
	assert.equal(plan.nextRestartOnly, false, 'a cached stop has no typed schedule window');
});

test('loaders that take a build pin are the only ones that keep Loader Version', () => {
	for (const loader of ['neoforge', 'forge', 'fabric', 'quilt']) {
		assert.equal(modLoaderTakesVersion(loader), true, loader);
	}
	for (const loader of ['vanilla', 'paper', 'spigot', 'bukkit', 'purpur', '']) {
		assert.equal(modLoaderTakesVersion(loader), false, loader);
	}
});

test('the explicit runtime inputs are schedulable; ports and overrides are not', () => {
	for (const field of SCHEDULABLE_RUNTIME_FIELDS) {
		assert.equal(SERVER_EDIT_FIELD_RULES[field].effect, 'runtime', field);
		assert.equal(SERVER_EDIT_FIELD_RULES[field].schedulable, true, field);
	}
	assert.equal(SERVER_EDIT_FIELD_RULES.memory.schedulable, true, 'memory joins the typed patch');
	for (const field of ['port', 'maxPlayers', 'additionalPorts', 'dockerOverrides']) {
		assert.equal(SERVER_EDIT_FIELD_RULES[field as ServerEditField].effect, 'stopped-only', field);
		assert.equal(SERVER_EDIT_FIELD_RULES[field as ServerEditField].schedulable, false, field);
	}
	assert.equal(
		SERVER_EDIT_FIELD_RULES.name.schedulable,
		true,
		'the reported rename can be scheduled'
	);
	assert.equal(SERVER_EDIT_FIELD_RULES.description.schedulable, false);
	for (const field of [
		'autoStart',
		'detached',
		'tpsCommand',
		'autoHibernate',
		'idleTimeoutMinutes',
		'autoDeepSleep',
		'deepSleepTimeoutMinutes'
	] as const) {
		assert.equal(SERVER_EDIT_FIELD_RULES[field].effect, 'metadata', field);
	}
});

test('stopped keeps the whole historical form save', () => {
	const baseline = baseForm();
	const form = snapshotServerForm(baseline);
	form.name = 'renamed';
	form.memory = 8192;
	form.mcVersion = '1.20.6';

	const plan = planServerEdit(form, baseline, stopped);

	assert.equal(plan.cachedStopped, true);
	assert.deepEqual(plan.immediate, ['name', 'memory', 'mcVersion']);
	assert.deepEqual(plan.schedulable, []);
	assert.deepEqual(plan.blocked, []);
	assert.deepEqual(plan.leftovers, []);
	assert.equal(plan.canSaveImmediately, true);
	assert.equal(plan.canSchedule, false);
	assert.equal(plan.nextRestartOnly, false);
});

test('active runtime-only edits have no immediate or blocked path, only a schedule', () => {
	const baseline = baseForm();
	const form = snapshotServerForm(baseline);
	form.mcVersion = '1.20.6';
	form.loaderVersion = '0.16.4';

	const plan = planServerEdit(form, baseline, active);

	assert.deepEqual(plan.immediate, []);
	assert.deepEqual(plan.schedulable, ['mcVersion', 'loaderVersion']);
	assert.deepEqual(plan.blocked, []);
	assert.equal(plan.canSaveImmediately, false, 'no Apply now path for a stop-only edit');
	assert.equal(plan.canSchedule, true);
	assert.equal(plan.nextRestartOnly, true);
	assert.equal(plan.includesRuntime, true);
});

test('active mixed drafts save only safe metadata and keep the other draft', () => {
	const baseline = baseForm();
	const form = snapshotServerForm(baseline);
	form.name = 'renamed';
	form.description = 'edited';
	form.memory = 8192;
	form.mcVersion = '1.20.6';

	const plan = planServerEdit(form, baseline, active);

	assert.deepEqual(plan.immediate, ['name', 'description']);
	assert.deepEqual(plan.schedulable, ['name', 'memory', 'mcVersion']);
	assert.deepEqual(plan.blocked, []);
	assert.deepEqual(plan.leftovers, ['memory', 'mcVersion']);
	assert.equal(plan.canSaveImmediately, true);
	assert.equal(plan.includesRuntime, true);
	assert.equal(plan.nextRestartOnly, true);
});

test('active name-only edits save immediately or join the typed Next restart schedule', () => {
	const baseline = baseForm();
	const form = snapshotServerForm(baseline);
	form.name = 'renamed';

	const plan = planServerEdit(form, baseline, active);

	assert.deepEqual(plan.immediate, ['name']);
	assert.deepEqual(plan.schedulable, ['name']);
	assert.deepEqual(plan.blocked, []);
	assert.equal(plan.canSaveImmediately, true);
	assert.equal(plan.canSchedule, true);
	assert.equal(plan.includesRuntime, false, 'a name-only schedule never asks for a recreation');
	assert.equal(
		plan.nextRestartOnly,
		true,
		'name travels through the typed patch, whose only window is Next restart'
	);
});

test('the immediate patch sends no unchanged positive max-players or runtime keys', () => {
	const baseline = baseForm();
	const form = snapshotServerForm(baseline);
	form.name = 'renamed';
	form.autoHibernate = true;
	form.idleTimeoutMinutes = 15;
	form.mcVersion = '1.20.6';
	form.memory = 8192;

	const plan = planServerEdit(form, baseline, active);
	const patch = buildImmediatePatch(form, plan);

	assert.equal(patch.id, 'srv-1');
	assert.equal(patch.name, 'renamed');
	assert.equal(patch.maxPlayers, 0, 'an unchanged positive max-players must not recreate');
	assert.equal(patch.memory, 0);
	assert.equal(patch.port, undefined);
	assert.equal(patch.mcVersion, '');
	assert.equal(patch.loaderVersion, undefined);
	assert.equal(patch.modLoader, '');
	assert.equal(patch.dockerImage, '');
	assert.equal(patch.additionalPorts.length, 0);
	assert.equal(patch.autoHibernate, true);
	assert.equal(patch.idleTimeoutMinutes, 15);
});

test('the typed schedule intent carries presence and original values', () => {
	const baseline = baseForm();
	const form = snapshotServerForm(baseline);
	form.name = 'renamed';
	form.mcVersion = '1.20.6';
	form.loaderVersion = ''; // deliberate pin clear, not "not supplied"

	const plan = planServerEdit(form, baseline, active);
	const intent = buildServerScheduleIntent(form, baseline, plan);

	assert.equal(intent.serverId, 'srv-1');
	assert.equal(intent.includesName, true);
	assert.equal(intent.includesRuntime, true);
	assert.deepEqual(
		intent.changes.map((change) => change.field),
		['name', 'mcVersion', 'loaderVersion']
	);
	const pin = intent.changes.find((change) => change.field === 'loaderVersion');
	assert.deepEqual(pin, {
		field: 'loaderVersion',
		label: 'Loader Version',
		value: '',
		original: '0.16.5'
	});
});

test('a fabric pin switched to vanilla carries an explicit empty loader version', () => {
	const baseline = baseForm();
	const form = snapshotServerForm(baseline);
	form.modLoader = 'vanilla';
	// The component clears the hidden pin when the destination loader takes no
	// version; without this the intent would omit the clear and OSS-510 refuses.
	form.loaderVersion = '';

	const plan = planServerEdit(form, baseline, active);
	const intent = buildServerScheduleIntent(form, baseline, plan);

	assert.deepEqual(
		intent.changes.map((change) => change.field),
		['modLoader', 'loaderVersion']
	);
	assert.equal(
		intent.changes.find((change) => change.field === 'loaderVersion')?.value,
		'',
		'the clear is an explicit empty value, not an absent field'
	);
	assert.equal(
		serverScheduleIntentError(intent),
		'',
		'a deliberate pin clear is not an invalid name'
	);
});

test('a whitespace-only name is refused before scheduling', () => {
	const baseline = baseForm();
	const form = snapshotServerForm(baseline);
	form.name = '   ';

	const plan = planServerEdit(form, baseline, active);
	const intent = buildServerScheduleIntent(form, baseline, plan);

	assert.equal(serverScheduleIntentError(intent), 'Enter a server name before scheduling.');
});

test('memory validation accepts only positive whole int32 megabytes', () => {
	for (const raw of [1, 2048, 2147483647, '1', ' 2045 ', '2147483647']) {
		assert.deepEqual(
			validateServerMemoryMb(raw),
			{ value: typeof raw === 'number' ? raw : Number(raw.trim()), error: '' },
			`${String(raw)} is admissible`
		);
	}

	for (const raw of [
		'',
		'   ',
		'0',
		'-1',
		'+1',
		'1.5',
		'1e3',
		'2147483648',
		'9007199254740993',
		'abc',
		null,
		undefined,
		NaN,
		1.5,
		-1,
		2147483648
	]) {
		const result = validateServerMemoryMb(raw);
		assert.equal(result.value, null, `${String(raw)} is refused`);
		assert.equal(
			result.error,
			'Enter a whole-number Memory (MB) value from 1 to 2147483647 before scheduling.'
		);
	}
});

test('memory schedules the exact MB value and refuses any non-int32 draft', () => {
	const baseline = baseForm();
	const form = snapshotServerForm(baseline);
	form.memory = 2045;

	const plan = planServerEdit(form, baseline, active);
	const intent = buildServerScheduleIntent(form, baseline, plan);

	assert.deepEqual(intent.changes, [
		{ field: 'memory', label: 'Memory', value: '2045', original: '4096' }
	]);
	assert.equal(serverScheduleIntentError(intent), '');

	for (const invalidValue of [0, -1, 1.5, 2147483648, Number.NaN]) {
		form.memory = invalidValue;
		const invalidPlan = planServerEdit(form, baseline, active);
		const invalid = buildServerScheduleIntent(form, baseline, invalidPlan);
		assert.equal(
			serverScheduleIntentError(invalid),
			'Enter a whole-number Memory (MB) value from 1 to 2147483647 before scheduling.',
			`${String(invalidValue)} is refused`
		);
	}
});

test('an immediate save re-baselines only the sent fields', () => {
	const baseline = baseForm();
	const form = snapshotServerForm(baseline);
	form.name = 'renamed';
	form.memory = 8192;
	const plan = planServerEdit(form, baseline, active);
	const sent = snapshotServerForm(form);

	const next = applyImmediateSaveToBaseline(baseline, sent, plan.immediate);

	assert.equal(next.name, 'renamed');
	assert.equal(next.memory, 4096, 'the unsent runtime draft stays dirty');
	assert.equal(next.mcVersion, '1.21.1');
});
