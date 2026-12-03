// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package staging

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	storage "github.com/athNdev/carbon-panel/internal/db"
	"github.com/athNdev/carbon-panel/internal/operation"
	"github.com/stretchr/testify/require"
)

type fixedObserve struct {
	observed operation.Observed
	err      error
}

func (f fixedObserve) Observe(context.Context, string, string) (operation.Observed, error) {
	return f.observed, f.err
}

func seededPublicBatch(t *testing.T, ctx context.Context, store *storage.Store, data, serverID, containerID string) (*storage.Server, *storage.ServerUpdateBatch, string) {
	t.Helper()
	server := &storage.Server{ID: serverID, Name: serverID, DataPath: data, Status: storage.StatusRunning, ContainerID: containerID}
	require.NoError(t, store.CreateServer(ctx, server))
	old := "old"
	require.NoError(t, store.DB().Create(&storage.ServerConfig{ID: server.ID, ServerID: server.ID, MOTD: &old}).Error)
	require.NoError(t, os.WriteFile(filepath.Join(data, "keep.txt"), []byte("old"), 0o644))
	when := time.Now().Add(-time.Minute).UTC()
	_, err := store.StageServerConfigUpdate(ctx, server.ID, map[string]any{"motd": "new"}, storage.UpdateWindowAtTime, &when, 0)
	require.NoError(t, err)
	batch, err := store.OpenUpdateBatch(ctx, server.ID)
	require.NoError(t, err)
	require.NotNil(t, batch)
	stageFile(t, store, data, batch.ID, server.ID, "keep.txt", "new")
	return server, batch, batch.ID
}

func requireCompensated(t *testing.T, ctx context.Context, store *storage.Store, server *storage.Server, batchID string) {
	t.Helper()
	body, err := os.ReadFile(filepath.Join(server.DataPath, "keep.txt"))
	require.NoError(t, err)
	require.Equal(t, "old", string(body))
	cfg, err := store.GetServerConfig(ctx, server.ID)
	require.NoError(t, err)
	require.NotNil(t, cfg.MOTD)
	require.Equal(t, "old", *cfg.MOTD)
	rows, err := store.ListBatchContent(ctx, batchID)
	require.NoError(t, err)
	require.Len(t, rows, 1)
	require.Equal(t, storage.StagedStatusStaged, rows[0].Status)
	configs, err := store.ListBatchConfig(ctx, batchID)
	require.NoError(t, err)
	require.Len(t, configs, 1)
	require.Equal(t, storage.StagedStatusStaged, configs[0].Status)
	require.NoDirExists(t, filepath.Join(server.DataPath, ".carbon-panel", "undo", batchID))
	active, err := store.ListActiveServerOperations(ctx)
	require.NoError(t, err)
	require.Empty(t, active, "a definite failure releases the journal lock")
}

// A failure the publisher can prove happened before Docker accepted the
// replacement must keep the existing compensation behavior.
func TestApplyBatchDefinitePreAcceptanceFailureCompensates(t *testing.T) {
	ctx := context.Background()
	store, data := newStageStore(t)
	server, batch, batchID := seededPublicBatch(t, ctx, store, data, "definite", "old")

	err := ApplyBatch(ctx, store, nil, server, *batch, func(context.Context, *storage.Server, Plan) error {
		return DefinitePublishError(errors.New("image preflight rejected before any container mutation"))
	})
	require.Error(t, err)
	requireCompensated(t, ctx, store, server, batchID)
}

// A rejected publish is also a definite pre-acceptance outcome.
func TestApplyBatchRejectedPublishCompensates(t *testing.T) {
	ctx := context.Background()
	store, data := newStageStore(t)
	server, batch, batchID := seededPublicBatch(t, ctx, store, data, "rejected", "old")

	err := ApplyBatch(ctx, store, nil, server, *batch, func(context.Context, *storage.Server, Plan) error {
		return &PublishError{Outcome: PublishDefinite, Err: errors.New("publish rejected before acceptance")}
	})
	require.Error(t, err)
	requireCompensated(t, ctx, store, server, batchID)
}

// A timeout after Docker may already have accepted the replacement must not
// restore files or config under it. The batch, undo snapshot and journal lock
// stay in place for identity reconciliation.
func TestApplyBatchAcceptedThenTimeoutRetainsRecovery(t *testing.T) {
	ctx := context.Background()
	store, data := newStageStore(t)
	server, batch, batchID := seededPublicBatch(t, ctx, store, data, "uncertain", "old")

	err := ApplyBatch(ctx, store, nil, server, *batch, func(context.Context, *storage.Server, Plan) error {
		return UncertainPublishError(errors.New("docker request timed out after the replacement may have been accepted"))
	})
	require.Error(t, err)

	body, readErr := os.ReadFile(filepath.Join(data, "keep.txt"))
	require.NoError(t, readErr)
	require.Equal(t, "new", string(body), "an uncertain publication must not restore live files")
	cfg, cfgErr := store.GetServerConfig(ctx, server.ID)
	require.NoError(t, cfgErr)
	require.NotNil(t, cfg.MOTD)
	require.Equal(t, "new", *cfg.MOTD, "an uncertain publication must not revert applied config")
	rows, rowsErr := store.ListBatchContent(ctx, batchID)
	require.NoError(t, rowsErr)
	require.Len(t, rows, 1)
	require.Equal(t, storage.StagedStatusStaged, rows[0].Status)
	open, openErr := store.OpenUpdateBatch(ctx, server.ID)
	require.NoError(t, openErr)
	require.NotNil(t, open, "the batch stays open for reconciliation")
	require.DirExists(t, filepath.Join(data, ".carbon-panel", "undo", batchID), "the undo snapshot is retained")
	active, activeErr := store.ListActiveServerOperations(ctx)
	require.NoError(t, activeErr)
	require.Len(t, active, 1)
	require.Equal(t, storage.ServerOperationExecuting, active[0].Phase)
	require.Contains(t, active[0].LastError, operation.UncertainOutcomeMarker)

	// A second attempt must not mutate while the uncertain journal lock exists.
	// The retained active-operation sentinel is an intentional hold: the sweep
	// treats a held lifecycle lock as a wait for the next tick (see lockHeld),
	// so it reports no error and leaves the batch for recovery; the retained
	// lock still prevents a blind retry.
	publishes := 0
	retryErr := Sweep(ctx, store, nil, time.Now(), nil, func(context.Context, *storage.Server, Plan) error {
		publishes++
		return nil
	})
	require.NoError(t, retryErr)
	require.Zero(t, publishes, "the retained journal lock prevents a blind retry")
}

// A recovery retry that still cannot reach the daemon must keep the batches,
// snapshot and journal lock exactly as they were. Every later attempt observes
// again; none may republish or compensate under an unknown runtime.
func TestRecoverInterruptedPublicationUnreachableDaemonRetainsReview(t *testing.T) {
	ctx := context.Background()
	store, data := newStageStore(t)
	server, batch, batchID := seededPublicBatch(t, ctx, store, data, "unreachable", "old")

	err := ApplyBatch(ctx, store, nil, server, *batch, func(context.Context, *storage.Server, Plan) error {
		return UncertainPublishError(errors.New("docker request timed out after the replacement may have been accepted"))
	})
	require.Error(t, err)

	for attempt := 0; attempt < 3; attempt++ {
		summary, err := RecoverInterruptedPublications(ctx, store, fixedObserve{err: errors.New("daemon unreachable")}, nil)
		require.NoError(t, err)
		require.Equal(t, 1, summary.NeedsReview)
		require.Zero(t, summary.Completed)
		require.Zero(t, summary.Retried)

		body, readErr := os.ReadFile(filepath.Join(data, "keep.txt"))
		require.NoError(t, readErr)
		require.Equal(t, "new", string(body), "an unobservable daemon must not restore live files")
		cfg, cfgErr := store.GetServerConfig(ctx, server.ID)
		require.NoError(t, cfgErr)
		require.NotNil(t, cfg.MOTD)
		require.Equal(t, "new", *cfg.MOTD, "an unobservable daemon must not revert applied config")
		rows, rowsErr := store.ListBatchContent(ctx, batchID)
		require.NoError(t, rowsErr)
		require.Len(t, rows, 1)
		require.Equal(t, storage.StagedStatusStaged, rows[0].Status)
		open, openErr := store.OpenUpdateBatch(ctx, server.ID)
		require.NoError(t, openErr)
		require.NotNil(t, open, "the batch stays open for a later observation")
		require.DirExists(t, filepath.Join(data, ".carbon-panel", "undo", batchID), "the undo snapshot is retained")
		active, activeErr := store.ListActiveServerOperations(ctx)
		require.NoError(t, activeErr)
		require.Len(t, active, 1, "the retained review lock is never released by a retry")
		require.Equal(t, storage.ServerOperationExecuting, active[0].Phase)
	}

	publishes := 0
	require.NoError(t, Sweep(ctx, store, nil, time.Now(), nil, func(context.Context, *storage.Server, Plan) error {
		publishes++
		return nil
	}))
	require.Zero(t, publishes, "a retained review lock prevents a republish")
}

// Recovery observes the daemon before deciding anything. A replacement with a
// new canonical id completes the batch; the original id compensates and leaves
// the batch retryable.
func TestRecoverInterruptedPublicationReconcilesIdentity(t *testing.T) {
	t.Run("recorded replacement completes", func(t *testing.T) {
		ctx := context.Background()
		store, data := newStageStore(t)
		server, batch, batchID := seededPublicBatch(t, ctx, store, data, "accepted", "old")

		err := ApplyBatch(ctx, store, nil, server, *batch, func(context.Context, *storage.Server, Plan) error {
			return UncertainPublishError(errors.New("docker request timed out after the replacement may have been accepted"))
		})
		require.Error(t, err)

		// The publisher replaces the container and durably records the new id
		// before its request times out, so recovery can prove this exact
		// identity is the replacement it created.
		require.NoError(t, store.UpdateServerContainerID(ctx, server.ID, "replacement"))

		summary, err := RecoverInterruptedPublications(ctx, store, fixedObserve{observed: operation.Observed{
			Exists: true, Running: true, ContainerID: "replacement",
		}}, nil)
		require.NoError(t, err)
		require.Equal(t, 1, summary.Completed)

		reconciled, err := store.GetServer(ctx, server.ID)
		require.NoError(t, err)
		require.Equal(t, "replacement", reconciled.ContainerID, "recovery keeps the recorded container identity")
		cfg, err := store.GetServerConfig(ctx, server.ID)
		require.NoError(t, err)
		require.NotNil(t, cfg.MOTD)
		require.Equal(t, "new", *cfg.MOTD)
		rows, err := store.ListBatchContent(ctx, batchID)
		require.NoError(t, err)
		require.Empty(t, rows)
		open, err := store.OpenUpdateBatch(ctx, server.ID)
		require.NoError(t, err)
		require.Nil(t, open, "an accepted replacement completes the batch")
		require.NoDirExists(t, filepath.Join(data, ".carbon-panel", "undo", batchID))
		active, err := store.ListActiveServerOperations(ctx)
		require.NoError(t, err)
		require.Empty(t, active)
	})

	t.Run("third identity retains lock and snapshot", func(t *testing.T) {
		ctx := context.Background()
		store, data := newStageStore(t)
		server, batch, batchID := seededPublicBatch(t, ctx, store, data, "third", "old")

		err := ApplyBatch(ctx, store, nil, server, *batch, func(context.Context, *storage.Server, Plan) error {
			return UncertainPublishError(errors.New("docker request timed out after the replacement may have been accepted"))
		})
		require.Error(t, err)
		require.NoError(t, store.UpdateServerContainerID(ctx, server.ID, "replacement"))

		// An out-of-band Docker change produced an identity that is neither the
		// journal baseline nor the replacement the publisher recorded. Treating
		// it as acceptance would delete the only rollback evidence.
		summary, err := RecoverInterruptedPublications(ctx, store, fixedObserve{observed: operation.Observed{
			Exists: true, Running: true, ContainerID: "third-identity",
		}}, nil)
		require.NoError(t, err)
		require.Equal(t, 1, summary.NeedsReview)
		require.Zero(t, summary.Completed)
		require.Zero(t, summary.Retried)

		reconciled, err := store.GetServer(ctx, server.ID)
		require.NoError(t, err)
		require.Equal(t, "replacement", reconciled.ContainerID, "a third identity must not overwrite the recorded replacement")
		body, err := os.ReadFile(filepath.Join(data, "keep.txt"))
		require.NoError(t, err)
		require.Equal(t, "new", string(body))
		cfg, err := store.GetServerConfig(ctx, server.ID)
		require.NoError(t, err)
		require.NotNil(t, cfg.MOTD)
		require.Equal(t, "new", *cfg.MOTD)
		rows, err := store.ListBatchContent(ctx, batchID)
		require.NoError(t, err)
		require.Len(t, rows, 1)
		require.Equal(t, storage.StagedStatusStaged, rows[0].Status)
		open, err := store.OpenUpdateBatch(ctx, server.ID)
		require.NoError(t, err)
		require.NotNil(t, open, "the batch stays open")
		require.DirExists(t, filepath.Join(data, ".carbon-panel", "undo", batchID), "the undo snapshot is retained")
		active, err := store.ListActiveServerOperations(ctx)
		require.NoError(t, err)
		require.Len(t, active, 1)
		require.Equal(t, storage.ServerOperationExecuting, active[0].Phase)
	})

	t.Run("original container retained", func(t *testing.T) {
		ctx := context.Background()
		store, data := newStageStore(t)
		server, batch, batchID := seededPublicBatch(t, ctx, store, data, "retry", "old")

		err := ApplyBatch(ctx, store, nil, server, *batch, func(context.Context, *storage.Server, Plan) error {
			return UncertainPublishError(errors.New("docker request timed out before acceptance was observed"))
		})
		require.Error(t, err)

		summary, err := RecoverInterruptedPublications(ctx, store, fixedObserve{observed: operation.Observed{
			Exists: true, Running: true, ContainerID: "old",
		}}, nil)
		require.NoError(t, err)
		require.Equal(t, 1, summary.Retried)

		requireCompensated(t, ctx, store, server, batchID)
		open, err := store.OpenUpdateBatch(ctx, server.ID)
		require.NoError(t, err)
		require.NotNil(t, open, "the batch remains retryable")

		publishes := 0
		require.NoError(t, Sweep(ctx, store, nil, time.Now(), nil, func(context.Context, *storage.Server, Plan) error {
			publishes++
			return nil
		}))
		require.Equal(t, 1, publishes)
		body, err := os.ReadFile(filepath.Join(data, "keep.txt"))
		require.NoError(t, err)
		require.Equal(t, "new", string(body))
		cfg, err := store.GetServerConfig(ctx, server.ID)
		require.NoError(t, err)
		require.NotNil(t, cfg.MOTD)
		require.Equal(t, "new", *cfg.MOTD)
		open, err = store.OpenUpdateBatch(ctx, server.ID)
		require.NoError(t, err)
		require.Nil(t, open)
	})
}
