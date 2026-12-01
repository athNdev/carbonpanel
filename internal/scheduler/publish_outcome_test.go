// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package scheduler

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"

	storage "github.com/athNdev/carbon-panel/internal/db"
	"github.com/athNdev/carbon-panel/internal/docker"
	"github.com/athNdev/carbon-panel/internal/module"
	"github.com/athNdev/carbon-panel/internal/serverruntime"
	"github.com/athNdev/carbon-panel/internal/staging"
	"github.com/athNdev/carbon-panel/pkg/logger"
	"github.com/stretchr/testify/require"
)

func TestClassifyRecreateFailureKeepsPreAcceptanceFailuresDefinite(t *testing.T) {
	old := &docker.RecreateContainerResult{NewContainerID: "old"}
	require.False(t, staging.IsUncertainPublish(classifyRecreateFailure("old", old, errors.New("invalid port"))))
	require.True(t, staging.IsUncertainPublish(classifyRecreateFailure("old", old, context.DeadlineExceeded)))
	require.True(t, staging.IsUncertainPublish(classifyRecreateFailure("old", &docker.RecreateContainerResult{NewContainerID: "replacement"}, errors.New("start failed"))))
	require.True(t, staging.IsUncertainPublish(classifyRecreateFailure("old", nil, errors.New("daemon disconnected"))))
	require.True(t, staging.IsUncertainPublish(classifyRecreateFailure("old", old, &serverruntime.RecreationError{Persistence: errors.New("identity save failed")})))
}

// A module recreate that failed before any container mutation must keep the
// existing compensation path. Only a failure that may have started after the
// old container was replaced is uncertain and retains the batch.
func TestPublishStagedBatchModuleFailuresDetermineOutcome(t *testing.T) {
	for _, tc := range []struct {
		name        string
		recreateErr error
		uncertain   bool
	}{
		{
			name:        "definite pre-mutation failure compensates",
			recreateErr: errors.Join(module.ErrModuleRecreatePreMutation, errors.New("module template lookup failed")),
			uncertain:   false,
		},
		{
			name:        "post-replacement timeout retains",
			recreateErr: context.DeadlineExceeded,
			uncertain:   true,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			ctx := context.Background()
			store := setupTestStore(t)
			t.Cleanup(func() { _ = store.Close() })

			server := &storage.Server{
				ID: "srv-" + tc.name, Name: "server", NodeID: "local",
				Status: storage.StatusStopped, DataPath: t.TempDir(),
			}
			require.NoError(t, store.CreateServer(ctx, server))
			moduleID := "mod-" + tc.name
			seedSchedulerModule(t, store, server.ID, moduleID, "tmpl-"+tc.name, false, "")
			seedStagedPublishBatch(t, store, server, moduleID)
			batch, err := store.OpenUpdateBatch(ctx, server.ID)
			require.NoError(t, err)
			require.NotNil(t, batch)

			scheduler := NewScheduler(store, nil, nil, nil, nil, logger.New())
			scheduler.SetModuleRecreator(func(context.Context, string) error { return tc.recreateErr })

			err = staging.ApplyBatch(ctx, store, nil, server, *batch, scheduler.publishStagedBatch)
			require.Error(t, err)
			require.Equal(t, tc.uncertain, staging.IsUncertainPublish(err))

			body, readErr := os.ReadFile(filepath.Join(server.DataPath, "keep.txt"))
			require.NoError(t, readErr)
			cfg, cfgErr := store.GetServerConfig(ctx, server.ID)
			require.NoError(t, cfgErr)
			require.NotNil(t, cfg.MOTD)
			live, modErr := store.GetModule(ctx, moduleID)
			require.NoError(t, modErr)
			open, openErr := store.OpenUpdateBatch(ctx, server.ID)
			require.NoError(t, openErr)
			require.NotNil(t, open, "the batch stays open in both outcomes")
			active, activeErr := store.ListActiveServerOperations(ctx)
			require.NoError(t, activeErr)

			if tc.uncertain {
				require.Equal(t, "new", string(body), "an uncertain module outcome must not restore live files")
				require.Equal(t, "staged", *cfg.MOTD, "an uncertain module outcome must not revert applied config")
				require.Equal(t, 1024, live.Memory, "an uncertain module outcome must not restore the live module row")
				require.DirExists(t, filepath.Join(server.DataPath, ".carbon-panel", "undo", batch.ID))
				require.Len(t, active, 1)
				require.Equal(t, storage.ServerOperationExecuting, active[0].Phase)
				require.Contains(t, active[0].LastError, "uncertain")
				return
			}

			require.Equal(t, "old", string(body), "a definite module failure restores live files")
			require.Equal(t, "old", *cfg.MOTD, "a definite module failure reverts applied config")
			require.Equal(t, 512, live.Memory, "a definite module failure restores the live module row")
			require.NoDirExists(t, filepath.Join(server.DataPath, ".carbon-panel", "undo", batch.ID))
			require.Empty(t, active, "a definite module failure releases the journal lock")
		})
	}
}
