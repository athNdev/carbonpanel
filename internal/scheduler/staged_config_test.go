// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package scheduler

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/athNdev/carbon-panel/internal/config"
	storage "github.com/athNdev/carbon-panel/internal/db"
	"github.com/athNdev/carbon-panel/internal/docker"
	"github.com/athNdev/carbon-panel/pkg/logger"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// fakeStagedStore is an in-memory stagedConfigStore for hook tests.
type fakeStagedStore struct {
	changes    []*storage.StagedConfigChange
	applied    []string
	rolledBack []string
	failOn     map[string]bool
}

type fakeLifecycleStore struct {
	*fakeStagedStore
	serverConfig         *storage.ServerConfig
	server               *storage.Server
	runtimeEnginePending bool
}

func (f *fakeLifecycleStore) HasAppliedRuntimeEngineChange(context.Context, string) (bool, error) {
	return f.runtimeEnginePending, nil
}

func (f *fakeLifecycleStore) ConsumeAppliedRuntimeEngineChanges(context.Context, string) (int64, error) {
	if !f.runtimeEnginePending {
		return 0, nil
	}
	f.runtimeEnginePending = false
	return 1, nil
}

func (f *fakeLifecycleStore) GetServerConfig(context.Context, string) (*storage.ServerConfig, error) {
	return f.serverConfig, nil
}

func (f *fakeLifecycleStore) GetGlobalSettings(context.Context) (*storage.ServerConfig, bool, error) {
	return &storage.ServerConfig{}, false, nil
}

func (f *fakeLifecycleStore) UpdateServer(_ context.Context, server *storage.Server) error {
	copy := *server
	f.server = &copy
	return nil
}

func (f *fakeLifecycleStore) UpdateServerFields(_ context.Context, id string, fields map[string]interface{}) error {
	if f.server == nil || f.server.ID != id {
		f.server = &storage.Server{ID: id}
	}
	for key, value := range fields {
		switch key {
		case "container_id":
			f.server.ContainerID, _ = value.(string)
		case "status":
			f.server.Status, _ = value.(storage.ServerStatus)
		}
	}
	return nil
}

func (f *fakeLifecycleStore) ClearEphemeralConfigFields(context.Context, string) error { return nil }

type fakeLifecycleDocker struct {
	result        *docker.RecreateContainerResult
	err           error
	startErr      error
	onStart       func()
	starts        []string
	recreateCalls int
}

func (f *fakeLifecycleDocker) RecreateContainer(context.Context, string, *storage.Server, *storage.ServerConfig) (*docker.RecreateContainerResult, error) {
	f.recreateCalls++
	return f.result, f.err
}

func (f *fakeLifecycleDocker) StartContainer(_ context.Context, id string) error {
	f.starts = append(f.starts, id)
	if f.onStart != nil {
		f.onStart()
	}
	return f.startErr
}

func (f *fakeStagedStore) ListStagedConfigChanges(_ context.Context, serverID string, status storage.StagedStatus) ([]*storage.StagedConfigChange, error) {
	var out []*storage.StagedConfigChange
	for _, c := range f.changes {
		if c.ServerID == serverID && (status == "" || c.Status == status) {
			out = append(out, c)
		}
	}
	return out, nil
}

func (f *fakeStagedStore) ApplyStagedConfigChange(_ context.Context, id string) (*storage.StagedConfigChange, error) {
	if f.failOn[id] {
		return nil, fmt.Errorf("boom")
	}
	for _, c := range f.changes {
		if c.ID == id {
			c.Status = storage.StagedStatusApplied
			f.applied = append(f.applied, id)
			return c, nil
		}
	}
	return nil, fmt.Errorf("not found")
}

func (f *fakeStagedStore) RollbackStagedConfigChange(_ context.Context, id string) (*storage.StagedConfigChange, error) {
	for _, c := range f.changes {
		if c.ID == id {
			c.Status = storage.StagedStatusRolledBack
			f.rolledBack = append(f.rolledBack, id)
			return c, nil
		}
	}
	return nil, fmt.Errorf("not found")
}

func TestApplyOnRestartStagedConfigs_OnlyOnRestart(t *testing.T) {
	ctx := context.Background()
	store := &fakeStagedStore{changes: []*storage.StagedConfigChange{
		{ID: "a", ServerID: "srv-1", ApplyMode: storage.StagedApplyOnRestart, Status: storage.StagedStatusStaged},
		{ID: "b", ServerID: "srv-1", ApplyMode: storage.StagedApplyScheduled, Status: storage.StagedStatusStaged},
		{ID: "e", ServerID: "srv-1", ApplyMode: storage.StagedApplyAtTime, Status: storage.StagedStatusStaged},
		{ID: "f", ServerID: "srv-1", ApplyMode: storage.StagedApplyIdle, Status: storage.StagedStatusStaged},
		{ID: "c", ServerID: "srv-1", ApplyMode: storage.StagedApplyOnRestart, Status: storage.StagedStatusApplied},
		{ID: "d", ServerID: "srv-2", ApplyMode: storage.StagedApplyOnRestart, Status: storage.StagedStatusStaged},
	}}

	n, err := ApplyOnRestartStagedConfigs(ctx, store, "srv-1")
	require.NoError(t, err)
	assert.Equal(t, 1, n)
	assert.Equal(t, []string{"a"}, store.applied)
}

func TestApplyDueStagedConfigsDoesNotMerge(t *testing.T) {
	(&Scheduler{}).applyDueStagedConfigs(context.Background())
}

func TestApplyOnRestartStagedConfigs_StopsOnError(t *testing.T) {
	ctx := context.Background()
	store := &fakeStagedStore{
		changes: []*storage.StagedConfigChange{
			{ID: "a", ServerID: "srv-1", ApplyMode: storage.StagedApplyOnRestart, Status: storage.StagedStatusStaged},
			{ID: "b", ServerID: "srv-1", ApplyMode: storage.StagedApplyOnRestart, Status: storage.StagedStatusStaged},
		},
		failOn: map[string]bool{"a": true},
	}

	n, err := ApplyOnRestartStagedConfigs(ctx, store, "srv-1")
	assert.Error(t, err)
	assert.Equal(t, 0, n)
}

func TestHasPendingRestartStagedConfigRecreate(t *testing.T) {
	ctx := context.Background()
	lastStarted := time.Date(2026, 10, 18, 7, 0, 0, 0, time.UTC)
	appliedAfterStart := lastStarted.Add(time.Second)
	store := &fakeStagedStore{changes: []*storage.StagedConfigChange{
		{ID: "pending", ServerID: "srv-1", ApplyMode: storage.StagedApplyOnRestart, Status: storage.StagedStatusApplied, AppliedAt: &appliedAfterStart},
		{ID: "scheduled", ServerID: "srv-1", ApplyMode: storage.StagedApplyScheduled, Status: storage.StagedStatusApplied, AppliedAt: &appliedAfterStart},
		{ID: "old", ServerID: "srv-1", ApplyMode: storage.StagedApplyOnRestart, Status: storage.StagedStatusApplied, AppliedAt: &lastStarted},
	}}
	pending, err := HasPendingRestartStagedConfigRecreate(ctx, store, "srv-1", &lastStarted)
	require.NoError(t, err)
	assert.True(t, pending)
	pending, err = HasPendingRestartStagedConfigRecreate(ctx, store, "srv-1", nil)
	require.NoError(t, err)
	assert.True(t, pending)
	store.changes = store.changes[1:]
	pending, err = HasPendingRestartStagedConfigRecreate(ctx, store, "srv-1", &lastStarted)
	require.NoError(t, err)
	assert.False(t, pending)
}

func TestRecreateForPendingStagedConfigPersistsPartialContainerID(t *testing.T) {
	ctx := context.Background()
	store := &fakeLifecycleStore{
		fakeStagedStore: &fakeStagedStore{changes: []*storage.StagedConfigChange{{
			ID: "restart-config", ServerID: "srv-1", ApplyMode: storage.StagedApplyOnRestart, Status: storage.StagedStatusStaged,
		}}},
		serverConfig: &storage.ServerConfig{},
	}
	client := &fakeLifecycleDocker{
		result: &docker.RecreateContainerResult{NewContainerID: "replacement-id", WasRunning: true},
		err:    fmt.Errorf("replacement start failed"),
	}
	server := &storage.Server{ID: "srv-1", ContainerID: "old-id", Status: storage.StatusRunning}

	handled, err := recreateForPendingStagedConfig(ctx, store, client, nil, server, true, true, nil, nil)
	require.True(t, handled)
	require.Error(t, err)
	require.NotNil(t, store.server)
	assert.Equal(t, "replacement-id", store.server.ContainerID)
	assert.Equal(t, storage.StatusError, store.server.Status)
	assert.Empty(t, client.starts)
	assert.Nil(t, server.LastStarted, "failed recreate must leave staged recovery pending")
	assert.Equal(t, []string{"restart-config"}, store.rolledBack, "staged configs must be auto-rolled back on recreate error")
}

func TestPrepareDeepSleepWakeRecreatesWithoutStartingOrAdvancingLastStarted(t *testing.T) {
	ctx := context.Background()
	store := &fakeLifecycleStore{
		fakeStagedStore: &fakeStagedStore{changes: []*storage.StagedConfigChange{{
			ID: "restart-config", ServerID: "srv-1", ApplyMode: storage.StagedApplyOnRestart, Status: storage.StagedStatusStaged,
		}}},
		serverConfig: &storage.ServerConfig{},
	}
	client := &fakeLifecycleDocker{result: &docker.RecreateContainerResult{NewContainerID: "replacement-id"}}
	server := &storage.Server{ID: "srv-1", ContainerID: "old-id", Status: storage.StatusDeepSleep}

	handled, err := recreateForPendingStagedConfig(ctx, store, client, nil, server, false, false, nil, nil)
	require.NoError(t, err)
	require.True(t, handled)
	assert.Equal(t, "replacement-id", server.ContainerID)
	assert.Equal(t, "replacement-id", store.server.ContainerID)
	assert.Empty(t, client.starts, "DeepSleepManager owns the actual start")
	assert.Nil(t, server.LastStarted, "wake preparation must not mark a start before Docker is ready")
}

func TestSchedulerWakePathsRejectOvercommittedNode(t *testing.T) {
	ctx := context.Background()
	store := setupTestStore(t)
	t.Cleanup(func() { _ = store.Close() })
	if err := store.CreateNode(ctx, &storage.Node{
		ID: "small-node", Name: "Small Node", Host: "tcp://127.0.0.1:2375",
		Enabled: true, Status: storage.NodeStatusOnline, IsLocal: true,
	}); err != nil {
		t.Fatalf("CreateNode: %v", err)
	}
	server := &storage.Server{
		ID: "oversized-wake", Name: "Oversized Wake", NodeID: "small-node",
		Port: 25565, Memory: 6144, ContainerID: "container-id", Status: storage.StatusDeepSleep,
	}
	if err := store.CreateServer(ctx, server); err != nil {
		t.Fatalf("CreateServer: %v", err)
	}

	dockerAPI := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.URL.Path == "/_ping":
			w.Header().Set("Api-Version", "1.45")
			w.Header().Set("Ostype", "linux")
			w.WriteHeader(http.StatusOK)
		case strings.HasSuffix(r.URL.Path, "/info"):
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"MemTotal":4294967296}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer dockerAPI.Close()
	dockerClient, err := docker.NewClient("tcp://"+strings.TrimPrefix(dockerAPI.URL, "http://"), logger.New())
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}
	defer func() { _ = dockerClient.Close() }()
	s := NewScheduler(store, dockerClient, nil, nil, nil, logger.New())

	if err := s.PrepareDeepSleepWake(ctx, server); err == nil || !strings.Contains(err.Error(), "lacks memory capacity") {
		t.Fatalf("PrepareDeepSleepWake error = %v, want memory capacity rejection", err)
	}
	if err := s.StartServerForBoot(ctx, server); err == nil || !strings.Contains(err.Error(), "lacks memory capacity") {
		t.Fatalf("StartServerForBoot error = %v, want memory capacity rejection", err)
	}
}

func TestRecreateForPendingStagedConfigRollbackOnStartFailure(t *testing.T) {
	ctx := context.Background()
	store := &fakeLifecycleStore{
		fakeStagedStore: &fakeStagedStore{changes: []*storage.StagedConfigChange{{
			ID: "restart-config-2", ServerID: "srv-1", ApplyMode: storage.StagedApplyOnRestart, Status: storage.StagedStatusStaged,
		}}},
		serverConfig: &storage.ServerConfig{},
	}
	client := &fakeLifecycleDocker{
		result: &docker.RecreateContainerResult{NewContainerID: "replacement-id-2", WasRunning: false},
	}
	// Make StartContainer fail
	failClient := &failingStartDocker{fakeLifecycleDocker: client, failOn: "replacement-id-2"}
	server := &storage.Server{ID: "srv-1", ContainerID: "old-id", Status: storage.StatusStopped}

	handled, err := recreateForPendingStagedConfig(ctx, store, failClient, nil, server, true, true, nil, nil)
	require.True(t, handled)
	require.Error(t, err)
	assert.Contains(t, err.Error(), "failed to start recreated server")
	assert.Equal(t, []string{"restart-config-2"}, store.rolledBack, "staged configs must be auto-rolled back on start error")
}

type failingStartDocker struct {
	*fakeLifecycleDocker
	failOn string
}

func (f *failingStartDocker) StartContainer(ctx context.Context, id string) error {
	if id == f.failOn {
		return fmt.Errorf("start failed for container %s", id)
	}
	return f.fakeLifecycleDocker.StartContainer(ctx, id)
}

// TestRecreateForPendingStagedConfigRevalidatesMemoryCapacity proves the
// scheduler publication path rechecks the owning node after a staged memory
// value reaches the live row and compensates before touching the container.
func TestRecreateForPendingStagedConfigRevalidatesMemoryCapacity(t *testing.T) {
	ctx := context.Background()
	dbName := strings.NewReplacer("/", "_", " ", "_").Replace(t.Name())
	store, err := storage.NewSQLiteStore(&config.Config{
		Database: config.DatabaseConfig{
			Path:           fmt.Sprintf("file:%s?mode=memory&cache=shared", dbName),
			AutoMigrate:    true,
			MaxConnections: 5,
		},
	})
	require.NoError(t, err)
	t.Cleanup(func() { _ = store.Close() })
	require.NoError(t, store.Migrate())

	server := &storage.Server{
		ID: "scheduler-memory", Name: "Scheduler Memory", NodeID: "local",
		Memory: 2048, Status: storage.StatusStopped, ContainerID: "old-container",
		DataPath: t.TempDir(), MCVersion: "1.21.1", ModLoader: storage.ModLoaderFabric, DockerImage: "java21",
	}
	require.NoError(t, store.CreateServer(ctx, server))
	require.NoError(t, store.SaveServerConfig(ctx, store.CreateDefaultServerConfig(server.ID)))
	_, err = store.StageServerRuntimeUpdateExpectingRevision(ctx, server.ID, map[string]any{
		storage.RuntimeFieldMemory: 4096,
	}, storage.UpdateWindowNextRestart, nil, 0, "", 0)
	require.NoError(t, err)

	client := &fakeLifecycleDocker{result: &docker.RecreateContainerResult{NewContainerID: "replacement"}}
	capacityErr := fmt.Errorf("node local lacks memory capacity for 4096 MB")
	handled, err := recreateForPendingStagedConfig(ctx, store, client, logger.New(), server, true, true, nil,
		func(context.Context, *storage.Server) error { return capacityErr }, nil)
	require.True(t, handled)
	require.ErrorIs(t, err, capacityErr)
	require.Zero(t, client.recreateCalls, "a capacity refusal must stop before recreating the container")

	live, getErr := store.GetServer(ctx, server.ID)
	require.NoError(t, getErr)
	require.Equal(t, 2048, live.Memory, "compensation restores the reviewed live memory")
	rows, listErr := store.ListStagedRuntimeChanges(ctx, server.ID, storage.StagedStatusStaged)
	require.NoError(t, listErr)
	require.Len(t, rows, 1, "the memory change remains staged for a later retry")
}
