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
	"github.com/athNdev/carbon-panel/internal/nodestorage"
	"github.com/athNdev/carbon-panel/internal/operation"
	"github.com/stretchr/testify/require"
)

func TestRemoveStagedBytesOnlyRemovesTheRowsOwnDirectory(t *testing.T) {
	root := t.TempDir()
	acc, err := nodestorage.NewLocal(root)
	require.NoError(t, err)
	defer func() { _ = acc.Close() }()
	require.NoError(t, acc.WriteFile(".carbon-panel/staged/row-1/file.jar", []byte("x")))

	for _, stagePath := range []string{
		".carbon-panel/undo/batch/manifest.json",
		".carbon-panel/staged",
		".carbon-panel/staged/row-1/nested/file.jar",
		"outside/staged/row-1/file.jar",
	} {
		require.Error(t, RemoveStagedBytes(acc, stagePath), "refuse %s", stagePath)
	}
	if _, err := acc.Stat(".carbon-panel/staged/row-1/file.jar"); err != nil {
		t.Fatal("a refused path removed staged bytes it does not own", err)
	}
	require.NoError(t, RemoveStagedBytes(acc, ".carbon-panel/staged/row-1/file.jar"))
	if _, err := acc.Stat(".carbon-panel/staged/row-1"); !os.IsNotExist(err) {
		t.Fatalf("staged row directory survived removal: %v", err)
	}
	// Repeating the removal is what makes crash reconciliation idempotent.
	require.NoError(t, RemoveStagedBytes(acc, ".carbon-panel/staged/row-1/file.jar"))
}

func TestRecoverInterruptedDiscardFinishesAnItemBeforeReleasing(t *testing.T) {
	ctx := context.Background()
	store, data := newStageStore(t)
	server := &storage.Server{ID: "discard-recover", Name: "discard-recover", DataPath: data, Status: storage.StatusStopped}
	require.NoError(t, store.CreateServer(ctx, server))
	require.NoError(t, os.WriteFile(filepath.Join(data, "live.txt"), []byte("live"), 0o644))
	row, err := store.AddStagedContent(ctx, &storage.StagedContentChange{
		ServerID:   server.ID,
		Kind:       storage.StagedKindFile,
		Action:     storage.StagedActionDelete,
		TargetPath: "live.txt",
		FileName:   "live.txt",
	})
	require.NoError(t, err)
	// Simulate a crash between the discard's row replacement and its completion.
	_, _, err = store.BeginServerOperation(ctx, server.ID, server.NodeID, server.ContainerID, "discard-item", operation.KindDiscardBatch, operation.DiscardItemPayload(row.ID))
	require.NoError(t, err)

	summary, err := RecoverInterruptedDiscards(ctx, store, nil)
	require.NoError(t, err)
	require.Equal(t, 1, summary.Scanned)
	require.Equal(t, 1, summary.Reconciled)
	require.Zero(t, summary.NeedsReview)

	discarded, err := store.GetStagedContent(ctx, row.ID)
	require.NoError(t, err)
	require.Equal(t, storage.StagedStatusDiscarded, discarded.Status)
	active, err := store.ListActiveServerOperations(ctx)
	require.NoError(t, err)
	require.Empty(t, active)
	if _, err := os.Stat(filepath.Join(data, "live.txt")); err != nil {
		t.Fatalf("discard recovery removed live data: %v", err)
	}
}
