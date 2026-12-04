// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package services

import (
	"context"
	"encoding/json"
	"errors"
	"sort"
	"strings"

	"connectrpc.com/connect"
	storage "github.com/athNdev/carbon-panel/internal/db"
	"github.com/athNdev/carbon-panel/internal/operation"
	"github.com/athNdev/carbon-panel/internal/staging"
	v1 "github.com/athNdev/carbon-panel/pkg/proto/carbonpanel/v1"
)

// GetUpdateBatch returns the server's open staged batch and the items in it.
func (s *ConfigService) GetUpdateBatch(ctx context.Context, req *connect.Request[v1.GetUpdateBatchRequest]) (*connect.Response[v1.GetUpdateBatchResponse], error) {
	if _, err := s.store.GetServer(ctx, req.Msg.GetServerId()); err != nil {
		return nil, connect.NewError(connect.CodeNotFound, errors.New("server not found"))
	}
	batch, err := s.store.OpenUpdateBatch(ctx, req.Msg.GetServerId())
	if err != nil {
		return nil, connect.NewError(connect.CodeInternal, err)
	}
	if batch == nil {
		return connect.NewResponse(&v1.GetUpdateBatchResponse{}), nil
	}
	resp, err := batchResponse(ctx, s.store, batch)
	if err != nil {
		return nil, err
	}
	return connect.NewResponse(resp), nil
}

// batchResponse is the single projection shared by reads, schedule edits and
// the typed runtime stage response.
func batchResponse(ctx context.Context, store *storage.Store, batch *storage.ServerUpdateBatch) (*v1.GetUpdateBatchResponse, error) {
	items, err := batchItems(ctx, store, batch.ID)
	if err != nil {
		return nil, connect.NewError(connect.CodeInternal, err)
	}
	legacyCron, err := store.HasBatchCronConfig(ctx, batch.ID)
	if err != nil {
		return nil, connect.NewError(connect.CodeInternal, err)
	}
	resp := &v1.GetUpdateBatchResponse{
		Open:        true,
		Window:      protoApplyWindow(batch.Window),
		IdleMinutes: int32(batch.IdleMinutes),
		Items:       items,
		Revision:    batch.Revision,
		LegacyCron:  legacyCron || batch.Window == string(storage.StagedApplyScheduled),
		BatchId:     batch.ID,
	}
	if batch.ApplyAt != nil {
		resp.ApplyAtUnix = batch.ApplyAt.Unix()
	}
	return resp, nil
}

// DiscardUpdateBatch drops one staged item, or the whole batch when no item is named.
// The discard holds the per-server operation lease. Its journal row records the
// target so a crash leaves a reconcilable batch: the rows are replaced before
// any staged byte is deleted, and startup finishes the discard before releasing
// the lock.
func (s *ConfigService) DiscardUpdateBatch(ctx context.Context, req *connect.Request[v1.DiscardUpdateBatchRequest]) (*connect.Response[v1.DiscardUpdateBatchResponse], error) {
	server, err := s.store.GetServer(ctx, req.Msg.GetServerId())
	if err != nil {
		return nil, connect.NewError(connect.CodeNotFound, errors.New("server not found"))
	}
	if req.Msg.GetItemId() == "" {
		return s.discardOpenBatch(ctx, server, req.Msg.GetExpectedBatchId(), req.Msg.GetExpectedBatchRevision())
	}
	if err := s.runDiscard(ctx, server, operation.DiscardItemPayload(req.Msg.GetItemId()), func() error {
		removed, err := s.store.DiscardBatchItemExpecting(ctx, server.ID, req.Msg.GetExpectedBatchId(), req.Msg.GetItemId(), req.Msg.GetExpectedBatchRevision())
		if err != nil {
			return err
		}
		if removed == nil {
			return nil
		}
		return removeStagedContentBytes(ctx, s.store, server, s.storageResolver, *removed)
	}); err != nil {
		return nil, err
	}
	return connect.NewResponse(&v1.DiscardUpdateBatchResponse{}), nil
}

func (s *ConfigService) discardOpenBatch(ctx context.Context, server *storage.Server, expectedBatchID string, expectedRevision int64) (*connect.Response[v1.DiscardUpdateBatchResponse], error) {
	if err := s.runDiscard(ctx, server, operation.DiscardBatchPayload(expectedBatchID), func() error {
		if err := s.store.DiscardOpenUpdateBatchExpecting(ctx, server.ID, expectedBatchID, expectedRevision); err != nil {
			return err
		}
		return s.removeDiscardedBatchBytes(ctx, server, expectedBatchID)
	}); err != nil {
		return nil, err
	}
	return connect.NewResponse(&v1.DiscardUpdateBatchResponse{}), nil
}

// runDiscard journals one discard and maps its result to the RPC. The target is
// recorded in the journal payload, not inferred later from the batch.
func (s *ConfigService) runDiscard(ctx context.Context, server *storage.Server, payload string, discard func() error) error {
	_, err := operation.RunJournaledOutcome(ctx, s.store, s.log, server, operation.KindDiscardBatch, "", payload, func(context.Context) (bool, error) {
		return false, discard()
	})
	if err == nil {
		return nil
	}
	var refusal *connect.Error
	if errors.As(err, &refusal) {
		return refusal
	}
	if errors.Is(err, storage.ErrUpdateBatchConflict) || errors.Is(err, storage.ErrNoOpenUpdateBatch) {
		return connect.NewError(connect.CodeFailedPrecondition, err)
	}
	if errors.Is(err, storage.ErrStagedItemNotFound) {
		return connect.NewError(connect.CodeNotFound, errors.New("staged item not found"))
	}
	return connect.NewError(connect.CodeInternal, err)
}

func batchItems(ctx context.Context, store *storage.Store, batchID string) ([]*v1.StagedUpdateItem, error) {
	configs, err := store.ListBatchConfig(ctx, batchID)
	if err != nil {
		return nil, err
	}
	content, err := store.ListBatchContent(ctx, batchID)
	if err != nil {
		return nil, err
	}
	runtimes, err := store.ListBatchRuntime(ctx, batchID)
	if err != nil {
		return nil, err
	}
	items := make([]*v1.StagedUpdateItem, 0, len(configs)+len(content)+len(runtimes))
	for _, cfg := range configs {
		items = append(items, &v1.StagedUpdateItem{
			Id:      cfg.ID,
			Kind:    "config",
			Action:  "update",
			Summary: configDiffSummary(cfg.Payload),
		})
	}
	for _, runtimeRow := range runtimes {
		items = append(items, &v1.StagedUpdateItem{
			Id:      runtimeRow.ID,
			Kind:    "runtime",
			Action:  "update",
			Summary: storage.RuntimePatchSummary(runtimeRow.Payload),
		})
	}
	for _, row := range content {
		summary := row.Action + " " + row.FileName
		if row.Kind == storage.StagedKindModpack || row.Kind == storage.StagedKindModule {
			summary = row.FileName
		}
		items = append(items, &v1.StagedUpdateItem{
			Id:      row.ID,
			Kind:    row.Kind,
			Action:  row.Action,
			Summary: summary,
		})
	}
	return items, nil
}

func (s *ConfigService) removeDiscardedBatchBytes(ctx context.Context, server *storage.Server, batchID string) error {
	rows, err := s.store.ListDiscardedBatchContent(ctx, batchID)
	if err != nil {
		return err
	}
	if len(rows) == 0 {
		return nil
	}
	acc, err := serverAccessor(ctx, s.store, server, s.storageResolver)
	if err != nil {
		return err
	}
	defer func() { _ = acc.Close() }()
	for i := range rows {
		if err := staging.RemoveStagedBytes(acc, rows[i].StagePath); err != nil {
			return err
		}
	}
	return nil
}

func configDiffSummary(payload string) string {
	var diff map[string]any
	if err := json.Unmarshal([]byte(payload), &diff); err != nil || len(diff) == 0 {
		return "config update"
	}
	keys := make([]string, 0, len(diff))
	for key := range diff {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	return "config: " + strings.Join(keys, ", ")
}

func protoApplyWindow(window string) v1.ConfigApplyWindow {
	switch storage.UpdateWindow(window) {
	case storage.UpdateWindowAtTime:
		return v1.ConfigApplyWindow_CONFIG_APPLY_WINDOW_AT_TIME
	case storage.UpdateWindowIdle:
		return v1.ConfigApplyWindow_CONFIG_APPLY_WINDOW_IDLE
	default:
		return v1.ConfigApplyWindow_CONFIG_APPLY_WINDOW_NEXT_RESTART
	}
}
