// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package db

import (
	"context"
	"testing"
	"time"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func createRoutingTestListener(t *testing.T, store *Store, id string, port int) {
	t.Helper()
	require.NoError(t, store.CreateProxyListener(context.Background(), &ProxyListener{
		ID:      id,
		Name:    id,
		Port:    port,
		Enabled: true,
	}))
}

// A routing change owns a listener transition, so only the next-restart window
// may hold it. Time and idle windows must refuse before creating a batch
// instead of publishing a change they cannot make live.
func TestStageServerRoutingRefusesNonRestartWindows(t *testing.T) {
	ctx := context.Background()
	store := newTestStore(t)
	defer func() { _ = store.Close() }()
	createRoutingTestListener(t, store, "primary", 25565)
	server := createRoutingTestServer(t, store, "routing-window", "play.example.com", "primary")

	when := timeNow()
	_, err := store.StageServerRoutingUpdateExpectingRevision(ctx, server.ID, map[string]any{
		routingFieldHostname: "new.example.com",
	}, UpdateWindowAtTime, &when, 0, "", 0)
	require.ErrorIs(t, err, ErrRoutingWindowUnsupported)

	_, err = store.StageServerRoutingUpdateExpectingRevision(ctx, server.ID, map[string]any{
		routingFieldHostname: "new.example.com",
	}, UpdateWindowIdle, nil, 5, "", 0)
	require.ErrorIs(t, err, ErrRoutingWindowUnsupported)

	open, err := store.OpenUpdateBatch(ctx, server.ID)
	require.NoError(t, err)
	require.Nil(t, open, "a refused routing window must not create a batch")
}

// Staging records the reviewed routing change without touching the live row.
// Applying claims it, and the previous payload lets a rollback restore the
// exact old routing.
func TestStageServerRoutingApplyAndRevert(t *testing.T) {
	ctx := context.Background()
	store := newTestStore(t)
	defer func() { _ = store.Close() }()
	createRoutingTestListener(t, store, "primary", 25565)
	createRoutingTestListener(t, store, "secondary", 25566)
	server := createRoutingTestServer(t, store, "routing-apply", "play.example.com", "primary")

	staged, err := store.StageServerRoutingUpdateExpectingRevision(ctx, server.ID, map[string]any{
		routingFieldHostname:   "new.example.com",
		routingFieldListenerID: "secondary",
	}, UpdateWindowNextRestart, nil, 0, "", 0)
	require.NoError(t, err)
	require.NotEmpty(t, staged.ID)
	assert.Equal(t, StagedStatusStaged, staged.Status)
	assert.JSONEq(t, `{"proxy_hostname":"new.example.com","proxy_listener_id":"secondary"}`, staged.Payload)
	assert.JSONEq(t, `{"proxy_hostname":"play.example.com","proxy_listener_id":"primary"}`, staged.BasePayload)

	live, err := store.GetServer(ctx, server.ID)
	require.NoError(t, err)
	assert.Equal(t, "play.example.com", live.ProxyHostname, "staging must not change the live route")
	assert.Equal(t, "primary", live.ProxyListenerID)

	batch, err := store.OpenUpdateBatch(ctx, server.ID)
	require.NoError(t, err)
	require.NotNil(t, batch)
	assert.Equal(t, string(UpdateWindowNextRestart), batch.Window)
	rows, err := store.ListBatchRouting(ctx, batch.ID)
	require.NoError(t, err)
	require.Len(t, rows, 1)

	applied, updated, err := store.ApplyStagedRoutingChange(ctx, staged.ID)
	require.NoError(t, err)
	require.NotNil(t, updated)
	assert.Equal(t, StagedStatusApplied, applied.Status)
	assert.Equal(t, "new.example.com", updated.ProxyHostname)
	assert.Equal(t, "secondary", updated.ProxyListenerID)
	assert.JSONEq(t, `{"proxy_hostname":"play.example.com","proxy_listener_id":"primary"}`, applied.PreviousPayload)

	reverted, err := store.RevertStagedRoutingApplyToStaged(ctx, staged.ID)
	require.NoError(t, err)
	assert.Equal(t, StagedStatusStaged, reverted.Status)
	restored, err := store.GetServer(ctx, server.ID)
	require.NoError(t, err)
	assert.Equal(t, "play.example.com", restored.ProxyHostname)
	assert.Equal(t, "primary", restored.ProxyListenerID)
}

// Two routing edits in the same batch merge into the one staged routing item.
// Merging back to the live values removes the item instead of publishing a
// no-op, and the empty batch closes.
func TestStageServerRoutingMergesAndRemovesNoOp(t *testing.T) {
	ctx := context.Background()
	store := newTestStore(t)
	defer func() { _ = store.Close() }()
	createRoutingTestListener(t, store, "primary", 25565)
	createRoutingTestListener(t, store, "secondary", 25566)
	server := createRoutingTestServer(t, store, "routing-merge", "play.example.com", "primary")

	first, err := store.StageServerRoutingUpdateExpectingRevision(ctx, server.ID, map[string]any{
		routingFieldHostname:   "new.example.com",
		routingFieldListenerID: "secondary",
	}, UpdateWindowNextRestart, nil, 0, "", 0)
	require.NoError(t, err)

	batch, err := store.OpenUpdateBatch(ctx, server.ID)
	require.NoError(t, err)
	require.NotNil(t, batch)

	second, err := store.StageServerRoutingUpdateExpectingRevision(ctx, server.ID, map[string]any{
		routingFieldHostname: "newer.example.com",
	}, UpdateWindowNextRestart, nil, 0, batch.ID, batch.Revision)
	require.NoError(t, err)
	require.Equal(t, first.ID, second.ID, "the batch keeps one routing item")
	assert.JSONEq(t, `{"proxy_hostname":"newer.example.com","proxy_listener_id":"secondary"}`, second.Payload)

	removed, err := store.StageServerRoutingUpdateExpectingRevision(ctx, server.ID, map[string]any{
		routingFieldHostname:   "play.example.com",
		routingFieldListenerID: "primary",
	}, UpdateWindowNextRestart, nil, 0, batch.ID, secondBatchRevision(t, store, server.ID))
	require.NoError(t, err)
	assert.Nil(t, removed, "a change back to the live routing removes the staged item")

	open, err := store.OpenUpdateBatch(ctx, server.ID)
	require.NoError(t, err)
	require.Nil(t, open, "the routing-only batch closes when its last item is a no-op")
}

func secondBatchRevision(t *testing.T, store *Store, serverID string) int64 {
	t.Helper()
	batch, err := store.OpenUpdateBatch(context.Background(), serverID)
	require.NoError(t, err)
	require.NotNil(t, batch)
	return batch.Revision
}

// A hostname owned by another server is refused before any batch exists, so a
// scheduled routing change can never collide at apply time.
func TestStageServerRoutingRefusesHostnameConflict(t *testing.T) {
	ctx := context.Background()
	store := newTestStore(t)
	defer func() { _ = store.Close() }()
	createRoutingTestListener(t, store, "primary", 25565)
	createRoutingTestServer(t, store, "routing-owner", "play.example.com", "primary")
	server := createRoutingTestServer(t, store, "routing-conflict", "other.example.com", "primary")

	_, err := store.StageServerRoutingUpdateExpectingRevision(ctx, server.ID, map[string]any{
		routingFieldHostname: "play.example.com",
	}, UpdateWindowNextRestart, nil, 0, "", 0)
	require.ErrorIs(t, err, ErrRoutingHostnameConflict)

	open, err := store.OpenUpdateBatch(ctx, server.ID)
	require.NoError(t, err)
	require.Nil(t, open)
}

// A route cannot be staged onto a listener the proxy manager will not bind.
func TestStageServerRoutingRefusesMissingOrDisabledListener(t *testing.T) {
	ctx := context.Background()
	store := newTestStore(t)
	defer func() { _ = store.Close() }()
	disabled := &ProxyListener{ID: "disabled", Name: "disabled", Port: 25567, Enabled: true}
	require.NoError(t, store.CreateProxyListener(ctx, disabled))
	require.NoError(t, store.db.WithContext(ctx).Model(&ProxyListener{}).
		Where("id = ?", "disabled").Update("enabled", false).Error)
	server := createRoutingTestServer(t, store, "routing-listener", "play.example.com", "")

	_, err := store.StageServerRoutingUpdateExpectingRevision(ctx, server.ID, map[string]any{
		routingFieldHostname:   "new.example.com",
		routingFieldListenerID: "missing",
	}, UpdateWindowNextRestart, nil, 0, "", 0)
	require.ErrorContains(t, err, `proxy listener "missing" no longer exists`)

	_, err = store.StageServerRoutingUpdateExpectingRevision(ctx, server.ID, map[string]any{
		routingFieldHostname:   "new.example.com",
		routingFieldListenerID: "disabled",
	}, UpdateWindowNextRestart, nil, 0, "", 0)
	require.ErrorContains(t, err, `proxy listener "disabled" is disabled`)

	open, err := store.OpenUpdateBatch(ctx, server.ID)
	require.NoError(t, err)
	require.Nil(t, open)
}

// An apply re-checks the base captured at staging time. A direct edit that
// moved the live route after that capture must refuse the apply and leave the
// item staged for review.
func TestApplyStagedRoutingRefusesMovedBase(t *testing.T) {
	ctx := context.Background()
	store := newTestStore(t)
	defer func() { _ = store.Close() }()
	createRoutingTestListener(t, store, "primary", 25565)
	createRoutingTestListener(t, store, "secondary", 25566)
	server := createRoutingTestServer(t, store, "routing-moved", "play.example.com", "primary")

	staged, err := store.StageServerRoutingUpdateExpectingRevision(ctx, server.ID, map[string]any{
		routingFieldHostname:   "new.example.com",
		routingFieldListenerID: "secondary",
	}, UpdateWindowNextRestart, nil, 0, "", 0)
	require.NoError(t, err)

	require.NoError(t, store.db.WithContext(ctx).Model(&Server{}).
		Where("id = ?", server.ID).
		Update("proxy_hostname", "direct.example.com").Error)

	_, _, err = store.ApplyStagedRoutingChange(ctx, staged.ID)
	require.ErrorIs(t, err, ErrRoutingClaimMoved)

	row, err := store.GetStagedRoutingChange(ctx, staged.ID)
	require.NoError(t, err)
	assert.Equal(t, StagedStatusStaged, row.Status, "a refused apply stays staged")
	live, err := store.GetServer(ctx, server.ID)
	require.NoError(t, err)
	assert.Equal(t, "direct.example.com", live.ProxyHostname, "the direct edit wins")
	assert.Equal(t, "primary", live.ProxyListenerID)
}

// Discarding the only routing item closes the batch, so the UI stops showing a
// scheduled restart with no work left.
func TestDiscardStagedRoutingClosesEmptyBatch(t *testing.T) {
	ctx := context.Background()
	store := newTestStore(t)
	defer func() { _ = store.Close() }()
	createRoutingTestListener(t, store, "primary", 25565)
	server := createRoutingTestServer(t, store, "routing-discard", "play.example.com", "primary")

	staged, err := store.StageServerRoutingUpdateExpectingRevision(ctx, server.ID, map[string]any{
		routingFieldHostname: "new.example.com",
	}, UpdateWindowNextRestart, nil, 0, "", 0)
	require.NoError(t, err)
	require.NoError(t, store.DiscardStagedRoutingChange(ctx, staged.ID))

	open, err := store.OpenUpdateBatch(ctx, server.ID)
	require.NoError(t, err)
	require.Nil(t, open)

	row, err := store.GetStagedRoutingChange(ctx, staged.ID)
	require.NoError(t, err)
	assert.Equal(t, StagedStatusDiscarded, row.Status)
}

// timeNow keeps the window-refusal test's timestamp readable.
func timeNow() time.Time {
	return time.Now().UTC()
}
