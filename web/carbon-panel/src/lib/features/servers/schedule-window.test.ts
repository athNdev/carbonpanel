// SPDX-License-Identifier: MPL-2.0

import test from 'node:test';
import assert from 'node:assert/strict';

import {
	draftFromStoredWindow,
	localDateTimeValue,
	scheduleWindowLabel,
	unixFromLocalInput
} from './schedule-window';

test('an at-time draft without a chosen instant asks for a time instead of showing 1970', () => {
	assert.equal(
		scheduleWindowLabel({ choice: 'at_time', applyAtUnix: 0, idleMinutes: 0 }),
		'Choose a time'
	);
	const when = Math.floor(new Date('2030-01-02T03:04:00Z').getTime() / 1000);
	assert.match(
		scheduleWindowLabel({ choice: 'at_time', applyAtUnix: when, idleMinutes: 0 }),
		/^At /
	);
});

test('an empty at-time input stays empty so the placeholder can ask for a time', () => {
	assert.equal(localDateTimeValue(0), '');
	assert.equal(
		scheduleWindowLabel({ choice: 'at_time', applyAtUnix: 0, idleMinutes: 0 }),
		'Choose a time'
	);
});

test('stored windows map back to the dialog draft without inventing a timestamp', () => {
	assert.deepEqual(draftFromStoredWindow('at_time', 0, 0), {
		choice: 'at_time',
		applyAtUnix: 0,
		idleMinutes: 0
	});
	const when = Math.floor(new Date('2030-01-02T03:04:00Z').getTime() / 1000);
	assert.deepEqual(draftFromStoredWindow('at_time', when, 0), {
		choice: 'at_time',
		applyAtUnix: when,
		idleMinutes: 0
	});
	assert.deepEqual(draftFromStoredWindow('idle', 0, 0), {
		choice: 'idle',
		applyAtUnix: 0,
		idleMinutes: 15
	});
});

test('local datetime input round-trips through unix seconds', () => {
	const when = Math.floor(new Date(2030, 0, 2, 3, 4, 0).getTime() / 1000);
	const value = localDateTimeValue(when);
	assert.equal(unixFromLocalInput(value), when);
	assert.equal(unixFromLocalInput(''), 0);
	assert.equal(unixFromLocalInput('not a date'), 0);
});
