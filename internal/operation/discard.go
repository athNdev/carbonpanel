// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package operation

import (
	"strings"

	"github.com/athNdev/carbon-panel/internal/db"
)

// KindDiscardBatch journals a staged update-batch discard. A discard only
// replaces batch rows and deletes staged bytes; it never writes the live
// server tree. A crash can still leave those two steps disagreeing, and
// container observation cannot prove which batch rows are safe to leave
// behind. Generic startup recovery therefore keeps this kind's lock, and
// staging.RecoverInterruptedDiscards finishes the idempotent discard before
// advancing the row. The target is recorded in PayloadHash as "batch:<id>" or
// "item:<id>" so recovery finishes exactly the unit the caller discarded.
const KindDiscardBatch = "discard-update-batch"

// Discard target scopes recorded in a KindDiscardBatch payload hash.
const (
	DiscardTargetBatch = "batch"
	DiscardTargetItem  = "item"
)

// DiscardBatchPayload records the batch a whole-batch discard owns.
func DiscardBatchPayload(batchID string) string {
	return DiscardTargetBatch + ":" + batchID
}

// DiscardItemPayload records the staged row an item discard owns.
func DiscardItemPayload(itemID string) string {
	return DiscardTargetItem + ":" + itemID
}

// ParseDiscardPayload reads the target recorded by a discard journal row. A
// row written before the target was recorded reports false; recovery then
// releases the lock only when the server has no staged content or config left.
func ParseDiscardPayload(payload string) (scope, id string, ok bool) {
	scope, id, found := strings.Cut(strings.TrimSpace(payload), ":")
	if !found || id == "" {
		return "", "", false
	}
	switch scope {
	case DiscardTargetBatch, DiscardTargetItem:
		return scope, id, true
	default:
		return "", "", false
	}
}

// DiscardTarget identifies the unit a discard journal row owns.
func DiscardTarget(op db.ServerOperation) (scope, id string, ok bool) {
	if op.Kind != KindDiscardBatch {
		return "", "", false
	}
	return ParseDiscardPayload(op.PayloadHash)
}
