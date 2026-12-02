// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package staging

import (
	"errors"
	"fmt"
	"testing"

	"github.com/stretchr/testify/require"
)

// PublishOutcomeOf keeps the #781 backward-compatibility contract for plain
// errors while an unrecognised outcome on a typed error must fail safe: only a
// proven rejection may compensate under a container that might already run the
// replacement.
func TestPublishOutcomeOf(t *testing.T) {
	base := errors.New("recreate failed")
	for _, tc := range []struct {
		name    string
		err     error
		outcome PublishOutcome
		ok      bool
	}{
		{name: "nil is definite and untyped", err: nil, outcome: PublishDefinite, ok: false},
		{name: "plain error keeps the legacy compensation path", err: base, outcome: PublishDefinite, ok: false},
		{name: "definite typed error", err: DefinitePublishError(base), outcome: PublishDefinite, ok: true},
		{name: "uncertain typed error", err: UncertainPublishError(base), outcome: PublishUncertain, ok: true},
		{
			name:    "unknown outcome on a typed error is uncertain",
			err:     &PublishError{Outcome: "accepted-somewhere", Err: base},
			outcome: PublishUncertain,
			ok:      true,
		},
		{
			name:    "empty outcome on a typed error is uncertain",
			err:     &PublishError{Err: base},
			outcome: PublishUncertain,
			ok:      true,
		},
		{
			name:    "wrapped definite typed error",
			err:     fmt.Errorf("publish staged batch: %w", DefinitePublishError(base)),
			outcome: PublishDefinite,
			ok:      true,
		},
		{
			name:    "wrapped unknown typed error",
			err:     fmt.Errorf("publish staged batch: %w", &PublishError{Outcome: "unknown", Err: base}),
			outcome: PublishUncertain,
			ok:      true,
		},
		{
			name:    "wrapped plain error stays untyped",
			err:     fmt.Errorf("publish staged batch: %w", base),
			outcome: PublishDefinite,
			ok:      false,
		},
		{
			name:    "typed error without a cause",
			err:     &PublishError{Outcome: PublishUncertain},
			outcome: PublishUncertain,
			ok:      true,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			outcome, ok := PublishOutcomeOf(tc.err)
			require.Equal(t, tc.outcome, outcome)
			require.Equal(t, tc.ok, ok)
			require.Equal(t, tc.ok && tc.outcome == PublishUncertain, IsUncertainPublish(tc.err))
		})
	}
}
