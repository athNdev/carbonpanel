// SPDX-License-Identifier: MPL-2.0
package services

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"connectrpc.com/connect"
	storage "github.com/athNdev/carbon-panel/internal/db"
	"github.com/athNdev/carbon-panel/internal/docker"
	v1 "github.com/athNdev/carbon-panel/pkg/proto/carbonpanel/v1"
	"github.com/stretchr/testify/require"
)

// TestManualRecreateConsumesAppliedRuntimeMarker proves the crash-window marker
// is cleared by a successful manual recreate, so later lifecycle calls replace
// the container exactly once.
func TestManualRecreateConsumesAppliedRuntimeMarker(t *testing.T) {
	ctx := context.Background()
	var creates atomic.Int32
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.URL.Path == "/_ping":
			w.Header().Set("Api-Version", "1.45")
			w.Header().Set("Ostype", "linux")
		case strings.HasSuffix(r.URL.Path, "/info"):
			_, _ = w.Write([]byte(`{"MemTotal":17179869184}`))
		case strings.Contains(r.URL.Path, "/images/") && strings.HasSuffix(r.URL.Path, "/json"):
			_, _ = w.Write([]byte(`{"Id":"sha256:fixture"}`))
		case strings.HasSuffix(r.URL.Path, "/containers/json"):
			_, _ = w.Write([]byte(`[]`))
		case strings.HasSuffix(r.URL.Path, "/containers/original/json"):
			_, _ = w.Write([]byte(`{"Id":"original","Name":"/original","State":{"Running":true,"Status":"running"}}`))
		case strings.HasSuffix(r.URL.Path, "/containers/replacement/json"):
			_, _ = w.Write([]byte(`{"Id":"replacement","Name":"/replacement","State":{"Running":true,"Status":"running"}}`))
		case strings.HasSuffix(r.URL.Path, "/containers/create"):
			creates.Add(1)
			w.WriteHeader(http.StatusCreated)
			_, _ = w.Write([]byte(`{"Id":"replacement"}`))
		case strings.HasSuffix(r.URL.Path, "/wait"):
			_, _ = w.Write([]byte(`{"StatusCode":0}`))
		case r.Method == http.MethodPost || r.Method == http.MethodDelete:
			w.WriteHeader(http.StatusNoContent)
		default:
			http.NotFound(w, r)
		}
	}))
	defer api.Close()

	svc, _ := newDockerPrivilegeTestService(t)
	_ = svc.docker.Close()
	client, err := docker.NewClient("tcp://"+strings.TrimPrefix(api.URL, "http://"), svc.log)
	require.NoError(t, err)
	defer func() { _ = client.Close() }()
	svc.docker, svc.pool = client, nil
	ensureLocalTestNode(t, svc.store, "test-node")

	started := time.Now().Add(-time.Hour).Truncate(time.Second)
	server := &storage.Server{
		ID: "runtime-marker-recreate", Name: "Runtime Marker", NodeID: "test-node",
		ContainerID: "original", Status: storage.StatusRunning, DataPath: t.TempDir(), Port: 25752, Memory: 1024,
		MCVersion: "1.21.1", ModLoader: storage.ModLoaderFabric, LoaderVersion: "0.16.10", DockerImage: "java21",
		LastStarted: &started,
	}
	require.NoError(t, svc.store.CreateServer(ctx, server))
	require.NoError(t, svc.store.SaveServerConfig(ctx, svc.store.CreateDefaultServerConfig(server.ID)))

	row, err := svc.store.StageServerRuntimeUpdateExpectingRevision(ctx, server.ID, map[string]any{
		storage.RuntimeFieldMCVersion: "1.20.6",
	}, storage.UpdateWindowNextRestart, nil, 0, "", 0)
	require.NoError(t, err)
	_, _, err = svc.store.ApplyStagedRuntimeChange(ctx, row.ID)
	require.NoError(t, err)
	pending, err := svc.store.HasAppliedRuntimeEngineChange(ctx, server.ID)
	require.NoError(t, err)
	require.True(t, pending)

	_, err = svc.RecreateServer(ctxWithRole("operator"), connect.NewRequest(&v1.RecreateServerRequest{Id: server.ID}))
	require.NoError(t, err)
	require.EqualValues(t, 1, creates.Load())

	pending, err = svc.store.HasAppliedRuntimeEngineChange(ctx, server.ID)
	require.NoError(t, err)
	require.False(t, pending, "the manual recreate consumes the crash-window marker")
	consumed, err := svc.store.GetStagedRuntimeChange(ctx, row.ID)
	require.NoError(t, err)
	require.Equal(t, storage.StagedStatusConsumed, consumed.Status)

	_, err = svc.StartServer(ctxWithRole("operator"), connect.NewRequest(&v1.StartServerRequest{Id: server.ID}))
	require.NoError(t, err)
	_, err = svc.RestartServer(ctxWithRole("operator"), connect.NewRequest(&v1.RestartServerRequest{Id: server.ID}))
	require.NoError(t, err)
	require.EqualValues(t, 1, creates.Load(), "a later Start/Restart must not replace the container again")
}

func TestDiscardUpdateBatchRefusesAppliedEngineRuntimeMarker(t *testing.T) {
	ctx := context.Background()
	svc, store := setupConfigTestService(t)
	server := &storage.Server{ID: "runtime-marker-discard", Name: "Runtime Marker", Status: storage.StatusStopped}
	require.NoError(t, store.CreateServer(ctx, server))
	require.NoError(t, store.SaveServerConfig(ctx, store.CreateDefaultServerConfig(server.ID)))

	row, err := store.StageServerRuntimeUpdateExpectingRevision(ctx, server.ID, map[string]any{
		storage.RuntimeFieldMCVersion: "1.20.6",
	}, storage.UpdateWindowNextRestart, nil, 0, "", 0)
	require.NoError(t, err)
	_, _, err = store.ApplyStagedRuntimeChange(ctx, row.ID)
	require.NoError(t, err)
	batch, err := store.OpenUpdateBatch(ctx, server.ID)
	require.NoError(t, err)
	require.NotNil(t, batch)

	svc.SetEnforcer(runtimeBatchAuthorizer{allow: true})
	userCtx := ctxWithRole("operator")
	_, err = svc.DiscardUpdateBatch(userCtx, connect.NewRequest(&v1.DiscardUpdateBatchRequest{
		ServerId:              server.ID,
		ExpectedBatchId:       batch.ID,
		ExpectedBatchRevision: batch.Revision,
	}))
	require.Equal(t, connect.CodeFailedPrecondition, connect.CodeOf(err), "the RPC reports the applied marker refusal")
	require.Contains(t, err.Error(), "applied runtime engine change")

	pending, err := store.HasAppliedRuntimeEngineChange(ctx, server.ID)
	require.NoError(t, err)
	require.True(t, pending, "the marker survives the refused discard")
	open, err := store.OpenUpdateBatch(ctx, server.ID)
	require.NoError(t, err)
	require.NotNil(t, open)
}
