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
	isConfirmedStopped,
	planServerEdit,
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

const stopped = { confirmedStopped: true };
const active = { confirmedStopped: false };

test('only a confirmed stopped status selects the stopped plan', () => {
	assert.equal(isConfirmedStopped(ServerStatus.STOPPED, ServerStatus.STOPPED), true);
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
			isConfirmedStopped(status, ServerStatus.STOPPED),
			false,
			`status ${ServerStatus[status]} is not a confirmed stop`
		);
	}
});

test('the four explicit runtime inputs are schedulable; ports/memory/overrides are not', () => {
	for (const field of SCHEDULABLE_RUNTIME_FIELDS) {
		assert.equal(SERVER_EDIT_FIELD_RULES[field].effect, 'runtime', field);
		assert.equal(SERVER_EDIT_FIELD_RULES[field].schedulable, true, field);
	}
	for (const field of ['port', 'maxPlayers', 'memory', 'additionalPorts', 'dockerOverrides']) {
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

	assert.equal(plan.confirmedStopped, true);
	assert.deepEqual(plan.immediate, ['name', 'memory', 'mcVersion']);
	assert.deepEqual(plan.schedulable, []);
	assert.deepEqual(plan.blocked, []);
	assert.deepEqual(plan.leftovers, []);
	assert.equal(plan.canSaveImmediately, true);
	assert.equal(plan.canSchedule, false);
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
	assert.deepEqual(plan.schedulable, ['name', 'mcVersion']);
	assert.deepEqual(plan.blocked, ['memory']);
	assert.deepEqual(plan.leftovers, ['memory', 'mcVersion']);
	assert.equal(plan.canSaveImmediately, true);
	assert.equal(plan.includesRuntime, true);
});

test('active name-only edits expose both an immediate save and optional scheduling', () => {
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

test('an immediate save re-baselines only the sent fields', () => {
	const baseline = baseForm();
	const form = snapshotServerForm(baseline);
	form.name = 'renamed';
	form.memory = 8192;
	const plan = planServerEdit(form, baseline, active);
	const sent = snapshotServerForm(form);

	const next = applyImmediateSaveToBaseline(baseline, sent, plan.immediate);

	assert.equal(next.name, 'renamed');
	assert.equal(next.memory, 4096, 'the unsent stop-only draft stays dirty');
	assert.equal(next.mcVersion, '1.21.1');
});
