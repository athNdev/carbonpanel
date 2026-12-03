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

	storage "github.com/athNdev/carbon-panel/internal/db"
	"github.com/athNdev/carbon-panel/internal/module"
	"github.com/stretchr/testify/require"
)

// A caller that fails after CommitNextRestartFiles returns runs the undo while
// the commit's data-path claim is already released. The undo must re-acquire
// that exclusive claim before it restores any live byte: a direct panel write
// that has already started owns the tree, so the rollback is refused, the panel
// bytes survive, and the batch stays recoverable for a later retry.
func TestNextRestartUndoRefusesWhileDirectDataWriteHoldsPath(t *testing.T) {
	ctx := context.Background()
	store, data := newStageStore(t)
	server := &storage.Server{
		ID: "next-restart-undo-write", Name: "next-restart-undo-write", DataPath: data,
		Status: storage.StatusRunning, ContainerID: "container-1",
	}
	require.NoError(t, store.CreateServer(ctx, server))
	require.NoError(t, os.WriteFile(filepath.Join(data, "keep.txt"), []byte("old"), 0o644))
	batchID := openBatch(t, store, server.ID, storage.UpdateWindowNextRestart, nil, 0)
	stageFile(t, store, data, batchID, server.ID, "keep.txt", "new")

	undo, err := CommitNextRestartFiles(ctx, store, server, nil, nil)
	require.NoError(t, err)
	require.NotNil(t, undo)
	body, err := os.ReadFile(filepath.Join(data, "keep.txt"))
	require.NoError(t, err)
	require.Equal(t, "new", string(body))

	write, err := module.TryBeginServerDataWrite(server.ID)
	require.NoError(t, err)
	require.NoError(t, os.WriteFile(filepath.Join(data, "keep.txt"), []byte("panel"), 0o644))

	undoErr := undo.Undo()
	require.ErrorIs(t, undoErr, module.ErrServerDataWrite, "the rollback must report the writer that owns the path")

	body, err = os.ReadFile(filepath.Join(data, "keep.txt"))
	require.NoError(t, err)
	require.Equal(t, "panel", string(body), "a refused rollback must not overwrite the panel write")

	open, err := store.OpenUpdateBatch(ctx, server.ID)
	require.NoError(t, err)
	require.NotNil(t, open, "the refused rollback leaves the batch recoverable")
	row, err := store.GetStagedContent(ctx, server.ID+"-keep.txt")
	require.NoError(t, err)
	require.Equal(t, storage.StagedStatusApplied, row.Status, "the refused rollback leaves the applied row in place")

	// The retry restores the snapshot and returns the row to staged once the
	// direct write has released the path.
	write.Release()
	require.NoError(t, undo.Undo())
	body, err = os.ReadFile(filepath.Join(data, "keep.txt"))
	require.NoError(t, err)
	require.Equal(t, "old", string(body))
	row, err = store.GetStagedContent(ctx, server.ID+"-keep.txt")
	require.NoError(t, err)
	require.Equal(t, storage.StagedStatusStaged, row.Status)
}

// A caller that fails after the commit rolls back through the same exclusive
// claim and releases it afterwards, so a later direct write still proceeds.
// The success path finishes the handle and likewise leaves no claim behind.
func TestNextRestartUndoCallerContract(t *testing.T) {
	ctx := context.Background()

	t.Run("failure path rolls back and releases the claim", func(t *testing.T) {
		store, data := newStageStore(t)
		server := &storage.Server{
			ID: "next-restart-undo-failure", Name: "next-restart-undo-failure", DataPath: data,
			Status: storage.StatusRunning, ContainerID: "container-1",
		}
		require.NoError(t, store.CreateServer(ctx, server))
		require.NoError(t, os.WriteFile(filepath.Join(data, "keep.txt"), []byte("old"), 0o644))
		batchID := openBatch(t, store, server.ID, storage.UpdateWindowNextRestart, nil, 0)
		stageFile(t, store, data, batchID, server.ID, "keep.txt", "new")

		undo, err := CommitNextRestartFiles(ctx, store, server, nil, nil)
		require.NoError(t, err)
		require.NotNil(t, undo)
		require.NoError(t, undo.Undo())

		body, err := os.ReadFile(filepath.Join(data, "keep.txt"))
		require.NoError(t, err)
		require.Equal(t, "old", string(body))
		rows, err := store.ListStagedContent(ctx, server.ID)
		require.NoError(t, err)
		require.Len(t, rows, 1)
		require.Equal(t, storage.StagedStatusStaged, rows[0].Status)

		write, err := module.TryBeginServerDataWrite(server.ID)
		require.NoError(t, err, "the rollback must release its claim")
		write.Release()
	})

	t.Run("success path releases the claim", func(t *testing.T) {
		store, data := newStageStore(t)
		server := &storage.Server{
			ID: "next-restart-undo-success", Name: "next-restart-undo-success", DataPath: data,
			Status: storage.StatusRunning, ContainerID: "container-1",
		}
		require.NoError(t, store.CreateServer(ctx, server))
		require.NoError(t, os.WriteFile(filepath.Join(data, "keep.txt"), []byte("old"), 0o644))
		batchID := openBatch(t, store, server.ID, storage.UpdateWindowNextRestart, nil, 0)
		stageFile(t, store, data, batchID, server.ID, "keep.txt", "new")

		undo, err := CommitNextRestartFiles(ctx, store, server, nil, nil)
		require.NoError(t, err)
		require.NotNil(t, undo)
		undo.Finish()

		write, err := module.TryBeginServerDataWrite(server.ID)
		require.NoError(t, err, "the success path must release its claim")
		write.Release()

		require.NoError(t, undo.Undo(), "a finished handle has nothing left to roll back")
		body, err := os.ReadFile(filepath.Join(data, "keep.txt"))
		require.NoError(t, err)
		require.Equal(t, "new", string(body))
	})
}
