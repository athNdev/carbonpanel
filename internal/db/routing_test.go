// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package db

import (
	"context"
	"errors"
	"sync"
	"testing"
)

func createRoutingTestServer(t *testing.T, store *Store, id, hostname, listenerID string) *Server {
	t.Helper()
	server := &Server{
		ID:              id,
		Name:            id,
		ModLoader:       ModLoaderVanilla,
		MCVersion:       "1.21.1",
		Status:          StatusStopped,
		Port:            25565,
		ProxyHostname:   hostname,
		ProxyListenerID: listenerID,
		DataPath:        t.TempDir(),
	}
	if err := store.CreateServer(context.Background(), server); err != nil {
		t.Fatalf("create server %s: %v", id, err)
	}
	return server
}

func TestClaimServerRoutingRejectsAnotherServersHostname(t *testing.T) {
	store := newTestStore(t)
	defer func() { _ = store.Close() }()
	ctx := context.Background()

	createRoutingTestServer(t, store, "alpha", "play.example.com", "primary")
	createRoutingTestServer(t, store, "beta", "beta.example.com", "primary")

	_, err := store.ClaimServerRouting(ctx, "beta", "play.example.com", "primary", "beta.example.com", "primary")
	if !errors.Is(err, ErrRoutingHostnameConflict) {
		t.Fatalf("claim error = %v, want ErrRoutingHostnameConflict", err)
	}
	got, getErr := store.GetServer(ctx, "beta")
	if getErr != nil {
		t.Fatal(getErr)
	}
	if got.ProxyHostname != "beta.example.com" || got.ProxyListenerID != "primary" {
		t.Fatalf("refused claim changed beta routing = %q/%q", got.ProxyHostname, got.ProxyListenerID)
	}
}

func TestClaimServerRoutingHostnameIsGlobalAcrossListeners(t *testing.T) {
	store := newTestStore(t)
	defer func() { _ = store.Close() }()
	ctx := context.Background()

	createRoutingTestServer(t, store, "alpha", "play.example.com", "primary")
	createRoutingTestServer(t, store, "beta", "beta.example.com", "secondary")

	// The proxy manager keys its route map by hostname, so a second listener
	// must not accept the same name even though the composite database index
	// would allow it.
	_, err := store.ClaimServerRouting(ctx, "beta", "play.example.com", "secondary", "beta.example.com", "secondary")
	if !errors.Is(err, ErrRoutingHostnameConflict) {
		t.Fatalf("cross-listener claim error = %v, want ErrRoutingHostnameConflict", err)
	}
}

func TestClaimServerRoutingRequiresReviewedBaseline(t *testing.T) {
	store := newTestStore(t)
	defer func() { _ = store.Close() }()
	ctx := context.Background()

	createRoutingTestServer(t, store, "alpha", "old.example.com", "primary")

	_, err := store.ClaimServerRouting(ctx, "alpha", "new.example.com", "primary", "stale.example.com", "primary")
	if !errors.Is(err, ErrRoutingClaimMoved) {
		t.Fatalf("stale claim error = %v, want ErrRoutingClaimMoved", err)
	}
	got, getErr := store.GetServer(ctx, "alpha")
	if getErr != nil {
		t.Fatal(getErr)
	}
	if got.ProxyHostname != "old.example.com" {
		t.Fatalf("refused stale claim changed hostname = %q", got.ProxyHostname)
	}
}

func TestClaimServerRoutingMovesAndClears(t *testing.T) {
	store := newTestStore(t)
	defer func() { _ = store.Close() }()
	ctx := context.Background()

	createRoutingTestServer(t, store, "alpha", "old.example.com", "primary")

	claimed, err := store.ClaimServerRouting(ctx, "alpha", "new.example.com", "secondary", "old.example.com", "primary")
	if err != nil {
		t.Fatal(err)
	}
	if claimed.ProxyHostname != "new.example.com" || claimed.ProxyListenerID != "secondary" {
		t.Fatalf("claimed routing = %q/%q", claimed.ProxyHostname, claimed.ProxyListenerID)
	}

	// A no-op against the reviewed values is stable, not a conflict.
	again, err := store.ClaimServerRouting(ctx, "alpha", "new.example.com", "secondary", "new.example.com", "secondary")
	if err != nil {
		t.Fatalf("idempotent claim: %v", err)
	}
	if again.ProxyHostname != "new.example.com" || again.ProxyListenerID != "secondary" {
		t.Fatalf("idempotent routing = %q/%q", again.ProxyHostname, again.ProxyListenerID)
	}

	// An explicit clear releases the hostname and its listener.
	cleared, err := store.ClaimServerRouting(ctx, "alpha", "", "", "new.example.com", "secondary")
	if err != nil {
		t.Fatal(err)
	}
	if cleared.ProxyHostname != "" || cleared.ProxyListenerID != "" {
		t.Fatalf("cleared routing = %q/%q", cleared.ProxyHostname, cleared.ProxyListenerID)
	}

	// The released hostname can now be claimed by a different server.
	createRoutingTestServer(t, store, "beta", "", "")
	if _, err := store.ClaimServerRouting(ctx, "beta", "new.example.com", "primary", "", ""); err != nil {
		t.Fatalf("claim released hostname: %v", err)
	}
}

func TestClaimServerRoutingUnknownServer(t *testing.T) {
	store := newTestStore(t)
	defer func() { _ = store.Close() }()

	if _, err := store.ClaimServerRouting(context.Background(), "missing", "play.example.com", "primary", "", ""); !errors.Is(err, ErrServerNotFound) {
		t.Fatalf("missing server error = %v, want ErrServerNotFound", err)
	}
}

func TestClaimServerRoutingNormalizesHostname(t *testing.T) {
	store := newTestStore(t)
	defer func() { _ = store.Close() }()
	ctx := context.Background()

	createRoutingTestServer(t, store, "alpha", "", "")

	claimed, err := store.ClaimServerRouting(ctx, "alpha", " New.Example.COM ", "primary", "", "")
	if err != nil {
		t.Fatal(err)
	}
	if claimed.ProxyHostname != "new.example.com" {
		t.Fatalf("claimed hostname = %q, want lower-case trimmed value", claimed.ProxyHostname)
	}
}

func TestClaimServerRoutingHostnameConflictIsCaseInsensitive(t *testing.T) {
	store := newTestStore(t)
	defer func() { _ = store.Close() }()
	ctx := context.Background()

	// A legacy row can hold a mixed-case value; another server must still not
	// take the same hostname.
	createRoutingTestServer(t, store, "alpha", "Play.Example.COM", "primary")
	createRoutingTestServer(t, store, "beta", "beta.example.com", "primary")

	_, err := store.ClaimServerRouting(ctx, "beta", "play.example.com", "primary", "beta.example.com", "primary")
	if !errors.Is(err, ErrRoutingHostnameConflict) {
		t.Fatalf("case-insensitive claim error = %v, want ErrRoutingHostnameConflict", err)
	}
}

func TestRestoreServerRoutingIsConditional(t *testing.T) {
	store := newTestStore(t)
	defer func() { _ = store.Close() }()
	ctx := context.Background()

	createRoutingTestServer(t, store, "alpha", "old.example.com", "primary")
	claimed, err := store.ClaimServerRouting(ctx, "alpha", "new.example.com", "secondary", "old.example.com", "primary")
	if err != nil {
		t.Fatal(err)
	}

	restored, err := store.RestoreServerRouting(ctx, "alpha", claimed.ProxyHostname, claimed.ProxyListenerID, "old.example.com", "primary")
	if err != nil {
		t.Fatal(err)
	}
	if !restored {
		t.Fatal("restore was refused while the row still held the claimed values")
	}
	got, err := store.GetServer(ctx, "alpha")
	if err != nil {
		t.Fatal(err)
	}
	if got.ProxyHostname != "old.example.com" || got.ProxyListenerID != "primary" {
		t.Fatalf("restored routing = %q/%q", got.ProxyHostname, got.ProxyListenerID)
	}

	// A later claim wins: restoring the stale claimed values must not clobber it.
	claimed, err = store.ClaimServerRouting(ctx, "alpha", "new.example.com", "secondary", "old.example.com", "primary")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.ClaimServerRouting(ctx, "alpha", "later.example.com", "secondary", claimed.ProxyHostname, claimed.ProxyListenerID); err != nil {
		t.Fatal(err)
	}
	restored, err = store.RestoreServerRouting(ctx, "alpha", claimed.ProxyHostname, claimed.ProxyListenerID, "old.example.com", "primary")
	if err != nil {
		t.Fatal(err)
	}
	if restored {
		t.Fatal("restore overwrote a later routing claim")
	}
	got, err = store.GetServer(ctx, "alpha")
	if err != nil {
		t.Fatal(err)
	}
	if got.ProxyHostname != "later.example.com" {
		t.Fatalf("later claim was clobbered: %q", got.ProxyHostname)
	}
}

func TestRestoreServerRoutingRefusesAReclaimedHostname(t *testing.T) {
	store := newTestStore(t)
	defer func() { _ = store.Close() }()
	ctx := context.Background()

	createRoutingTestServer(t, store, "alpha", "old.example.com", "primary")
	claimed, err := store.ClaimServerRouting(ctx, "alpha", "new.example.com", "secondary", "old.example.com", "primary")
	if err != nil {
		t.Fatal(err)
	}
	// The claim released old.example.com; another server takes it before the
	// failed transition tries to compensate.
	createRoutingTestServer(t, store, "beta", "", "")
	if _, err := store.ClaimServerRouting(ctx, "beta", "old.example.com", "primary", "", ""); err != nil {
		t.Fatal(err)
	}

	restored, err := store.RestoreServerRouting(ctx, "alpha", claimed.ProxyHostname, claimed.ProxyListenerID, "old.example.com", "primary")
	if err != nil {
		t.Fatal(err)
	}
	if restored {
		t.Fatal("restore stole a hostname another server had reclaimed")
	}
	got, err := store.GetServer(ctx, "alpha")
	if err != nil {
		t.Fatal(err)
	}
	if got.ProxyHostname != "new.example.com" || got.ProxyListenerID != "secondary" {
		t.Fatalf("alpha routing changed during refused restore = %q/%q", got.ProxyHostname, got.ProxyListenerID)
	}
}

func TestClaimServerRoutingConcurrentSameHostname(t *testing.T) {
	// One connection serializes the two transactions deterministically, so the
	// loser observes the winner's claim instead of a SQLite busy error.
	store := newTestStoreWithMaxConnections(t, 1)
	defer func() { _ = store.Close() }()
	ctx := context.Background()

	createRoutingTestServer(t, store, "alpha", "", "")
	createRoutingTestServer(t, store, "beta", "", "")

	start := make(chan struct{})
	errs := make(chan error, 2)
	var wg sync.WaitGroup
	for _, id := range []string{"alpha", "beta"} {
		wg.Add(1)
		go func(id string) {
			defer wg.Done()
			<-start
			_, err := store.ClaimServerRouting(ctx, id, "play.example.com", "primary", "", "")
			errs <- err
		}(id)
	}
	close(start)
	wg.Wait()
	close(errs)

	var succeeded, conflicted int
	for err := range errs {
		switch {
		case err == nil:
			succeeded++
		case errors.Is(err, ErrRoutingHostnameConflict):
			conflicted++
		default:
			t.Fatalf("unexpected concurrent claim error: %v", err)
		}
	}
	if succeeded != 1 || conflicted != 1 {
		t.Fatalf("concurrent claim outcomes: %d succeeded, %d conflicted; want 1/1", succeeded, conflicted)
	}
}
