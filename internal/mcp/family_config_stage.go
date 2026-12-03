// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package mcp

import (
	"context"

	"connectrpc.com/connect"
	v1 "github.com/athNdev/carbon-panel/pkg/proto/carbonpanel/v1"
	"github.com/athNdev/carbon-panel/pkg/proto/carbonpanel/v1/carbonpanelv1connect"
)

// stageBatchRequest is the subset of UpdateServerConfigRequest that describes
// which open batch a stage joins. The window fields are kept together so an
// adopted batch window is sent exactly as read.
type stageBatchRequest struct {
	Window           v1.ConfigApplyWindow
	ApplyAtUnix      int64
	IdleMinutes      int32
	ExpectedRevision int64
}

// resolveStageBatch supplies the reviewed revision and window for an MCP stage.
//
// Since the batch fence landed the config RPC enforces expected_batch_revision
// for staging, so an MCP stage that sent the zero default was refused as soon
// as another surface advanced the open batch to revision 1.
// MCP is a cross-surface caller: it has no form state of its own to review.
// Read the open batch here and send its revision; when the caller did not pick
// a window, join that batch's current window rather than retargeting it.
//
// The read and the stage are not atomic. If the batch moves in between, the
// store sees a revision or window mismatch and returns ErrUpdateBatchConflict,
// which the ConfigService maps to FailedPrecondition. An explicit revision from
// the caller is passed through unchanged so a caller that did review a batch
// gets the same stale-revision refusal as the UI.
func resolveStageBatch(ctx context.Context, cfg carbonpanelv1connect.ConfigServiceClient, serverID string,
	requested stageBatchRequest, expectedRevision *int64,
) (stageBatchRequest, error) {
	res, err := cfg.GetUpdateBatch(ctx, connect.NewRequest(&v1.GetUpdateBatchRequest{ServerId: serverID}))
	if err != nil {
		return stageBatchRequest{}, err
	}
	batch := res.Msg
	if expectedRevision != nil {
		requested.ExpectedRevision = *expectedRevision
	}
	if !batch.GetOpen() {
		if requested.Window == v1.ConfigApplyWindow_CONFIG_APPLY_WINDOW_UNSPECIFIED {
			requested.Window = v1.ConfigApplyWindow_CONFIG_APPLY_WINDOW_NEXT_RESTART
		}
		return requested, nil
	}
	if expectedRevision == nil {
		requested.ExpectedRevision = batch.GetRevision()
	}
	if requested.Window == v1.ConfigApplyWindow_CONFIG_APPLY_WINDOW_UNSPECIFIED {
		requested.Window = batch.GetWindow()
		if requested.Window == v1.ConfigApplyWindow_CONFIG_APPLY_WINDOW_UNSPECIFIED {
			requested.Window = v1.ConfigApplyWindow_CONFIG_APPLY_WINDOW_NEXT_RESTART
		}
		requested.ApplyAtUnix = batch.GetApplyAtUnix()
		requested.IdleMinutes = batch.GetIdleMinutes()
	}
	return requested, nil
}
