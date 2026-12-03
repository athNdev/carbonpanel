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

func TestRecoverInterruptedDiscardWithoutTargetStaysLockedWhileWorkIsStaged(t *testing.T) {
	ctx := context.Background()
	store, data := newStageStore(t)
	server := &storage.Server{ID: "discard-legacy-staged", Name: "discard-legacy-staged", DataPath: data, Status: storage.StatusStopped}
	require.NoError(t, store.CreateServer(ctx, server))
	row, err := store.AddStagedContent(ctx, &storage.StagedContentChange{
		ServerID:   server.ID,
		Kind:       storage.StagedKindFile,
		Action:     storage.StagedActionDelete,
		TargetPath: "live.txt",
	})
	require.NoError(t, err)
	// A journal row from before the target was recorded cannot name its batch.
	op, _, err := store.BeginServerOperation(ctx, server.ID, server.NodeID, server.ContainerID, "discard-legacy", operation.KindDiscardBatch, "unrecorded-target")
	require.NoError(t, err)

	summary, err := RecoverInterruptedDiscards(ctx, store, nil)
	require.NoError(t, err)
	require.Equal(t, 1, summary.Scanned)
	require.Zero(t, summary.Reconciled)
	require.Equal(t, 1, summary.NeedsReview)

	active, err := store.GetServerOperation(ctx, op.ID)
	require.NoError(t, err)
	require.Equal(t, storage.ServerOperationPrepared, active.Phase)
	require.NotNil(t, active.ActiveServer)
	require.Contains(t, active.LastError, "still has staged work")
	staged, err := store.GetStagedContent(ctx, row.ID)
	require.NoError(t, err)
	require.Equal(t, storage.StagedStatusStaged, staged.Status)
}

func TestRecoverInterruptedDiscardWithoutTargetCompletesWhenNothingIsStaged(t *testing.T) {
	ctx := context.Background()
	store, data := newStageStore(t)
	server := &storage.Server{ID: "discard-legacy-empty", Name: "discard-legacy-empty", DataPath: data, Status: storage.StatusStopped}
	require.NoError(t, store.CreateServer(ctx, server))
	op, _, err := store.BeginServerOperation(ctx, server.ID, server.NodeID, server.ContainerID, "discard-legacy", operation.KindDiscardBatch, "unrecorded-target")
	require.NoError(t, err)

	summary, err := RecoverInterruptedDiscards(ctx, store, nil)
	require.NoError(t, err)
	require.Equal(t, 1, summary.Scanned)
	require.Equal(t, 1, summary.Reconciled)
	require.Zero(t, summary.NeedsReview)

	finished, err := store.GetServerOperation(ctx, op.ID)
	require.NoError(t, err)
	require.Equal(t, storage.ServerOperationComplete, finished.Phase)
	require.Nil(t, finished.ActiveServer)
	active, err := store.ListActiveServerOperations(ctx)
	require.NoError(t, err)
	require.Empty(t, active)
}

func TestRecoverInterruptedDiscardRefusesForeignBatch(t *testing.T) {
	ctx := context.Background()
	store, _ := newStageStore(t)
	owner := &storage.Server{ID: "discard-batch-owner", Name: "discard-batch-owner", DataPath: t.TempDir(), Status: storage.StatusStopped}
	other := &storage.Server{ID: "discard-batch-other", Name: "discard-batch-other", DataPath: t.TempDir(), Status: storage.StatusStopped}
	require.NoError(t, store.CreateServer(ctx, owner))
	require.NoError(t, store.CreateServer(ctx, other))
	stagePath := ".carbon-panel/staged/foreign-row/foreign.jar"
	require.NoError(t, os.MkdirAll(filepath.Join(owner.DataPath, ".carbon-panel", "staged", "foreign-row"), 0o755))
	require.NoError(t, os.WriteFile(filepath.Join(owner.DataPath, filepath.FromSlash(stagePath)), []byte("staged"), 0o644))
	row, err := store.AddStagedContent(ctx, &storage.StagedContentChange{
		ID:         "foreign-row",
		ServerID:   owner.ID,
		Kind:       storage.StagedKindFile,
		Action:     storage.StagedActionInstall,
		TargetPath: "mods/foreign.jar",
		StagePath:  stagePath,
		FileName:   "foreign.jar",
	})
	require.NoError(t, err)
	// A corrupt or forged payload points another server's journal at this batch.
	op, _, err := store.BeginServerOperation(ctx, other.ID, other.NodeID, other.ContainerID, "discard-foreign", operation.KindDiscardBatch, operation.DiscardBatchPayload(row.BatchID))
	require.NoError(t, err)

	summary, err := RecoverInterruptedDiscards(ctx, store, nil)
	require.NoError(t, err)
	require.Equal(t, 1, summary.Scanned)
	require.Zero(t, summary.Reconciled)
	require.Equal(t, 1, summary.NeedsReview)

	active, err := store.GetServerOperation(ctx, op.ID)
	require.NoError(t, err)
	require.NotNil(t, active.ActiveServer)
	require.Contains(t, active.LastError, "is not on server")
	batch, err := store.GetUpdateBatch(ctx, row.BatchID)
	require.NoError(t, err)
	require.Equal(t, storage.UpdateBatchOpen, batch.Status)
	unstaged, err := store.GetStagedContent(ctx, row.ID)
	require.NoError(t, err)
	require.Equal(t, storage.StagedStatusStaged, unstaged.Status)
	if _, err := os.Stat(filepath.Join(owner.DataPath, filepath.FromSlash(stagePath))); err != nil {
		t.Fatalf("foreign batch's staged bytes were removed: %v", err)
	}
}

// sealRetainedBatch marks a batch as a retained publication and writes its undo
// tree, the state recovery must never close over.
func sealRetainedBatch(t *testing.T, store *storage.Store, data, batchID string) string {
	t.Helper()
	now := time.Now().UTC()
	require.NoError(t, store.DB().Model(&storage.ServerUpdateBatch{}).Where("id = ?", batchID).
		Updates(map[string]any{"sealed_at": now, "published_at": now}).Error)
	undo := filepath.Join(data, ".carbon-panel", "undo", batchID)
	require.NoError(t, os.MkdirAll(undo, 0o755))
	manifest := filepath.Join(undo, "manifest.json")
	require.NoError(t, os.WriteFile(manifest, []byte("retained"), 0o644))
	return manifest
}

func requireDiscardInReview(t *testing.T, ctx context.Context, store *storage.Store, opID, cause string) {
	t.Helper()
	active, err := store.GetServerOperation(ctx, opID)
	require.NoError(t, err)
	require.NotNil(t, active.ActiveServer, "recovery must keep the discard lock")
	require.Equal(t, storage.ServerOperationPrepared, active.Phase)
	require.Contains(t, active.LastError, cause)
}

// TestRecoverInterruptedDiscardRefusesRetainedBatchTarget simulates a crash
// after a whole-batch discard journal row was inserted but before the retained
// refusal ran. Startup recovery must not close the sealed batch or remove its
// undo tree; it keeps the lock and reports the batch for review.
func TestRecoverInterruptedDiscardRefusesRetainedBatchTarget(t *testing.T) {
	ctx := context.Background()
	store, data := newStageStore(t)
	server := &storage.Server{ID: "discard-retained-batch", Name: "discard-retained-batch", DataPath: data, Status: storage.StatusStopped}
	require.NoError(t, store.CreateServer(ctx, server))
	row, err := store.AddStagedContent(ctx, &storage.StagedContentChange{
		ServerID:   server.ID,
		Kind:       storage.StagedKindFile,
		Action:     storage.StagedActionDelete,
		TargetPath: "live.txt",
		FileName:   "live.txt",
	})
	require.NoError(t, err)
	manifest := sealRetainedBatch(t, store, data, row.BatchID)
	op, _, err := store.BeginServerOperation(ctx, server.ID, server.NodeID, server.ContainerID,
		"discard-retained-batch", operation.KindDiscardBatch, operation.DiscardBatchPayload(row.BatchID))
	require.NoError(t, err)

	summary, err := RecoverInterruptedDiscards(ctx, store, nil)
	require.NoError(t, err)
	require.Equal(t, 1, summary.Scanned)
	require.Zero(t, summary.Reconciled)
	require.Equal(t, 1, summary.NeedsReview)

	batch, err := store.GetUpdateBatch(ctx, row.BatchID)
	require.NoError(t, err)
	require.Equal(t, storage.UpdateBatchOpen, batch.Status)
	require.NotNil(t, batch.SealedAt)
	require.NotNil(t, batch.PublishedAt)
	staged, err := store.GetStagedContent(ctx, row.ID)
	require.NoError(t, err)
	require.Equal(t, storage.StagedStatusStaged, staged.Status, "retained rows must not be replaced")
	require.FileExists(t, manifest, "retained undo evidence must survive recovery")
	requireDiscardInReview(t, ctx, store, op.ID, "retained")
}

// TestRecoverInterruptedDiscardItemKeepsRetainedBatchOpen simulates a crash
// during an allowed item discard on a sealed batch that still has another row.
// The item discard is applied, but recovery must leave the batch open and
// report review instead of closing the sealed publication.
func TestRecoverInterruptedDiscardItemKeepsRetainedBatchOpen(t *testing.T) {
	ctx := context.Background()
	store, data := newStageStore(t)
	server := &storage.Server{ID: "discard-retained-item", Name: "discard-retained-item", DataPath: data, Status: storage.StatusStopped}
	require.NoError(t, store.CreateServer(ctx, server))
	discardRow, err := store.AddStagedContent(ctx, &storage.StagedContentChange{
		ServerID:   server.ID,
		Kind:       storage.StagedKindFile,
		Action:     storage.StagedActionDelete,
		TargetPath: "one.txt",
		FileName:   "one.txt",
	})
	require.NoError(t, err)
	remaining, err := store.AddStagedContent(ctx, &storage.StagedContentChange{
		ServerID:   server.ID,
		Kind:       storage.StagedKindFile,
		Action:     storage.StagedActionDelete,
		TargetPath: "two.txt",
		FileName:   "two.txt",
	})
	require.NoError(t, err)
	require.Equal(t, discardRow.BatchID, remaining.BatchID)
	manifest := sealRetainedBatch(t, store, data, discardRow.BatchID)
	op, _, err := store.BeginServerOperation(ctx, server.ID, server.NodeID, server.ContainerID,
		"discard-retained-item", operation.KindDiscardBatch, operation.DiscardItemPayload(discardRow.ID))
	require.NoError(t, err)

	summary, err := RecoverInterruptedDiscards(ctx, store, nil)
	require.NoError(t, err)
	require.Equal(t, 1, summary.Scanned)
	require.Zero(t, summary.Reconciled)
	require.Equal(t, 1, summary.NeedsReview)

	discarded, err := store.GetStagedContent(ctx, discardRow.ID)
	require.NoError(t, err)
	require.Equal(t, storage.StagedStatusDiscarded, discarded.Status, "the allowed item discard still applies")
	staged, err := store.GetStagedContent(ctx, remaining.ID)
	require.NoError(t, err)
	require.Equal(t, storage.StagedStatusStaged, staged.Status)
	batch, err := store.GetUpdateBatch(ctx, discardRow.BatchID)
	require.NoError(t, err)
	require.Equal(t, storage.UpdateBatchOpen, batch.Status)
	require.NotNil(t, batch.SealedAt)
	require.FileExists(t, manifest, "the sealed batch's undo evidence must survive recovery")
	requireDiscardInReview(t, ctx, store, op.ID, "retained")
}

// TestRecoverInterruptedDiscardClosesUnretainedWholeBatch is the control: a
// normal whole-batch discard without retained evidence still completes and
// releases the lock.
func TestRecoverInterruptedDiscardClosesUnretainedWholeBatch(t *testing.T) {
	ctx := context.Background()
	store, data := newStageStore(t)
	server := &storage.Server{ID: "discard-unretained-batch", Name: "discard-unretained-batch", DataPath: data, Status: storage.StatusStopped}
	require.NoError(t, store.CreateServer(ctx, server))
	row, err := store.AddStagedContent(ctx, &storage.StagedContentChange{
		ServerID:   server.ID,
		Kind:       storage.StagedKindFile,
		Action:     storage.StagedActionDelete,
		TargetPath: "live.txt",
		FileName:   "live.txt",
	})
	require.NoError(t, err)
	op, _, err := store.BeginServerOperation(ctx, server.ID, server.NodeID, server.ContainerID,
		"discard-unretained-batch", operation.KindDiscardBatch, operation.DiscardBatchPayload(row.BatchID))
	require.NoError(t, err)

	summary, err := RecoverInterruptedDiscards(ctx, store, nil)
	require.NoError(t, err)
	require.Equal(t, 1, summary.Scanned)
	require.Equal(t, 1, summary.Reconciled)
	require.Zero(t, summary.NeedsReview)

	discarded, err := store.GetStagedContent(ctx, row.ID)
	require.NoError(t, err)
	require.Equal(t, storage.StagedStatusDiscarded, discarded.Status)
	batch, err := store.GetUpdateBatch(ctx, row.BatchID)
	require.NoError(t, err)
	require.Equal(t, storage.UpdateBatchDiscarded, batch.Status)
	open, err := store.OpenUpdateBatch(ctx, server.ID)
	require.NoError(t, err)
	require.Nil(t, open, "the discarded batch must be closed")
	finished, err := store.GetServerOperation(ctx, op.ID)
	require.NoError(t, err)
	require.Equal(t, storage.ServerOperationComplete, finished.Phase)
	require.Nil(t, finished.ActiveServer)
	active, err := store.ListActiveServerOperations(ctx)
	require.NoError(t, err)
	require.Empty(t, active)
}
