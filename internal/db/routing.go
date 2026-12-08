// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package db

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"gorm.io/gorm"
)

var (
	// ErrRoutingHostnameConflict reports a player-facing hostname already owned
	// by another server. Routing hostnames are a global claim across listeners:
	// the proxy manager keys its route map by hostname, so two listeners must
	// not accept the same value.
	ErrRoutingHostnameConflict = errors.New("proxy hostname already claimed by another server")

	// ErrRoutingClaimMoved reports that the server's routing values changed
	// after the caller read them, so the requested transition would overwrite a
	// concurrent edit. The caller refreshes and reviews again.
	ErrRoutingClaimMoved = errors.New("routing changed since it was reviewed")
)

// ClaimServerRouting atomically compares the server's routing values with the
// reviewed baseline and writes the new hostname/listener. It is the write seam
// for both the direct routing path and a staged routing publisher; it only
// touches the two routing columns and never recreates a container.
//
// The hostname is claimed globally, not per listener: an empty hostname releases
// the claim, and a non-empty hostname is refused while any other server owns it.
// The conditional UPDATE re-checks the baseline and the claim in the same write,
// so a concurrent claim cannot be accepted between a read and the write.
//
// The claimed hostname is trimmed and lower-cased here, matching the direct
// path's normalization, so a mixed-case caller cannot store a distinct value.
func (s *Store) ClaimServerRouting(ctx context.Context, serverID, hostname, listenerID, expectedHostname, expectedListenerID string) (*Server, error) {
	var claimed *Server
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var claimErr error
		claimed, claimErr = claimServerRoutingTx(tx, serverID, hostname, listenerID, expectedHostname, expectedListenerID)
		return claimErr
	})
	if err != nil {
		return nil, err
	}
	return claimed, nil
}

// claimServerRoutingTx is ClaimServerRouting inside a caller-owned
// transaction. A staged publisher needs the routing write to commit together
// with the staged row's applied marker, so it uses this form instead of nesting
// a second transaction.
func claimServerRoutingTx(tx *gorm.DB, serverID, hostname, listenerID, expectedHostname, expectedListenerID string) (*Server, error) {
	if strings.TrimSpace(serverID) == "" {
		return nil, errors.New("server id is required")
	}
	hostname = strings.ToLower(strings.TrimSpace(hostname))
	listenerID = strings.TrimSpace(listenerID)
	expectedHostname = strings.TrimSpace(expectedHostname)
	expectedListenerID = strings.TrimSpace(expectedListenerID)
	if (hostname == "") != (listenerID == "") {
		return nil, errors.New("proxy hostname and listener must be set or cleared together")
	}

	var current Server
	if err := tx.First(&current, "id = ?", serverID).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return nil, ErrServerNotFound
		}
		return nil, err
	}
	if current.ProxyHostname != expectedHostname || current.ProxyListenerID != expectedListenerID {
		return nil, fmt.Errorf("%w: expected %q/%q, found %q/%q",
			ErrRoutingClaimMoved, expectedHostname, expectedListenerID,
			current.ProxyHostname, current.ProxyListenerID)
	}
	if current.ProxyHostname == hostname && current.ProxyListenerID == listenerID {
		return &current, nil
	}
	if hostname != "" {
		var owned int64
		if err := tx.Model(&Server{}).
			Where("id <> ? AND LOWER(proxy_hostname) = ?", serverID, hostname).
			Count(&owned).Error; err != nil {
			return nil, err
		}
		if owned > 0 {
			return nil, fmt.Errorf("%w: %s", ErrRoutingHostnameConflict, hostname)
		}
	}

	query := tx.Model(&Server{}).
		Where("id = ? AND proxy_hostname = ? AND proxy_listener_id = ?",
			serverID, expectedHostname, expectedListenerID)
	if hostname != "" {
		// Re-check the global claim inside the write itself. SQLite
		// serializes writers, so the subquery sees the winning claim.
		query = query.Where(
			"NOT EXISTS (SELECT 1 FROM servers WHERE servers.id <> ? AND LOWER(servers.proxy_hostname) = ?)",
			serverID, hostname)
	}
	result := query.Updates(map[string]any{
		"proxy_hostname":    hostname,
		"proxy_listener_id": listenerID,
		"updated_at":        time.Now(),
	})
	if result.Error != nil {
		return nil, result.Error
	}
	if result.RowsAffected != 1 {
		// The write lost either the baseline or the claim. Classify from a
		// fresh read so the caller gets a retryable conflict, not a silent
		// success.
		var now Server
		if err := tx.First(&now, "id = ?", serverID).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return nil, ErrServerNotFound
			}
			return nil, err
		}
		if hostname != "" {
			var owned int64
			if err := tx.Model(&Server{}).
				Where("id <> ? AND LOWER(proxy_hostname) = ?", serverID, hostname).
				Count(&owned).Error; err != nil {
				return nil, err
			}
			if owned > 0 {
				return nil, fmt.Errorf("%w: %s", ErrRoutingHostnameConflict, hostname)
			}
		}
		return nil, fmt.Errorf("%w: expected %q/%q, found %q/%q",
			ErrRoutingClaimMoved, expectedHostname, expectedListenerID,
			now.ProxyHostname, now.ProxyListenerID)
	}

	var updated Server
	if err := tx.First(&updated, "id = ?", serverID).Error; err != nil {
		return nil, err
	}
	return &updated, nil
}

// RestoreServerRouting puts back the reviewed pre-claim routing after a definite
// failure. It is bounded in both dimensions: the conditional write applies only
// while the row still holds the values this request claimed, and it refuses to
// take back a hostname another server has claimed in the meantime. The bool
// reports whether the restore was applied; false means a later edit won and
// reconciliation owns the outcome.
func (s *Store) RestoreServerRouting(ctx context.Context, serverID, claimedHostname, claimedListenerID, restoreHostname, restoreListenerID string) (bool, error) {
	if strings.TrimSpace(serverID) == "" {
		return false, errors.New("server id is required")
	}
	claimedHostname = strings.TrimSpace(claimedHostname)
	claimedListenerID = strings.TrimSpace(claimedListenerID)
	restoreHostname = strings.TrimSpace(restoreHostname)
	restoreListenerID = strings.TrimSpace(restoreListenerID)
	if (restoreHostname == "") != (restoreListenerID == "") {
		return false, errors.New("proxy hostname and listener must be set or cleared together")
	}

	query := s.db.WithContext(ctx).Model(&Server{}).
		Where("id = ? AND proxy_hostname = ? AND proxy_listener_id = ?",
			serverID, claimedHostname, claimedListenerID)
	if restoreHostname != "" {
		query = query.Where(
			"NOT EXISTS (SELECT 1 FROM servers WHERE servers.id <> ? AND LOWER(servers.proxy_hostname) = ?)",
			serverID, strings.ToLower(restoreHostname))
	}
	result := query.Updates(map[string]any{
		"proxy_hostname":    restoreHostname,
		"proxy_listener_id": restoreListenerID,
		"updated_at":        time.Now(),
	})
	if result.Error != nil {
		return false, result.Error
	}
	return result.RowsAffected == 1, nil
}
