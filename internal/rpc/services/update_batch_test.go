// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package services

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	"connectrpc.com/connect"
	storage "github.com/athNdev/carbon-panel/internal/db"
	"github.com/athNdev/carbon-panel/internal/operation"
	v1 "github.com/athNdev/carbon-panel/pkg/proto/carbonpanel/v1"
	"github.com/stretchr/testify/require"
)

func TestUpdateBatchWindowEditsTheReviewedBatch(t *testing.T) {
	ctx := context.Background()
	svc, store := setupConfigTestService(t)
	server := &storage.Server{ID: "batch-window", Name: "batch-window", Status: storage.StatusStopped}
	require.NoError(t, store.CreateServer(ctx, server))
	require.NoError(t, store.DB().Create(&storage.ServerConfig{ID: server.ID, ServerID: server.ID}).Error)

	when := time.Now().UTC().Add(time.Hour).Truncate(time.Second)
	_, err := store.StageServerConfigUpdate(ctx, server.ID, map[string]any{"motd": "later"}, storage.UpdateWindowAtTime, &when, 0)
	require.NoError(t, err)

	before, err := svc.GetUpdateBatch(ctx, connect.NewRequest(&v1.GetUpdateBatchRequest{ServerId: server.ID}))
	require.NoError(t, err)
	require.True(t, before.Msg.GetOpen())

	_, err = svc.UpdateServerConfig(ctx, connect.NewRequest(&v1.UpdateServerConfigRequest{
		ServerId:          server.ID,
		Updates:           map[string]string{"motd": "must-not-be-written"},
		UpdateBatchWindow: true,
		Window:            v1.ConfigApplyWindow_CONFIG_APPLY_WINDOW_NEXT_RESTART,
	}))
	require.Error(t, err, "a schedule edit cannot smuggle config values")

	idle := int32(10)
	_, err = svc.UpdateServerConfig(ctx, connect.NewRequest(&v1.UpdateServerConfigRequest{
		ServerId:              server.ID,
		UpdateBatchWindow:     true,
		Window:                v1.ConfigApplyWindow_CONFIG_APPLY_WINDOW_IDLE,
		IdleMinutes:           idle,
		ExpectedBatchRevision: before.Msg.GetRevision(),
	}))
	require.NoError(t, err)
	reviewed, err := svc.GetUpdateBatch(ctx, connect.NewRequest(&v1.GetUpdateBatchRequest{ServerId: server.ID}))
	require.NoError(t, err)
	require.Equal(t, v1.ConfigApplyWindow_CONFIG_APPLY_WINDOW_IDLE, reviewed.Msg.GetWindow())
	require.EqualValues(t, 10, reviewed.Msg.GetIdleMinutes())
	require.Len(t, reviewed.Msg.GetItems(), 1, "the reviewed item survives the schedule edit")
	require.EqualValues(t, 2, reviewed.Msg.GetRevision())

	_, err = svc.UpdateServerConfig(ctx, connect.NewRequest(&v1.UpdateServerConfigRequest{
		ServerId:              server.ID,
		UpdateBatchWindow:     true,
		Window:                v1.ConfigApplyWindow_CONFIG_APPLY_WINDOW_NEXT_RESTART,
		ExpectedBatchRevision: reviewed.Msg.GetRevision(),
	}))
	require.NoError(t, err)

	_, err = svc.UpdateServerConfig(ctx, connect.NewRequest(&v1.UpdateServerConfigRequest{
		ServerId:              server.ID,
		UpdateBatchWindow:     true,
		Window:                v1.ConfigApplyWindow_CONFIG_APPLY_WINDOW_IDLE,
		IdleMinutes:           idle,
		ExpectedBatchRevision: reviewed.Msg.GetRevision(),
	}))
	require.Error(t, err, "a stale revision cannot overwrite a concurrent schedule edit")
	require.Equal(t, connect.CodeFailedPrecondition, connect.CodeOf(err))
}

func TestStageConfigRefusesStaleAddAfterConcurrentWindowRetarget(t *testing.T) {
	ctx := context.Background()
	svc, store := setupConfigTestService(t)
	server := &storage.Server{ID: "batch-stale-add", Name: "batch-stale-add", Status: storage.StatusStopped}
	require.NoError(t, store.CreateServer(ctx, server))
	require.NoError(t, store.DB().Create(&storage.ServerConfig{ID: server.ID, ServerID: server.ID}).Error)

	_, err := svc.UpdateServerConfig(ctx, connect.NewRequest(&v1.UpdateServerConfigRequest{
		ServerId:              server.ID,
		Updates:               map[string]string{"motd": "first"},
		Stage:                 true,
		Window:                v1.ConfigApplyWindow_CONFIG_APPLY_WINDOW_NEXT_RESTART,
		ExpectedBatchRevision: 0,
	}))
	require.NoError(t, err)
	reviewed, err := svc.GetUpdateBatch(ctx, connect.NewRequest(&v1.GetUpdateBatchRequest{ServerId: server.ID}))
	require.NoError(t, err)
	require.True(t, reviewed.Msg.GetOpen())
	expectedRevision := reviewed.Msg.GetRevision()

	// A second editor retargets the same batch to idle while this form still
	// holds the old window and revision.
	idle := int32(8)
	_, err = svc.UpdateServerConfig(ctx, connect.NewRequest(&v1.UpdateServerConfigRequest{
		ServerId:              server.ID,
		UpdateBatchWindow:     true,
		Window:                v1.ConfigApplyWindow_CONFIG_APPLY_WINDOW_IDLE,
		IdleMinutes:           idle,
		ExpectedBatchRevision: expectedRevision,
	}))
	require.NoError(t, err)

	// The stale add is refused and does not silently retarget the batch.
	_, err = svc.UpdateServerConfig(ctx, connect.NewRequest(&v1.UpdateServerConfigRequest{
		ServerId:              server.ID,
		Updates:               map[string]string{"difficulty": "hard"},
		Stage:                 true,
		Window:                v1.ConfigApplyWindow_CONFIG_APPLY_WINDOW_NEXT_RESTART,
		ExpectedBatchRevision: expectedRevision,
	}))
	require.Error(t, err)
	require.Equal(t, connect.CodeFailedPrecondition, connect.CodeOf(err))

	afterRefusal, err := svc.GetUpdateBatch(ctx, connect.NewRequest(&v1.GetUpdateBatchRequest{ServerId: server.ID}))
	require.NoError(t, err)
	require.Equal(t, v1.ConfigApplyWindow_CONFIG_APPLY_WINDOW_IDLE, afterRefusal.Msg.GetWindow())
	require.EqualValues(t, 8, afterRefusal.Msg.GetIdleMinutes())
	require.Len(t, afterRefusal.Msg.GetItems(), 1, "the refused add joined nothing")

	// A fresh revision that still carries the old window is refused by the
	// join-only check instead of retargeting the reviewed batch.
	_, err = svc.UpdateServerConfig(ctx, connect.NewRequest(&v1.UpdateServerConfigRequest{
		ServerId:              server.ID,
		Updates:               map[string]string{"difficulty": "hard"},
		Stage:                 true,
		Window:                v1.ConfigApplyWindow_CONFIG_APPLY_WINDOW_NEXT_RESTART,
		ExpectedBatchRevision: afterRefusal.Msg.GetRevision(),
	}))
	require.Error(t, err)
	require.Equal(t, connect.CodeFailedPrecondition, connect.CodeOf(err))

	// Joining the authoritative window with the reviewed revision succeeds.
	_, err = svc.UpdateServerConfig(ctx, connect.NewRequest(&v1.UpdateServerConfigRequest{
		ServerId:              server.ID,
		Updates:               map[string]string{"difficulty": "hard"},
		Stage:                 true,
		Window:                v1.ConfigApplyWindow_CONFIG_APPLY_WINDOW_IDLE,
		IdleMinutes:           idle,
		ExpectedBatchRevision: afterRefusal.Msg.GetRevision(),
	}))
	require.NoError(t, err)
	joined, err := svc.GetUpdateBatch(ctx, connect.NewRequest(&v1.GetUpdateBatchRequest{ServerId: server.ID}))
	require.NoError(t, err)
	require.Len(t, joined.Msg.GetItems(), 2)
	require.Equal(t, v1.ConfigApplyWindow_CONFIG_APPLY_WINDOW_IDLE, joined.Msg.GetWindow())
}

func TestGetUpdateBatchMarksLegacyCronAndRefusesRetarget(t *testing.T) {
	ctx := context.Background()
	svc, store := setupConfigTestService(t)
	server := &storage.Server{ID: "batch-legacy", Name: "batch-legacy", Status: storage.StatusStopped}
	require.NoError(t, store.CreateServer(ctx, server))
	require.NoError(t, store.DB().Create(&storage.ServerConfig{ID: server.ID, ServerID: server.ID}).Error)

	_, err := store.StageConfigChange(ctx, server.ID, map[string]any{"motd": "cron"}, storage.StagedApplyScheduled, "0 3 * * *")
	require.NoError(t, err)

	got, err := svc.GetUpdateBatch(ctx, connect.NewRequest(&v1.GetUpdateBatchRequest{ServerId: server.ID}))
	require.NoError(t, err)
	require.True(t, got.Msg.GetOpen())
	require.True(t, got.Msg.GetLegacyCron())

	_, err = svc.UpdateServerConfig(ctx, connect.NewRequest(&v1.UpdateServerConfigRequest{
		ServerId:          server.ID,
		UpdateBatchWindow: true,
		Window:            v1.ConfigApplyWindow_CONFIG_APPLY_WINDOW_NEXT_RESTART,
	}))
	require.Error(t, err)
	require.Equal(t, connect.CodeFailedPrecondition, connect.CodeOf(err))
}

func TestUpdateBatchListsAndDiscardsWithoutTouchingLiveFiles(t *testing.T) {
	ctx := context.Background()
	svc, store := setupConfigTestService(t)
	data := t.TempDir()
	server := &storage.Server{ID: "batch-ui", Name: "batch-ui", DataPath: data, Status: storage.StatusRunning}
	require.NoError(t, store.CreateServer(ctx, server))
	require.NoError(t, store.DB().Create(&storage.ServerConfig{ID: server.ID, ServerID: server.ID}).Error)
	require.NoError(t, os.WriteFile(filepath.Join(data, "keep.txt"), []byte("live"), 0o644))

	when := time.Now().Add(time.Hour).UTC().Truncate(time.Second)
	staged, err := store.StageServerConfigUpdate(ctx, server.ID, map[string]any{"motd": "later"}, storage.UpdateWindowAtTime, &when, 0)
	require.NoError(t, err)
	content, err := stageContentBytes(ctx, store, server, nil, storage.StagedKindFile, storage.StagedActionReplace, "keep.txt", "keep.txt", []byte("staged"))
	require.NoError(t, err)

	got, err := svc.GetUpdateBatch(ctx, connect.NewRequest(&v1.GetUpdateBatchRequest{ServerId: server.ID}))
	require.NoError(t, err)
	require.True(t, got.Msg.GetOpen())
	require.Equal(t, v1.ConfigApplyWindow_CONFIG_APPLY_WINDOW_AT_TIME, got.Msg.GetWindow())
	require.Equal(t, when.Unix(), got.Msg.GetApplyAtUnix())
	require.Len(t, got.Msg.GetItems(), 2)

	_, err = svc.DiscardUpdateBatch(ctx, connect.NewRequest(&v1.DiscardUpdateBatchRequest{
		ServerId: server.ID,
		ItemId:   content.ID,
	}))
	require.NoError(t, err)
	body, err := os.ReadFile(filepath.Join(data, "keep.txt"))
	require.NoError(t, err)
	require.Equal(t, "live", string(body))
	require.Empty(t, stagedFiles(t, data))

	_, err = svc.DiscardUpdateBatch(ctx, connect.NewRequest(&v1.DiscardUpdateBatchRequest{
		ServerId: server.ID,
		ItemId:   staged.ID,
	}))
	require.NoError(t, err)
	after, err := svc.GetUpdateBatch(ctx, connect.NewRequest(&v1.GetUpdateBatchRequest{ServerId: server.ID}))
	require.NoError(t, err)
	require.False(t, after.Msg.GetOpen())

	// Both discards release their lease and record completion only after the
	// batch rows are replaced and the staged bytes are gone.
	active, err := store.ListActiveServerOperations(ctx)
	require.NoError(t, err)
	require.Empty(t, active)
	ops, err := store.ListServerOperations(ctx)
	require.NoError(t, err)
	discards := 0
	for _, op := range ops {
		if op.Kind != operation.KindDiscardBatch {
			continue
		}
		discards++
		require.Equal(t, storage.ServerOperationComplete, op.Phase)
	}
	require.Equal(t, 2, discards)
	require.Empty(t, stagedFiles(t, data))
}
