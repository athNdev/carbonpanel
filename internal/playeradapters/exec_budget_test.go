// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package playeradapters

import (
	"context"
	"errors"
	"testing"
	"testing/synctest"
	"time"
)

// The exec adapter's ExecFunc is the sender's whole typed-action path: it may
// spend a full direct-RCON dial hop before falling back to docker exec. These
// values mirror the sender's per-hop bounds (1s RCON context, 5s exec
// fallback); the adapter budget must cover the sequence, not one hop.
const (
	senderRCONDialHop       = 1 * time.Second
	senderExecFallbackDelay = 4500 * time.Millisecond
)

// waitWithin blocks for d unless ctx expires first. It models one bounded hop
// of a sender that honours its context.
func waitWithin(ctx context.Context, d time.Duration) error {
	select {
	case <-time.After(d):
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// fallbackSequence returns an ExecFunc that burns the RCON dial hop and then
// delivers the command through a docker-exec fallback that succeeds at
// fallbackDelay (or waits for the caller's deadline when fallbackDelay <= 0).
func fallbackSequence(dialHop, fallbackDelay time.Duration) ExecFunc {
	return func(ctx context.Context, _ string) (string, error) {
		if err := waitWithin(ctx, dialHop); err != nil {
			return "", err
		}
		if fallbackDelay <= 0 {
			<-ctx.Done()
			return "", ctx.Err()
		}
		if err := waitWithin(ctx, fallbackDelay); err != nil {
			return "", err
		}
		return "", nil
	}
}

// TestExecAdapterBudgetCoversRCONDialAndFallback pins the OSS-459 fix: the
// fallback succeeds after the old 2s budget would already have expired, yet
// the adapter returns success because execCallTimeout covers both hops.
func TestExecAdapterBudgetCoversRCONDialAndFallback(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		adapter := &execAdapter{
			info:    javaInfo(),
			timeout: execCallTimeout,
			exec:    fallbackSequence(senderRCONDialHop, senderExecFallbackDelay),
		}

		started := time.Now()
		err := adapter.Kick(context.Background(), "Steve", "griefing")
		elapsed := time.Since(started)

		if err != nil {
			t.Fatalf("Kick = %v, want success after the fallback delivers", err)
		}
		// The command is delivered only after the whole sequence; the old 2s
		// budget would have cancelled it mid-fallback.
		if elapsed <= 2*time.Second {
			t.Fatalf("sequence took %s, want > 2s so the old budget cannot cover it", elapsed)
		}
		if elapsed >= execCallTimeout {
			t.Fatalf("sequence took %s, want completion inside the %s adapter budget", elapsed, execCallTimeout)
		}
	})
}

// TestExecAdapterTwoSecondBudgetDropsDeliveredFallback proves the sequence
// really outlives 2s: with the pre-fix budget the caller sees an error even
// though the fallback would have delivered the command.
func TestExecAdapterTwoSecondBudgetDropsDeliveredFallback(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		adapter := &execAdapter{
			info:    javaInfo(),
			timeout: 2 * time.Second,
			exec:    fallbackSequence(senderRCONDialHop, senderExecFallbackDelay),
		}

		started := time.Now()
		err := adapter.Kick(context.Background(), "Steve", "griefing")
		elapsed := time.Since(started)

		if !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("Kick = %v, want context.DeadlineExceeded at the old 2s budget", err)
		}
		if elapsed > 2*time.Second {
			t.Fatalf("Kick blocked for %s, want cancellation at the 2s budget", elapsed)
		}
	})
}

// TestExecAdapterFailingFallbackReturnsErrorWithinBudget checks that a
// fallback which never succeeds still returns an error at the adapter budget
// instead of hanging.
func TestExecAdapterFailingFallbackReturnsErrorWithinBudget(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		adapter := &execAdapter{
			info:    javaInfo(),
			timeout: execCallTimeout,
			exec:    fallbackSequence(senderRCONDialHop, 0),
		}

		started := time.Now()
		err := adapter.Kick(context.Background(), "Steve", "griefing")
		elapsed := time.Since(started)

		if !errors.Is(err, context.DeadlineExceeded) {
			t.Fatalf("Kick = %v, want context.DeadlineExceeded from the bounded fallback", err)
		}
		if elapsed > execCallTimeout {
			t.Fatalf("Kick blocked for %s, want no more than the %s budget", elapsed, execCallTimeout)
		}
	})
}
