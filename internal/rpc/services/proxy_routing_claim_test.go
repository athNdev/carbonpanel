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
)

// TestUpdateServerRoutingClaimsHostnameGlobally covers the reviewed-routing
// claim on the direct path: a second server cannot take a hostname another
// server already owns, even on another listener, and a refusal leaves the
// refused row untouched.
func TestUpdateServerRoutingClaimsHostnameGlobally(t *testing.T) {
	store := setupTestStore(t)
	defer func() { _ = store.Close() }()
	ctx := context.Background()

	create := func(id, hostname, listenerID string) {
		t.Helper()
		server := &storage.Server{
			ID: id, Name: id, NodeID: "node", ModLoader: storage.ModLoaderVanilla,
			MCVersion: "1.21.1", Status: storage.StatusStopped,
			Port: 25565, Memory: 1024, DataPath: t.TempDir(),
			ProxyHostname: hostname, ProxyListenerID: listenerID,
		}
		if err := store.CreateServer(ctx, server); err != nil {
			t.Fatalf("create %s: %v", id, err)
		}
	}
	create("alpha", "play.example.com", "primary")
	create("beta", "beta.example.com", "secondary")

	svc := NewProxyService(store, nil, nil, nil, nil, nil, logger.New())
	_, err := svc.UpdateServerRouting(ctx, connect.NewRequest(&v1.UpdateServerRoutingRequest{
		ServerId:        "beta",
		ProxyHostname:   "play.example.com",
		ProxyListenerId: "secondary",
	}))
	if err == nil || connect.CodeOf(err) != connect.CodeAlreadyExists {
		t.Fatalf("cross-listener routing error = %v, want already-exists", err)
	}
	got, getErr := store.GetServer(ctx, "beta")
	if getErr != nil {
		t.Fatal(getErr)
	}
	if got.ProxyHostname != "beta.example.com" || got.ProxyListenerID != "secondary" {
		t.Fatalf("refused routing changed beta = %q/%q", got.ProxyHostname, got.ProxyListenerID)
	}
}

// TestUpdateServerRoutingHostnameOnlyStillClaims proves a hostname-only move
// (no container recreation) still writes through the claim seam and keeps the
// listener it did not change.
func TestUpdateServerRoutingHostnameOnlyStillClaims(t *testing.T) {
	store := setupTestStore(t)
	defer func() { _ = store.Close() }()
	ctx := context.Background()

	server := &storage.Server{
		ID: "alpha", Name: "alpha", NodeID: "node", ModLoader: storage.ModLoaderVanilla,
		MCVersion: "1.21.1", Status: storage.StatusStopped,
		Port: 25565, Memory: 1024, DataPath: t.TempDir(),
		ProxyHostname: "old.example.com", ProxyListenerID: "primary",
	}
	if err := store.CreateServer(ctx, server); err != nil {
		t.Fatal(err)
	}

	svc := NewProxyService(store, nil, nil, nil, nil, nil, logger.New())
	resp, err := svc.UpdateServerRouting(ctx, connect.NewRequest(&v1.UpdateServerRoutingRequest{
		ServerId:      "alpha",
		ProxyHostname: "NEW.Example.com",
	}))
	if err != nil {
		t.Fatal(err)
	}
	if resp.Msg.GetHostname() != "new.example.com" || resp.Msg.GetProxyListenerId() != "primary" {
		t.Fatalf("response = %q/%q", resp.Msg.GetHostname(), resp.Msg.GetProxyListenerId())
	}
	got, getErr := store.GetServer(ctx, "alpha")
	if getErr != nil {
		t.Fatal(getErr)
	}
	if got.ProxyHostname != "new.example.com" || got.ProxyListenerID != "primary" {
		t.Fatalf("stored routing = %q/%q", got.ProxyHostname, got.ProxyListenerID)
	}
}
