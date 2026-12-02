// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package module

import "errors"

// ErrModuleRecreatePreMutation marks a module recreate failure that is known to
// have happened before the existing container was stopped, removed or replaced.
// Callers may compensate staged content for such a failure; any other recreate
// error is uncertain because the replacement may already be running.
var ErrModuleRecreatePreMutation = errors.New("module recreate failed before container mutation")
