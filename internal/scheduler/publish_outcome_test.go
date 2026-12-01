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
	"time"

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

// Once an earlier module container has been recreated, a later module's
// definite pre-mutation failure must not run the batch-wide module undo: that
// would put the earlier row back (for example memory 1024 -> 512) under a
// runtime that already runs the staged value. The batch, snapshot and journal
// stay for identity reconciliation instead.
func TestApplyBatchMultiModuleDefiniteFailureAfterRecreateRetainsEarlierModule(t *testing.T) {
	ctx := context.Background()
	store := setupTestStore(t)
	t.Cleanup(func() { _ = store.Close() })

	server := &storage.Server{
		ID: "srv-multi-module", Name: "server", NodeID: "local",
		Status: storage.StatusStopped, DataPath: t.TempDir(),
	}
	require.NoError(t, store.CreateServer(ctx, server))
	stageSchedulerFile(t, store, server, "keep.txt", "new")
	for _, moduleID := range []string{"mod-a", "mod-b"} {
		templateID := "tmpl-" + moduleID
		require.NoError(t, store.DB().Create(&storage.ModuleTemplate{
			ID: templateID, Name: templateID, DockerImage: "example/extension:test",
		}).Error)
		require.NoError(t, store.DB().Create(&storage.Module{
			ID: moduleID, Name: moduleID, ServerID: server.ID, TemplateID: templateID,
			NodeID: "local", Status: storage.ModuleStatusRunning, ContainerID: "existing", Memory: 512,
		}).Error)
	}
	for _, staged := range []struct {
		moduleID string
		memory   int
	}{{"mod-a", 1024}, {"mod-b", 2048}} {
		_, err := staging.StageModuleChange(ctx, store, server, staged.moduleID,
			"module "+staged.moduleID, true,
			map[string]staging.ModuleField{"memory": {Base: 512, Value: staged.memory}})
		require.NoError(t, err)
		// ListBatchContent orders by created_at; keep the recreate order stable.
		time.Sleep(2 * time.Millisecond)
	}
	batch, err := store.OpenUpdateBatch(ctx, server.ID)
	require.NoError(t, err)
	require.NotNil(t, batch)

	var recreated []string
	scheduler := NewScheduler(store, nil, nil, nil, nil, logger.New())
	scheduler.SetModuleRecreator(func(_ context.Context, moduleID string) error {
		recreated = append(recreated, moduleID)
		if moduleID == "mod-b" {
			return errors.Join(module.ErrModuleRecreatePreMutation, errors.New("module template lookup failed before mutation"))
		}
		return nil
	})

	err = staging.ApplyBatch(ctx, store, nil, server, *batch, scheduler.publishStagedBatch)
	require.Error(t, err)
	require.Equal(t, []string{"mod-a", "mod-b"}, recreated, "modules are recreated in plan order")
	require.True(t, staging.IsUncertainPublish(err), "a definite later-module failure after a successful recreate retains the batch")

	a, err := store.GetModule(ctx, "mod-a")
	require.NoError(t, err)
	require.Equal(t, 1024, a.Memory, "the already-recreated module row must not be reverted")
	b, err := store.GetModule(ctx, "mod-b")
	require.NoError(t, err)
	require.Equal(t, 2048, b.Memory, "all applied rows stay for identity reconciliation")
	body, err := os.ReadFile(filepath.Join(server.DataPath, "keep.txt"))
	require.NoError(t, err)
	require.Equal(t, "new", string(body), "live files stay under the retained batch")

	open, err := store.OpenUpdateBatch(ctx, server.ID)
	require.NoError(t, err)
	require.NotNil(t, open, "the batch stays open for identity reconciliation")
	require.DirExists(t, filepath.Join(server.DataPath, ".carbon-panel", "undo", batch.ID), "the undo snapshot is retained")
	active, err := store.ListActiveServerOperations(ctx)
	require.NoError(t, err)
	require.Len(t, active, 1)
	require.Equal(t, storage.ServerOperationExecuting, active[0].Phase)
	require.Contains(t, active[0].LastError, "uncertain")
}
