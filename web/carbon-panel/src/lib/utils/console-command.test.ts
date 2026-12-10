// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import test from 'node:test';
import assert from 'node:assert/strict';
import { enablesWorldSaves } from './console-command';

test('enablesWorldSaves matches the backend command forms', () => {
	const accepted = ['save-on', 'save on', '/save-on', '  /SAVE ON  ', 'say hi\nsave on'];
	for (const command of accepted) {
		assert.equal(enablesWorldSaves(command), true, command);
	}

	const refused = ['save-off', 'say save on', '//save-on', '/ save-on', 'tell @a save-on', ''];
	for (const command of refused) {
		assert.equal(enablesWorldSaves(command), false, command);
	}
});
