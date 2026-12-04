// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package db

import (
	"context"
	"testing"

	"github.com/stretchr/testify/require"
)

// Backup policy fields live in ScheduledTask.Config, not the Server row or
// ServerConfig. The merged typed batch contract only names Server runtime
// fields, so a policy patch is refused before it can create or join a batch.
func TestTypedRuntimeContractRefusesBackupPolicyFields(t *testing.T) {
	ctx := context.Background()
	store, server := newRuntimeTestStore(t, "backup-policy-refusal")

	_, err := store.StageServerRuntimeUpdateExpectingRevision(ctx, server.ID, map[string]any{
		"retention_days": 14,
	}, UpdateWindowNextRestart, nil, 0, "", 0)
	require.ErrorIs(t, err, ErrInvalidRuntimePatch)
	require.ErrorContains(t, err, "unknown runtime field")

	open, err := store.OpenUpdateBatch(ctx, server.ID)
	require.NoError(t, err)
	require.Nil(t, open, "a refused backup policy patch must not create a batch")
}

// The task editor is the backup policy destination. Updating it is immediate:
// it must not create a staged batch or any staged row.
func TestBackupPolicyEditStaysImmediateAndOutsideTheBatch(t *testing.T) {
	ctx := context.Background()
	store, server := newRuntimeTestStore(t, "backup-policy-immediate")

	task := &ScheduledTask{
		ServerID: server.ID,
		Name:     "Nightly world backup",
		TaskType: TaskTypeBackup,
		Status:   TaskStatusEnabled,
		Schedule: ScheduleTypeInterval,
		Config:   `{"retention_days":7,"min_backups":1,"max_backups":10,"stop_for_backup":false}`,
	}
	require.NoError(t, store.CreateScheduledTask(ctx, task))

	task.Config = `{"retention_days":14,"min_backups":2,"max_backups":5,"stop_for_backup":true}`
	require.NoError(t, store.UpdateScheduledTask(ctx, task))

	live, err := store.GetScheduledTask(ctx, task.ID)
	require.NoError(t, err)
	require.JSONEq(t, task.Config, live.Config)

	open, err := store.OpenUpdateBatch(ctx, server.ID)
	require.NoError(t, err)
	require.Nil(t, open, "a backup policy edit must not open an update batch")

	configs, err := store.ListStagedConfigChanges(ctx, server.ID, "")
	require.NoError(t, err)
	require.Empty(t, configs)

	runtimes, err := store.ListStagedRuntimeChanges(ctx, server.ID, "")
	require.NoError(t, err)
	require.Empty(t, runtimes)

	content, err := store.ListStagedContent(ctx, server.ID)
	require.NoError(t, err)
	require.Empty(t, content)
}

// A policy field cannot be smuggled into an existing typed runtime item. The
// refusal leaves the reviewed runtime item, batch revision and live task
// untouched, so there is no cross-domain item to apply or roll back.
func TestBackupPolicyCannotJoinAnExistingTypedRuntimeBatch(t *testing.T) {
	ctx := context.Background()
	store, server := newRuntimeTestStore(t, "backup-policy-mixed")

	task := &ScheduledTask{
		ServerID: server.ID,
		Name:     "Hourly backup",
		TaskType: TaskTypeBackup,
		Status:   TaskStatusEnabled,
		Schedule: ScheduleTypeInterval,
		Config:   `{"retention_days":7,"min_backups":1,"max_backups":10}`,
	}
	require.NoError(t, store.CreateScheduledTask(ctx, task))

	_, err := store.StageServerRuntimeUpdateExpectingRevision(ctx, server.ID, map[string]any{
		RuntimeFieldName: "Renamed",
	}, UpdateWindowNextRestart, nil, 0, "", 0)
	require.NoError(t, err)

	batch, err := store.OpenUpdateBatch(ctx, server.ID)
	require.NoError(t, err)
	require.NotNil(t, batch)

	_, err = store.StageServerRuntimeUpdateExpectingRevision(ctx, server.ID, map[string]any{
		"retention_days": 14,
	}, UpdateWindowNextRestart, nil, 0, batch.ID, batch.Revision)
	require.ErrorIs(t, err, ErrInvalidRuntimePatch)
	require.ErrorContains(t, err, "unknown runtime field")

	refreshed, err := store.GetUpdateBatch(ctx, batch.ID)
	require.NoError(t, err)
	require.Equal(t, batch.Revision, refreshed.Revision, "a refused policy patch must not retarget the batch")

	runtimes, err := store.ListBatchRuntime(ctx, batch.ID)
	require.NoError(t, err)
	require.Len(t, runtimes, 1)
	require.JSONEq(t, `{"name":"Renamed"}`, runtimes[0].Payload)

	live, err := store.GetScheduledTask(ctx, task.ID)
	require.NoError(t, err)
	require.JSONEq(t, task.Config, live.Config, "the immediate task config is not a batch destination")
}
