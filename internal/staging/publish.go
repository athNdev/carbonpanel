// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package staging

import "errors"

// PublishOutcome tells applyBatch whether a publisher failure happened before
// the container mutation was accepted or whether the daemon may already have
// accepted it.
type PublishOutcome string

const (
	// PublishDefinite means the publisher proved the mutation was rejected
	// before acceptance. The staged files, config and module rows are safe to
	// compensate exactly as before.
	PublishDefinite PublishOutcome = "definite"
	// PublishUncertain means the daemon may already have accepted the
	// replacement. Live work is retained and the journal lock reconciled
	// against the observed container identity before any retry or compensation.
	PublishUncertain PublishOutcome = "uncertain"
)

// PublishError is the typed result a Publisher returns when it cannot complete
// a container mutation. An error that is not a *PublishError is treated as a
// definite failure for compatibility with existing publishers.
type PublishError struct {
	Outcome PublishOutcome
	Err     error
}

func (e *PublishError) Error() string {
	if e == nil || e.Err == nil {
		return "staged publication failed"
	}
	return e.Err.Error()
}

func (e *PublishError) Unwrap() error {
	if e == nil {
		return nil
	}
	return e.Err
}

// DefinitePublishError records a failure proven to happen before acceptance.
func DefinitePublishError(err error) error {
	if err == nil {
		return nil
	}
	return &PublishError{Outcome: PublishDefinite, Err: err}
}

// UncertainPublishError records a failure whose daemon outcome is unknown.
func UncertainPublishError(err error) error {
	if err == nil {
		return nil
	}
	return &PublishError{Outcome: PublishUncertain, Err: err}
}

// PublishOutcomeOf reports the typed outcome of a publisher error. A plain
// error is definite: callers that never adopted the typed result keep the old
// compensation behavior. A typed error with an outcome this package does not
// recognise cannot prove the daemon rejected the mutation, so it is reported
// as uncertain and never compensates under a possible replacement.
func PublishOutcomeOf(err error) (PublishOutcome, bool) {
	var publishErr *PublishError
	if errors.As(err, &publishErr) && publishErr != nil {
		switch publishErr.Outcome {
		case PublishDefinite:
			return PublishDefinite, true
		default:
			// PublishUncertain and any unrecognised outcome.
			return PublishUncertain, true
		}
	}
	return PublishDefinite, false
}

// IsUncertainPublish reports whether err may already have been accepted.
func IsUncertainPublish(err error) bool {
	outcome, ok := PublishOutcomeOf(err)
	return ok && outcome == PublishUncertain
}
