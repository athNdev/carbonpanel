// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package staging

import (
	"context"
	"os"
	"path/filepath"
	"testing"
	"time"

	storage "github.com/athNdev/carbon-panel/internal/db"
	"github.com/athNdev/carbon-panel/internal/module"
	"github.com/stretchr/testify/require"
)

// A stopped-server timed batch has no container work, so its file commit could
// otherwise run beside an archive export reading the same data tree. The
// archive fence must make the publication refuse deterministically and leave
// the batch staged for the next sweep.
func TestStagedApplyDoesNotInterleaveWithArchiveExport(t *testing.T) {
	ctx := context.Background()
	store, data := newStageStore(t)
	server := &storage.Server{
		ID: "archive-race", Name: "archive-race", DataPath: data, Status: storage.StatusStopped,
	}
	require.NoError(t, store.CreateServer(ctx, server))
	require.NoError(t, os.WriteFile(filepath.Join(data, "keep.txt"), []byte("old"), 0o644))

	when := time.Now().Add(-time.Minute).UTC()
	batchID := openBatch(t, store, server.ID, storage.UpdateWindowAtTime, &when, 0)
	stageFile(t, store, data, batchID, server.ID, "keep.txt", "new")
	batch, err := store.OpenUpdateBatch(ctx, server.ID)
	require.NoError(t, err)
	require.NotNil(t, batch)

	fence, err := module.TryBeginServerModuleArchive(server.ID)
	require.NoError(t, err)
	defer fence.Release()

	err = ApplyBatch(ctx, store, nil, server, *batch, func(context.Context, *storage.Server, Plan) error {
		t.Fatal("a stopped-server batch with file-only work must not publish a container plan")
		return nil
	})
	require.ErrorIs(t, err, module.ErrModuleArchiveExport)

	body, err := os.ReadFile(filepath.Join(data, "keep.txt"))
	require.NoError(t, err)
	require.Equal(t, "old", string(body), "the export's tree must not change under it")
	open, err := store.OpenUpdateBatch(ctx, server.ID)
	require.NoError(t, err)
	require.NotNil(t, open, "the refused batch stays staged for the next sweep")
	rows, err := store.ListStagedContent(ctx, server.ID)
	require.NoError(t, err)
	require.Len(t, rows, 1)

	// The same batch applies normally once the export fence is gone.
	fence.Release()
	require.NoError(t, ApplyBatch(ctx, store, nil, server, *batch, nil))
	body, err = os.ReadFile(filepath.Join(data, "keep.txt"))
	require.NoError(t, err)
	require.Equal(t, "new", string(body))
	open, err = store.OpenUpdateBatch(ctx, server.ID)
	require.NoError(t, err)
	require.Nil(t, open)
}

// The publication owns the data path for the whole batch, not just the file
// copy: archive export and direct writes must be refused while container
// publication runs and until the undo path has finished.
func TestStagedApplyOwnsDataPathThroughPublish(t *testing.T) {
	ctx := context.Background()
	store, data := newStageStore(t)
	server := &storage.Server{
		ID: "archive-race-owner", Name: "archive-race-owner", DataPath: data,
		Status: storage.StatusRunning, ContainerID: "container-1",
	}
	require.NoError(t, store.CreateServer(ctx, server))
	require.NoError(t, os.WriteFile(filepath.Join(data, "keep.txt"), []byte("old"), 0o644))

	when := time.Now().Add(-time.Minute).UTC()
	batchID := openBatch(t, store, server.ID, storage.UpdateWindowAtTime, &when, 0)
	stageFile(t, store, data, batchID, server.ID, "keep.txt", "new")
	batch, err := store.OpenUpdateBatch(ctx, server.ID)
	require.NoError(t, err)
	require.NotNil(t, batch)

	err = ApplyBatch(ctx, store, nil, server, *batch, func(_ context.Context, got *storage.Server, plan Plan) error {
		require.True(t, plan.Restart, "a running server publishes a restart for file-only work")
		_, archiveErr := module.TryBeginServerModuleArchive(got.ID)
		require.ErrorIs(t, archiveErr, module.ErrStagedPublication)
		_, writeErr := module.TryBeginServerDataWrite(got.ID)
		require.ErrorIs(t, writeErr, module.ErrStagedPublication)
		return nil
	})
	require.NoError(t, err)

	body, err := os.ReadFile(filepath.Join(data, "keep.txt"))
	require.NoError(t, err)
	require.Equal(t, "new", string(body))
	open, err := store.OpenUpdateBatch(ctx, server.ID)
	require.NoError(t, err)
	require.Nil(t, open)
}

// A direct panel write owns the data path just like an export, so a due batch
// leaves its files staged instead of rewriting the tree under the writer.
func TestStagedApplyDoesNotInterleaveWithDirectDataWrite(t *testing.T) {
	ctx := context.Background()
	store, data := newStageStore(t)
	server := &storage.Server{
		ID: "write-race", Name: "write-race", DataPath: data, Status: storage.StatusStopped,
	}
	require.NoError(t, store.CreateServer(ctx, server))
	require.NoError(t, os.WriteFile(filepath.Join(data, "keep.txt"), []byte("old"), 0o644))

	when := time.Now().Add(-time.Minute).UTC()
	batchID := openBatch(t, store, server.ID, storage.UpdateWindowAtTime, &when, 0)
	stageFile(t, store, data, batchID, server.ID, "keep.txt", "new")
	batch, err := store.OpenUpdateBatch(ctx, server.ID)
	require.NoError(t, err)
	require.NotNil(t, batch)

	write, err := module.TryBeginServerDataWrite(server.ID)
	require.NoError(t, err)
	defer write.Release()

	err = ApplyBatch(ctx, store, nil, server, *batch, nil)
	require.ErrorIs(t, err, module.ErrServerDataWrite)

	body, err := os.ReadFile(filepath.Join(data, "keep.txt"))
	require.NoError(t, err)
	require.Equal(t, "old", string(body), "the direct write's tree must not change")
	open, err := store.OpenUpdateBatch(ctx, server.ID)
	require.NoError(t, err)
	require.NotNil(t, open, "the refused batch stays staged for the next sweep")

	write.Release()
	require.NoError(t, ApplyBatch(ctx, store, nil, server, *batch, nil))
	body, err = os.ReadFile(filepath.Join(data, "keep.txt"))
	require.NoError(t, err)
	require.Equal(t, "new", string(body))
}
