// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package services

import (
	"context"
	"testing"

	"connectrpc.com/connect"
	storage "github.com/athNdev/carbon-panel/internal/db"
	"github.com/athNdev/carbon-panel/pkg/logger"
	v1 "github.com/athNdev/carbon-panel/pkg/proto/carbonpanel/v1"
	"github.com/stretchr/testify/require"
	"google.golang.org/protobuf/proto"
)

func newRuntimeStageService(t *testing.T, server *storage.Server) (*ServerService, *storage.Store) {
	t.Helper()
	store := setupTestStore(t)
	server.NodeID = "local"
	if server.DataPath == "" {
		server.DataPath = t.TempDir()
	}
	require.NoError(t, store.CreateServer(context.Background(), server))
	require.NoError(t, store.SaveServerConfig(context.Background(), store.CreateDefaultServerConfig(server.ID)))
	return &ServerService{store: store, log: logger.New()}, store
}

func TestStageServerRuntimeUpdateNameOnlyDoesNotTouchLiveServer(t *testing.T) {
	ctx := context.Background()
	server := &storage.Server{
		ID: "runtime-stage-name", Name: "Live Name", Status: storage.StatusRunning,
		ContainerID: "container-live", MCVersion: "1.21.1", ModLoader: storage.ModLoaderFabric,
	}
	svc, store := newRuntimeStageService(t, server)

	res, err := svc.StageServerRuntimeUpdate(ctx, connect.NewRequest(&v1.StageServerRuntimeUpdateRequest{
		ServerId: server.ID,
		Patch:    &v1.ServerRuntimePatch{Name: proto.String("Scheduled Name")},
	}))
	require.NoError(t, err)
	require.True(t, res.Msg.GetStaged())
	require.True(t, res.Msg.GetBatch().GetOpen())
	require.Equal(t, v1.ConfigApplyWindow_CONFIG_APPLY_WINDOW_NEXT_RESTART, res.Msg.GetBatch().GetWindow())
	require.Len(t, res.Msg.GetBatch().GetItems(), 1)
	require.Equal(t, "runtime", res.Msg.GetBatch().GetItems()[0].GetKind())

	live, err := store.GetServer(ctx, server.ID)
	require.NoError(t, err)
	require.Equal(t, "Live Name", live.Name, "staging must not write the live display name")
	require.Equal(t, storage.StatusRunning, live.Status)
	require.Equal(t, "container-live", live.ContainerID)

	// The returned identity can be used to join the same reviewed batch.
	res, err = svc.StageServerRuntimeUpdate(ctx, connect.NewRequest(&v1.StageServerRuntimeUpdateRequest{
		ServerId:              server.ID,
		Patch:                 &v1.ServerRuntimePatch{Name: proto.String("Scheduled Name")},
		ExpectedBatchId:       res.Msg.GetBatch().GetBatchId(),
		ExpectedBatchRevision: res.Msg.GetBatch().GetRevision(),
	}))
	require.NoError(t, err)
	require.Len(t, res.Msg.GetBatch().GetItems(), 1, "an idempotent add does not duplicate the runtime item")
}

func TestStageServerRuntimeUpdateRefusesTimedWindow(t *testing.T) {
	ctx := context.Background()
	server := &storage.Server{ID: "runtime-stage-timed", Name: "Timed", Status: storage.StatusStopped}
	svc, store := newRuntimeStageService(t, server)

	_, err := svc.StageServerRuntimeUpdate(ctx, connect.NewRequest(&v1.StageServerRuntimeUpdateRequest{
		ServerId:    server.ID,
		Patch:       &v1.ServerRuntimePatch{Name: proto.String("Timed")},
		Window:      v1.ConfigApplyWindow_CONFIG_APPLY_WINDOW_AT_TIME,
		ApplyAtUnix: 1,
	}))
	require.Equal(t, connect.CodeInvalidArgument, connect.CodeOf(err))
	open, err := store.OpenUpdateBatch(ctx, server.ID)
	require.NoError(t, err)
	require.Nil(t, open)
}

func TestUpdateServerChangedStopOnlyRequiresConfirmedStop(t *testing.T) {
	ctx := context.Background()
	server := &storage.Server{
		ID: "runtime-immediate-running", Name: "Running", Status: storage.StatusRunning,
		ContainerID: "container-live", MCVersion: "1.21.1", ModLoader: storage.ModLoaderFabric,
		DockerImage: "java21",
	}
	svc, store := newRuntimeStageService(t, server)

	_, err := svc.UpdateServer(ctx, connect.NewRequest(&v1.UpdateServerRequest{
		Id:          server.ID,
		DockerImage: "java25",
	}))
	require.Equal(t, connect.CodeFailedPrecondition, connect.CodeOf(err))
	live, err := store.GetServer(ctx, server.ID)
	require.NoError(t, err)
	require.Equal(t, "java21", live.DockerImage, "the refusal happens before any writable action")
}

func TestStageServerRuntimeUpdateRequiresExplicitLoaderPinClear(t *testing.T) {
	ctx := context.Background()
	server := &storage.Server{
		ID: "runtime-stage-pin", Name: "Pin", Status: storage.StatusStopped,
		MCVersion: "1.21.1", ModLoader: storage.ModLoaderFabric, LoaderVersion: "0.16.10",
	}
	svc, _ := newRuntimeStageService(t, server)

	_, err := svc.StageServerRuntimeUpdate(ctx, connect.NewRequest(&v1.StageServerRuntimeUpdateRequest{
		ServerId: server.ID,
		Patch:    &v1.ServerRuntimePatch{ModLoader: proto.String("PAPER")},
	}))
	require.Equal(t, connect.CodeInvalidArgument, connect.CodeOf(err))
	require.Contains(t, err.Error(), "explicit loader_version clear")

	res, err := svc.StageServerRuntimeUpdate(ctx, connect.NewRequest(&v1.StageServerRuntimeUpdateRequest{
		ServerId: server.ID,
		Patch: &v1.ServerRuntimePatch{
			ModLoader:     proto.String("PAPER"),
			LoaderVersion: proto.String(""),
		},
	}))
	require.NoError(t, err)
	require.Len(t, res.Msg.GetBatch().GetItems(), 1)
}
