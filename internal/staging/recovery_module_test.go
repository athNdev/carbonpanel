// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package staging

import (
	"context"
	"errors"
	"testing"

	storage "github.com/athNdev/carbon-panel/internal/db"
	"github.com/athNdev/carbon-panel/internal/operation"
	"github.com/stretchr/testify/require"
)

// Only a module change that recreates its container can replace a runtime whose
// identity is not recorded on the server row. An in-place module row is safe to
// restore after an uncertain publication proved the original server container
// stayed put; a recreate case must still retain the batch for review.
func TestRecoverInterruptedPublicationGatesModuleRowsOnNeedsRecreate(t *testing.T) {
	for _, tc := range []struct {
		name          string
		needsRecreate bool
	}{
		{name: "in-place module restores", needsRecreate: false},
		{name: "recreate module retains", needsRecreate: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := context.Background()
			store, data := newStageStore(t)
			key := "in-place"
			if tc.needsRecreate {
				key = "recreate"
			}
			moduleID := "module-" + key
			server := &storage.Server{
				ID: "module-gate-" + key, Name: tc.name, DataPath: data,
				Status: storage.StatusRunning, ContainerID: "old",
			}
			require.NoError(t, store.CreateServer(ctx, server))
			require.NoError(t, store.DB().Create(&storage.Module{
				ID: moduleID, Name: "module", ServerID: server.ID, TemplateID: "tpl",
				NodeID: "local", Status: storage.ModuleStatusRunning, Config: "old", Memory: 512,
			}).Error)

			_, err := StageModuleChange(ctx, store, server, moduleID, "config", tc.needsRecreate,
				map[string]ModuleField{"config": {Base: "old", Value: "new"}})
			require.NoError(t, err)
			batch, err := store.OpenUpdateBatch(ctx, server.ID)
			require.NoError(t, err)
			require.NotNil(t, batch)

			// The publisher applied the live module row and then timed out, so
			// recovery must decide from the observed server identity.
			err = ApplyBatch(ctx, store, nil, server, *batch, func(context.Context, *storage.Server, Plan) error {
				return UncertainPublishError(errors.New("docker request timed out after the replacement may have been accepted"))
			})
			require.Error(t, err)
			applied, err := store.GetModule(ctx, moduleID)
			require.NoError(t, err)
			require.Equal(t, "new", applied.Config, "the live row holds the staged value")

			summary, err := RecoverInterruptedPublications(ctx, store, fixedObserve{observed: operation.Observed{
				Exists: true, Running: true, ContainerID: "old",
			}}, nil)
			require.NoError(t, err)

			live, err := store.GetModule(ctx, moduleID)
			require.NoError(t, err)
			rows, err := store.ListBatchContent(ctx, batch.ID)
			require.NoError(t, err)
			open, err := store.OpenUpdateBatch(ctx, server.ID)
			require.NoError(t, err)
			active, err := store.ListActiveServerOperations(ctx)
			require.NoError(t, err)

			if tc.needsRecreate {
				require.Equal(t, 1, summary.NeedsReview)
				require.Zero(t, summary.Retried)
				require.Equal(t, "new", live.Config, "a recreated module runtime must not be restored under it")
				require.Len(t, rows, 1)
				require.Equal(t, storage.StagedStatusStaged, rows[0].Status)
				require.NotNil(t, open, "the recreate batch stays retained")
				require.Len(t, active, 1, "the review lock stays held")
				return
			}

			require.Equal(t, 1, summary.Retried)
			require.Zero(t, summary.NeedsReview)
			require.Equal(t, "old", live.Config, "an in-place module row is safe to restore")
			require.Len(t, rows, 1)
			require.Equal(t, storage.StagedStatusStaged, rows[0].Status)
			require.NotNil(t, open, "the compensated batch remains retryable")
			require.Empty(t, active, "a definite baseline observation releases the journal lock")
		})
	}
}
