// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package services

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"

	"connectrpc.com/connect"
	storage "github.com/athNdev/carbon-panel/internal/db"
	"github.com/athNdev/carbon-panel/internal/operation"
	"github.com/athNdev/carbon-panel/internal/staging"
	v1 "github.com/athNdev/carbon-panel/pkg/proto/carbonpanel/v1"
	"gorm.io/gorm"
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
	items, err := s.batchItems(ctx, batch.ID)
	if err != nil {
		return nil, connect.NewError(connect.CodeInternal, err)
	}
	resp := &v1.GetUpdateBatchResponse{
		Open:        true,
		Window:      protoApplyWindow(batch.Window),
		IdleMinutes: int32(batch.IdleMinutes),
		Items:       items,
	}
	if batch.ApplyAt != nil {
		resp.ApplyAtUnix = batch.ApplyAt.Unix()
	}
	return connect.NewResponse(resp), nil
}

// DiscardUpdateBatch drops one staged item, or the whole batch when no item is named.
// The discard holds the shared data-write lease and the per-server operation
// lease. Its journal row records the target so a crash leaves a reconcilable
// batch: the rows are replaced before any staged byte is deleted, and startup
// finishes the discard before releasing the lock.
func (s *ConfigService) DiscardUpdateBatch(ctx context.Context, req *connect.Request[v1.DiscardUpdateBatchRequest]) (*connect.Response[v1.DiscardUpdateBatchResponse], error) {
	server, err := s.store.GetServer(ctx, req.Msg.GetServerId())
	if err != nil {
		return nil, connect.NewError(connect.CodeNotFound, errors.New("server not found"))
	}
	if req.Msg.GetItemId() == "" {
		return s.discardOpenBatch(ctx, server)
	}
	if err := s.runDiscard(ctx, server, operation.DiscardItemPayload(req.Msg.GetItemId()), func() error {
		if err := s.discardBatchItem(ctx, server, req.Msg.GetItemId()); err != nil {
			return err
		}
		return s.closeBatchIfEmpty(ctx, server.ID)
	}); err != nil {
		return nil, err
	}
	return connect.NewResponse(&v1.DiscardUpdateBatchResponse{}), nil
}

func (s *ConfigService) discardOpenBatch(ctx context.Context, server *storage.Server) (*connect.Response[v1.DiscardUpdateBatchResponse], error) {
	batch, err := s.store.OpenUpdateBatch(ctx, server.ID)
	if err != nil {
		return nil, connect.NewError(connect.CodeInternal, err)
	}
	payload := ""
	if batch != nil {
		// Refuse before taking the journal: a retained publication or applied
		// row must not leave a discard operation behind for startup recovery to
		// repeat. The in-mutation check still covers a batch that seals between
		// this read and the lease.
		if err := s.refuseRetainedDiscard(ctx, batch.ID); err != nil {
			return nil, err
		}
		payload = operation.DiscardBatchPayload(batch.ID)
	}
	// The lease and journal are taken even when no batch is open: a staged
	// publication or mod-update staging window that owns the server must refuse
	// the discard instead of letting it no-op through the middle of a write.
	// Without a batch there is no target to recover, so an empty payload keeps
	// startup reconciliation on its conservative no-target path.
	if err := s.runDiscard(ctx, server, payload, func() error {
		if batch == nil {
			return nil
		}
		return s.discardWholeBatch(ctx, server, batch.ID)
	}); err != nil {
		return nil, err
	}
	return connect.NewResponse(&v1.DiscardUpdateBatchResponse{}), nil
}

// runDiscard journals one discard and maps its result to the RPC. The target is
// recorded in the journal payload, not inferred later from the batch.
// The shared data-write lease keeps a discard from interleaving with a
// mod-update staging window, which owns the same lease while it prepares the
// batch and writes its rows.
func (s *ConfigService) runDiscard(ctx context.Context, server *storage.Server, payload string, discard func() error) error {
	releaseWrite, err := beginDataWrite(server.ID)
	if err != nil {
		return err
	}
	defer releaseWrite()
	_, err = operation.RunJournaledOutcome(ctx, s.store, s.log, server, operation.KindDiscardBatch, "", payload, func(context.Context) (bool, error) {
		return false, discard()
	})
	if err == nil {
		return nil
	}
	// Keep the typed refusal from the inner operation (for example a
	// missing item or wrong server) instead of flattening it to Internal.
	var refusal *connect.Error
	if errors.As(err, &refusal) {
		return refusal
	}
	// A concurrent staging or publication owns the server journal. The
	// discard did not run, so retrying after it finishes is valid.
	if errors.Is(err, storage.ErrActiveOperation) || errors.Is(err, operation.ErrInProgress) {
		return connect.NewError(connect.CodeAborted,
			fmt.Errorf("discard refused while another operation owns the server: %w", err))
	}
	return connect.NewError(connect.CodeInternal, err)
}

func (s *ConfigService) batchItems(ctx context.Context, batchID string) ([]*v1.StagedUpdateItem, error) {
	configs, err := s.store.ListBatchConfig(ctx, batchID)
	if err != nil {
		return nil, err
	}
	content, err := s.store.ListBatchContent(ctx, batchID)
	if err != nil {
		return nil, err
	}
	items := make([]*v1.StagedUpdateItem, 0, len(configs)+len(content))
	for _, cfg := range configs {
		items = append(items, &v1.StagedUpdateItem{
			Id:      cfg.ID,
			Kind:    "config",
			Action:  "update",
			Summary: configDiffSummary(cfg.Payload),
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

// discardWholeBatch replaces every staged row in the recorded batch and closes
// it before removing any staged byte. A crash after the replacement leaves only
// unreferenced bytes, which startup reconciliation removes.
func (s *ConfigService) discardWholeBatch(ctx context.Context, server *storage.Server, batchID string) error {
	if err := s.refuseRetainedDiscard(ctx, batchID); err != nil {
		return err
	}
	if err := s.store.DiscardUpdateBatchState(ctx, batchID); err != nil {
		return err
	}
	return s.removeDiscardedBatchBytes(ctx, server, batchID)
}

// refuseRetainedDiscard keeps a batch that still owns an acknowledged or
// unresolved publication open. Closing it would orphan its recovery tree and
// the applied rows that prove cleanup is owed, so the lifecycle retry must
// resolve it first. The check runs before any row or byte mutation.
func (s *ConfigService) refuseRetainedDiscard(ctx context.Context, batchID string) error {
	batch, err := s.store.GetUpdateBatch(ctx, batchID)
	if err != nil {
		return connect.NewError(connect.CodeInternal, err)
	}
	if batch.SealedAt != nil || batch.PublishedAt != nil {
		return connect.NewError(connect.CodeFailedPrecondition, errors.New("this update batch has a retained publication; retry the server start or restart before discarding it"))
	}
	applied, err := s.store.CountBatchContentByStatus(ctx, batch.ID, storage.StagedStatusApplied)
	if err != nil {
		return connect.NewError(connect.CodeInternal, err)
	}
	if applied > 0 {
		return connect.NewError(connect.CodeFailedPrecondition, errors.New("this update batch has published content awaiting finalization; retry the server start or restart before discarding it"))
	}
	return nil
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

func (s *ConfigService) discardBatchItem(ctx context.Context, server *storage.Server, id string) error {
	row, err := s.store.GetStagedContent(ctx, id)
	if err == nil {
		if row.ServerID != server.ID || row.Status != storage.StagedStatusStaged {
			return connect.NewError(connect.CodeNotFound, errors.New("staged item not found"))
		}
		if err := discardStagedContent(ctx, s.store, server, s.storageResolver, id); err != nil {
			return connect.NewError(connect.CodeInternal, err)
		}
		return nil
	}
	if !errors.Is(err, gorm.ErrRecordNotFound) {
		return connect.NewError(connect.CodeInternal, err)
	}
	cfg, err := s.store.GetStagedConfigChange(ctx, id)
	if err != nil || cfg.ServerID != server.ID || cfg.Status != storage.StagedStatusStaged {
		return connect.NewError(connect.CodeNotFound, errors.New("staged item not found"))
	}
	if err := s.store.DiscardStagedConfigChange(ctx, id); err != nil {
		return connect.NewError(connect.CodeInternal, err)
	}
	return nil
}

func (s *ConfigService) closeBatchIfEmpty(ctx context.Context, serverID string) error {
	batch, err := s.store.OpenUpdateBatch(ctx, serverID)
	if err != nil || batch == nil {
		return err
	}
	content, err := s.store.ListBatchContent(ctx, batch.ID)
	if err != nil {
		return err
	}
	configs, err := s.store.ListBatchConfig(ctx, batch.ID)
	if err != nil {
		return err
	}
	if len(content) > 0 || len(configs) > 0 {
		return nil
	}
	// Discarding the last staged row must not close a batch that still owns a
	// retained publication or applied content recovery. Keep it open so the
	// next lifecycle retry can finalize it without losing the undo tree.
	if batch.SealedAt != nil || batch.PublishedAt != nil {
		return nil
	}
	applied, err := s.store.CountBatchContentByStatus(ctx, batch.ID, storage.StagedStatusApplied)
	if err != nil {
		return err
	}
	if applied > 0 {
		return nil
	}
	return s.store.CloseUpdateBatch(ctx, batch.ID, storage.UpdateBatchDiscarded)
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
