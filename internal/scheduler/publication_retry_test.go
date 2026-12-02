// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package scheduler

import (
	"context"
	"errors"
	"testing"
	"time"

	storage "github.com/athNdev/carbon-panel/internal/db"
	"github.com/athNdev/carbon-panel/internal/nodestorage"
	"github.com/athNdev/carbon-panel/internal/operation"
	"github.com/athNdev/carbon-panel/internal/staging"
	"github.com/athNdev/carbon-panel/pkg/logger"
)

// A startup pass that leaves a staged publication for review arms a bounded
// retry. The tick may attempt it once per delay and never spins.
func TestPublicationRecoveryRetryIsBoundedAndSpaced(t *testing.T) {
	store := setupTestStore(t)
	t.Cleanup(func() { _ = store.Close() })
	s := NewScheduler(store, nil, nil, nil, nil, logger.New())

	calls := 0
	s.recoverPublications = func(context.Context, *storage.Store, operation.Observer, *logger.Logger, ...*nodestorage.Resolver) (staging.PublicationRecoverySummary, error) {
		calls++
		return staging.PublicationRecoverySummary{Scanned: 1, NeedsReview: 1}, nil
	}

	start := time.Now()
	s.publicationRecoveryRetries = publicationRecoveryMaxRetries
	s.publicationRecoveryNext = start.Add(publicationRecoveryRetryDelay)

	s.retryStagedPublications(context.Background(), start)
	s.retryStagedPublications(context.Background(), start.Add(publicationRecoveryRetryDelay-time.Millisecond))
	if calls != 0 {
		t.Fatalf("retried %d times before the delay elapsed", calls)
	}

	for i := 0; i < publicationRecoveryMaxRetries+2; i++ {
		at := start.Add(publicationRecoveryRetryDelay * time.Duration(i+1))
		s.retryStagedPublications(context.Background(), at)
	}
	if calls != publicationRecoveryMaxRetries {
		t.Fatalf("attempts = %d, want the bounded %d", calls, publicationRecoveryMaxRetries)
	}
	if s.publicationRecoveryRetries != 0 {
		t.Fatalf("remaining retries = %d after the bound", s.publicationRecoveryRetries)
	}
}

// A retry that observes a definite outcome stops immediately instead of
// spending the remaining attempts.
func TestPublicationRecoveryRetryStopsWhenNothingNeedsReview(t *testing.T) {
	store := setupTestStore(t)
	t.Cleanup(func() { _ = store.Close() })
	s := NewScheduler(store, nil, nil, nil, nil, logger.New())

	calls := 0
	s.recoverPublications = func(context.Context, *storage.Store, operation.Observer, *logger.Logger, ...*nodestorage.Resolver) (staging.PublicationRecoverySummary, error) {
		calls++
		return staging.PublicationRecoverySummary{Scanned: 1, Retried: 1}, nil
	}
	start := time.Now()
	s.publicationRecoveryRetries = publicationRecoveryMaxRetries
	s.publicationRecoveryNext = start

	s.retryStagedPublications(context.Background(), start)
	if calls != 1 {
		t.Fatalf("attempts = %d, want 1", calls)
	}
	next := start.Add(publicationRecoveryRetryDelay)
	s.retryStagedPublications(context.Background(), next)
	if calls != 1 {
		t.Fatalf("attempts = %d after the review cleared, want 1", calls)
	}
}

// A retry that returns an error spends exactly one armed attempt: the remaining
// bounded retries stay armed, the next slot advances by a full delay, and the
// arm is not cleared as if the pass had succeeded.
func TestPublicationRecoveryRetryConsumesOneAttemptOnError(t *testing.T) {
	store := setupTestStore(t)
	t.Cleanup(func() { _ = store.Close() })
	s := NewScheduler(store, nil, nil, nil, nil, logger.New())

	calls := 0
	s.recoverPublications = func(context.Context, *storage.Store, operation.Observer, *logger.Logger, ...*nodestorage.Resolver) (staging.PublicationRecoverySummary, error) {
		calls++
		return staging.PublicationRecoverySummary{Scanned: 1, NeedsReview: 1}, errors.New("daemon unreachable")
	}
	start := time.Now()
	s.publicationRecoveryRetries = publicationRecoveryMaxRetries
	s.publicationRecoveryNext = start

	s.retryStagedPublications(context.Background(), start)
	if calls != 1 {
		t.Fatalf("attempts = %d, want 1", calls)
	}
	if s.publicationRecoveryRetries != publicationRecoveryMaxRetries-1 {
		t.Fatalf("remaining retries = %d, want %d", s.publicationRecoveryRetries, publicationRecoveryMaxRetries-1)
	}
	wantNext := start.Add(publicationRecoveryRetryDelay)
	if !s.publicationRecoveryNext.Equal(wantNext) {
		t.Fatalf("next retry = %v, want %v", s.publicationRecoveryNext, wantNext)
	}

	// The next slot is still armed and spaced by a full delay.
	s.retryStagedPublications(context.Background(), start.Add(time.Millisecond))
	if calls != 1 {
		t.Fatalf("attempts = %d before the next delay, want 1", calls)
	}
	s.retryStagedPublications(context.Background(), wantNext)
	if calls != 2 {
		t.Fatalf("attempts = %d after the next delay, want 2", calls)
	}
	if s.publicationRecoveryRetries != publicationRecoveryMaxRetries-2 {
		t.Fatalf("remaining retries = %d, want %d", s.publicationRecoveryRetries, publicationRecoveryMaxRetries-2)
	}
}

// Startup arms the retry only when the one-shot pass failed or left work for
// review; a clean pass spends no later attempts.
func TestArmPublicationRecoveryRetryOnlyAfterUnresolvedStartupPass(t *testing.T) {
	s := NewScheduler(nil, nil, nil, nil, nil, logger.New())

	s.publicationRecoveryRetries = 99
	s.armPublicationRecoveryRetry(staging.PublicationRecoverySummary{Scanned: 1, Completed: 1}, nil)
	if s.publicationRecoveryRetries != 0 {
		t.Fatalf("clean startup armed %d retries", s.publicationRecoveryRetries)
	}

	before := time.Now()
	s.armPublicationRecoveryRetry(staging.PublicationRecoverySummary{Scanned: 1, NeedsReview: 1}, nil)
	if s.publicationRecoveryRetries != publicationRecoveryMaxRetries {
		t.Fatalf("review startup armed %d retries, want %d", s.publicationRecoveryRetries, publicationRecoveryMaxRetries)
	}
	if s.publicationRecoveryNext.Before(before.Add(publicationRecoveryRetryDelay)) {
		t.Fatalf("retry scheduled too early: %v", s.publicationRecoveryNext)
	}
}

// The due-task tick is the retry clock, and it runs recovery before the sweep
// so a compensated batch is retryable in the same pass.
func TestDueTickDrivesOnePublicationRecoveryRetry(t *testing.T) {
	store := setupTestStore(t)
	t.Cleanup(func() { _ = store.Close() })
	s := NewScheduler(store, nil, nil, nil, nil, logger.New())

	calls := 0
	s.recoverPublications = func(context.Context, *storage.Store, operation.Observer, *logger.Logger, ...*nodestorage.Resolver) (staging.PublicationRecoverySummary, error) {
		calls++
		return staging.PublicationRecoverySummary{Scanned: 1, NeedsReview: 1}, nil
	}
	s.publicationRecoveryRetries = 1
	s.publicationRecoveryNext = time.Now().Add(-time.Second)

	s.checkAndRunDueTasks()
	if calls != 1 {
		t.Fatalf("tick attempts = %d, want 1", calls)
	}
}
