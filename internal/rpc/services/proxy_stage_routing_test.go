// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package services

import (
	"context"
	"testing"

	"connectrpc.com/connect"
	"github.com/athNdev/carbon-panel/internal/config"
	storage "github.com/athNdev/carbon-panel/internal/db"
	"github.com/athNdev/carbon-panel/internal/proxy"
	"github.com/athNdev/carbon-panel/pkg/logger"
	v1 "github.com/athNdev/carbon-panel/pkg/proto/carbonpanel/v1"
	"github.com/google/uuid"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func newRoutingRPCFixture(t *testing.T, id, hostname, listenerID string) *storage.Store {
	t.Helper()
	store := setupTestStore(t)
	t.Cleanup(func() { _ = store.Close() })
	require.NoError(t, store.CreateServer(context.Background(), &storage.Server{
		ID: id, Name: id, NodeID: "node", ModLoader: storage.ModLoaderVanilla,
		MCVersion: "1.21.1", Status: storage.StatusStopped,
		Port: 25565, Memory: 1024, DataPath: t.TempDir(),
		ProxyHostname: hostname, ProxyListenerID: listenerID,
	}))
	return store
}

func openRoutingRPCBatch(t *testing.T, store *storage.Store, serverID string) *storage.ServerUpdateBatch {
	t.Helper()
	key := serverID
	batch := &storage.ServerUpdateBatch{
		ID:       uuid.NewString(),
		ServerID: serverID,
		OpenKey:  &key,
		Window:   string(storage.UpdateWindowNextRestart),
		Status:   storage.UpdateBatchOpen,
	}
	require.NoError(t, store.DB().Create(batch).Error)
	return batch
}

func createRoutingRPCListener(t *testing.T, store *storage.Store, id string, port int) {
	t.Helper()
	require.NoError(t, store.CreateProxyListener(context.Background(), &storage.ProxyListener{
		ID: id, Name: id, Port: port, Enabled: true,
	}))
}

// A listener change needs a replacement container, so it can only be held for
// the next restart. The RPC stages it into the existing batch and says plainly
// that the live route did not move.
func TestStageServerRoutingHoldsListenerChangeInExistingBatch(t *testing.T) {
	ctx := context.Background()
	store := newRoutingRPCFixture(t, "stage-ok", "play.example.com", "primary")
	createRoutingRPCListener(t, store, "primary", 25565)
	createRoutingRPCListener(t, store, "secondary", 25566)
	batch := openRoutingRPCBatch(t, store, "stage-ok")

	svc := NewProxyService(store, nil, nil, nil, nil, nil, logger.New())
	resp, err := svc.StageServerRouting(ctx, connect.NewRequest(&v1.StageServerRoutingRequest{
		ServerId:              "stage-ok",
		ProxyHostname:         "NEW.example.com",
		ProxyListenerId:       "secondary",
		ExpectedBatchId:       batch.ID,
		ExpectedBatchRevision: batch.Revision,
	}))
	require.NoError(t, err)
	assert.Equal(t, "new.example.com", resp.Msg.GetHostname())
	assert.Equal(t, "secondary", resp.Msg.GetProxyListenerId())
	assert.Equal(t, batch.ID, resp.Msg.GetBatchId())
	assert.NotEmpty(t, resp.Msg.GetItemId())
	assert.Contains(t, resp.Msg.GetStatus(), "live route is unchanged")

	live, err := store.GetServer(ctx, "stage-ok")
	require.NoError(t, err)
	assert.Equal(t, "play.example.com", live.ProxyHostname, "staging must not claim the live route")
	assert.Equal(t, "primary", live.ProxyListenerID)

	rows, err := store.ListBatchRouting(ctx, batch.ID)
	require.NoError(t, err)
	require.Len(t, rows, 1)
	assert.JSONEq(t, `{"proxy_hostname":"new.example.com","proxy_listener_id":"secondary"}`, rows[0].Payload)
}

// A hostname-only rename can take effect live. Scheduling it would claim a
// restart it does not need, so the RPC refuses and points at the live save.
func TestStageServerRoutingRefusesLiveCapableChange(t *testing.T) {
	ctx := context.Background()
	store := newRoutingRPCFixture(t, "stage-live", "old.example.com", "primary")
	createRoutingRPCListener(t, store, "primary", 25565)
	batch := openRoutingRPCBatch(t, store, "stage-live")

	svc := NewProxyService(store, nil, nil, nil, nil, nil, logger.New())
	_, err := svc.StageServerRouting(ctx, connect.NewRequest(&v1.StageServerRoutingRequest{
		ServerId:        "stage-live",
		ProxyHostname:   "new.example.com",
		ProxyListenerId: "primary",
		ExpectedBatchId: batch.ID,
	}))
	require.Error(t, err)
	assert.Equal(t, connect.CodeFailedPrecondition, connect.CodeOf(err))
	assert.Contains(t, err.Error(), "can take effect live")

	rows, err := store.ListBatchRouting(ctx, batch.ID)
	require.NoError(t, err)
	assert.Empty(t, rows)
}

// Scheduling requires an existing next-restart batch; it must not create one
// implicitly and surprise the user with a restart they did not review.
func TestStageServerRoutingRequiresExistingBatch(t *testing.T) {
	ctx := context.Background()
	store := newRoutingRPCFixture(t, "stage-nobatch", "play.example.com", "primary")
	createRoutingRPCListener(t, store, "primary", 25565)
	createRoutingRPCListener(t, store, "secondary", 25566)

	svc := NewProxyService(store, nil, nil, nil, nil, nil, logger.New())
	_, err := svc.StageServerRouting(ctx, connect.NewRequest(&v1.StageServerRoutingRequest{
		ServerId:        "stage-nobatch",
		ProxyHostname:   "new.example.com",
		ProxyListenerId: "secondary",
	}))
	require.Error(t, err)
	assert.Equal(t, connect.CodeFailedPrecondition, connect.CodeOf(err))
	assert.Contains(t, err.Error(), "no scheduled next-restart batch is open")

	open, err := store.OpenUpdateBatch(ctx, "stage-nobatch")
	require.NoError(t, err)
	assert.Nil(t, open, "a refused schedule must not create a batch")
}

// The conflicting hostname is refused at the shared pre-check, before staging.
func TestStageServerRoutingRefusesHostnameConflict(t *testing.T) {
	ctx := context.Background()
	store := newRoutingRPCFixture(t, "stage-owner", "play.example.com", "primary")
	createRoutingRPCListener(t, store, "primary", 25565)
	createRoutingRPCListener(t, store, "secondary", 25566)
	require.NoError(t, store.CreateServer(ctx, &storage.Server{
		ID: "stage-other", Name: "stage-other", NodeID: "node", ModLoader: storage.ModLoaderVanilla,
		MCVersion: "1.21.1", Status: storage.StatusStopped,
		Port: 25566, Memory: 1024, DataPath: t.TempDir(),
		ProxyHostname: "other.example.com", ProxyListenerID: "primary",
	}))
	batch := openRoutingRPCBatch(t, store, "stage-other")

	svc := NewProxyService(store, nil, nil, nil, nil, nil, logger.New())
	_, err := svc.StageServerRouting(ctx, connect.NewRequest(&v1.StageServerRoutingRequest{
		ServerId:        "stage-other",
		ProxyHostname:   "play.example.com",
		ProxyListenerId: "primary",
		ExpectedBatchId: batch.ID,
	}))
	require.Error(t, err)
	assert.Equal(t, connect.CodeAlreadyExists, connect.CodeOf(err))

	rows, err := store.ListBatchRouting(ctx, batch.ID)
	require.NoError(t, err)
	assert.Empty(t, rows)
}

// A live save whose listener never reports the new route must fail honestly
// and restore the reviewed hostname. The response must not say the routing took
// effect when no proxy instance accepted it.
func TestUpdateServerRoutingReportsListenerFailure(t *testing.T) {
	ctx := context.Background()
	store := newRoutingRPCFixture(t, "live-fail", "old.example.com", "primary")
	cfg := &config.Config{}
	cfg.Proxy.Enabled = true
	manager := proxy.NewManager(store, cfg, logger.New())

	svc := NewProxyService(store, nil, nil, manager, cfg, nil, logger.New())
	resp, err := svc.UpdateServerRouting(ctx, connect.NewRequest(&v1.UpdateServerRoutingRequest{
		ServerId:        "live-fail",
		ProxyHostname:   "new.example.com",
		ProxyListenerId: "primary",
	}))
	require.Error(t, err)
	require.Nil(t, resp)
	assert.Equal(t, connect.CodeUnavailable, connect.CodeOf(err))
	assert.Contains(t, err.Error(), "did not report a route")

	live, err := store.GetServer(ctx, "live-fail")
	require.NoError(t, err)
	assert.Equal(t, "old.example.com", live.ProxyHostname,
		"a listener that did not apply the route must not leave the new claim stored")
	assert.Equal(t, "primary", live.ProxyListenerID)
}
