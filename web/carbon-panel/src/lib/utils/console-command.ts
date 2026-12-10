// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Whether a console command turns world saving on (OSS-358).
 *
 * Mirrors `command.EnablesWorldSaves` on the backend so the console can warn
 * before sending: while a backup owns the server's lifecycle transition, the
 * backend refuses `save-on`. Accepts the vanilla forms ("save-on", "save on"),
 * a single leading slash, surrounding whitespace and one command per line.
 */
export function enablesWorldSaves(text: string): boolean {
	return text.split('\n').some((line) => {
		const normalized = line.trim().toLowerCase().split(/\s+/).join(' ');
		const stripped = normalized.startsWith('/') ? normalized.slice(1) : normalized;
		return stripped === 'save-on' || stripped === 'save on';
	});
}
