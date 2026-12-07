// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package health

import (
	"fmt"
	"net/http"
	"time"
)

// The readiness projection is an additive contract. It does not replace the
// lightweight /readyz probe or the layered /health/detail snapshot:
//
//   - Ready means the API can answer requests (process + database).
//   - RuntimeReady means Docker answered recently; it says nothing about
//     whether a particular game can be joined.
//   - A per-server game check is healthy only with fresh join evidence. A
//     running container by itself is not playability evidence.
//
// Every check carries its observation time, age and maximum accepted age. An
// observation older than that maximum is reported unknown even if its last
// state was healthy. Consumers must branch on status rather than assuming a
// 200 response makes every layer ready; the 200 only means the API is ready.
//
// This intentionally uses names (not the aggregate snapshot's normalized
// layers) so operators can act on one server or one dependency at a time.

// ReadinessCheck is one independently actionable observation.
type ReadinessCheck struct {
	Name          string    `json:"name"`
	Status        State     `json:"status"`
	Fresh         bool      `json:"fresh"`
	Source        string    `json:"source,omitempty"`
	ObservedAt    time.Time `json:"observedAt,omitempty"`
	AgeSeconds    int64     `json:"ageSeconds"`
	MaxAgeSeconds int64     `json:"maxAgeSeconds"`
	Reason        string    `json:"reason,omitempty"`
}

// Readiness is the structured readiness projection.
//
// Ready is deliberately narrower than Status: it is the API's ability to
// serve (process and database), while Status folds in runtime and per-server
// game observations. A Docker outage must be visible in RuntimeReady and in
// the docker check without making the API look unavailable.
type Readiness struct {
	Status                   State            `json:"status"`
	Ready                    bool             `json:"ready"`
	RuntimeReady             bool             `json:"runtimeReady"`
	CheckedAt                time.Time        `json:"checkedAt"`
	MaxObservationAgeSeconds int64            `json:"maxObservationAgeSeconds"`
	Checks                   []ReadinessCheck `json:"checks"`
	Servers                  GameSummary      `json:"servers"`
}

// HTTPStatus maps the projection to a status code. Only API readiness (the
// process and database) is allowed to fail the response: remote Docker nodes,
// starting servers and unobserved games are reported in the body, not by
// taking the API out of rotation.
func (r Readiness) HTTPStatus() int {
	if r.Ready {
		return http.StatusOK
	}
	return http.StatusServiceUnavailable
}

// ComputeReadiness derives the structured readiness projection. It shares the
// same observations as Compute, so it adds no new probes and no new failure
// modes. Callers must supply observation timestamps: a state without one is
// treated as unknown, never as fresh.
func ComputeReadiness(in Input) Readiness {
	checkedAt, staleAfter, _, sweepIsFresh := observationWindow(in)
	maxAgeSeconds := int64(staleAfter / time.Second)

	process := ReadinessCheck{
		Name:          "process",
		Status:        StateOK,
		Fresh:         true,
		Source:        SourceProcess,
		ObservedAt:    checkedAt,
		AgeSeconds:    0,
		MaxAgeSeconds: maxAgeSeconds,
		Reason:        "the API process is serving",
	}
	database := observationCheck("database", in.Database, checkedAt, staleAfter)
	docker := observationCheck("docker", summariseRuntime(in), checkedAt, staleAfter)

	checks := []ReadinessCheck{process, database, docker}
	readings := ClassifyServers(in)
	for i, reading := range readings {
		server := in.Servers[i]
		checks = append(checks, serverRuntimeCheck(server, docker, checkedAt, staleAfter, sweepIsFresh, in.ObservedAt))
		checks = append(checks, serverGameCheck(server, reading, checkedAt, staleAfter))
	}

	_, servers := summariseServers(in)
	return Readiness{
		Status:                   overallChecks(checks),
		Ready:                    process.Status == StateOK && database.Status == StateOK,
		RuntimeReady:             docker.Status == StateOK && docker.Fresh,
		CheckedAt:                checkedAt,
		MaxObservationAgeSeconds: maxAgeSeconds,
		Checks:                   checks,
		Servers:                  servers,
	}
}

func observationCheck(name string, obs Observation, checkedAt time.Time, maxAge time.Duration) ReadinessCheck {
	check := ReadinessCheck{
		Name:          name,
		Source:        obs.Source,
		ObservedAt:    obs.ObservedAt,
		MaxAgeSeconds: int64(maxAge / time.Second),
	}
	if obs.State == "" {
		check.Status = StateUnknown
		check.Reason = "not observed"
		return check
	}
	if obs.ObservedAt.IsZero() {
		check.Status = StateUnknown
		check.Reason = "observation timestamp is missing"
		return check
	}

	age := checkedAt.Sub(obs.ObservedAt)
	if age < 0 {
		age = 0
	}
	check.AgeSeconds = int64(age / time.Second)
	check.Fresh = age <= maxAge
	if !check.Fresh {
		check.Status = StateUnknown
		check.Reason = fmt.Sprintf("last observation is %ds old; maximum is %ds", check.AgeSeconds, check.MaxAgeSeconds)
		return check
	}

	check.Status = obs.State
	check.Reason = obs.Detail
	if check.Reason == "" {
		check.Reason = defaultCheckReason(name)
	}
	return check
}

func defaultCheckReason(name string) string {
	switch name {
	case "database":
		return "the database answered"
	case "docker":
		return "the Docker daemon answered"
	default:
		return "observed"
	}
}

func serverRuntimeCheck(server ServerObservation, docker ReadinessCheck, checkedAt time.Time, maxAge time.Duration, sweepIsFresh bool, sweepObservedAt time.Time) ReadinessCheck {
	check := ReadinessCheck{
		Name:          "server_runtime:" + server.ID,
		Source:        SourceReconciler,
		MaxAgeSeconds: int64(maxAge / time.Second),
	}

	// A server observation is only usable if the Docker layer itself was
	// observed. Otherwise a stored "running" row would hide a dead daemon.
	if docker.Status != StateOK {
		check.Status = docker.Status
		check.Reason = "Docker is " + string(docker.Status) + "; container state cannot be observed"
		return check
	}

	observedAt := server.UpdatedAt
	if sweepIsFresh && !sweepObservedAt.IsZero() {
		observedAt = sweepObservedAt
	}
	if observedAt.IsZero() {
		check.Status = StateUnknown
		check.Reason = "container state has not been observed"
		return check
	}
	age := checkedAt.Sub(observedAt)
	if age < 0 {
		age = 0
	}
	check.ObservedAt = observedAt
	check.AgeSeconds = int64(age / time.Second)
	check.Fresh = age <= maxAge
	if !check.Fresh {
		check.Status = StateUnknown
		check.Reason = fmt.Sprintf("container state is %ds old; maximum is %ds", check.AgeSeconds, check.MaxAgeSeconds)
		return check
	}

	switch server.Status {
	case "", "unknown":
		check.Status = StateUnknown
		check.Reason = "container state is not known"
	case "running":
		check.Status = StateOK
		check.Reason = "container is running; game playability is checked separately"
	case "starting", "creating":
		check.Status = StateStarting
		check.Reason = "container is starting"
	case "unhealthy", "error":
		check.Status = StateDegraded
		check.Reason = "container reports " + server.Status
	default:
		// stopped, exiting, paused and deep sleep are valid non-running
		// states. They are not a runtime failure on their own.
		check.Status = StateOK
		check.Reason = "container state is " + server.Status + "; not expected to be playable"
	}
	return check
}

func serverGameCheck(server ServerObservation, reading Reading, checkedAt time.Time, maxAge time.Duration) ReadinessCheck {
	check := ReadinessCheck{
		Name:          "server_game:" + server.ID,
		Source:        reading.JoinSource,
		MaxAgeSeconds: int64(maxAge / time.Second),
	}
	if check.Source == "" {
		check.Source = SourceReconciler
	}

	observedAt := reading.JoinObservedAt
	if observedAt.IsZero() {
		observedAt = reading.LastGoodAt
	}
	if !observedAt.IsZero() {
		age := checkedAt.Sub(observedAt)
		if age < 0 {
			age = 0
		}
		check.ObservedAt = observedAt
		check.AgeSeconds = int64(age / time.Second)
		check.Fresh = age <= maxAge
	}

	switch reading.Kind {
	case ReadingPlayable:
		check.Status = StateOK
		check.Fresh = true
		check.Reason = "fresh successful join observation"
	case ReadingUnjoinable:
		check.Status = StateDegraded
		check.Reason = "fresh join observation failed"
	case ReadingStarting:
		check.Status = StateStarting
		check.Reason = "server is still starting; join evidence is not expected yet"
	case ReadingTimedOut:
		check.Status = StateUnavailable
		check.Reason = "startup exceeded the deadline"
	case ReadingStopped:
		check.Status = StateOK
		check.Fresh = true
		check.Reason = "server is not running; no join evidence expected"
	case ReadingStale:
		check.Status = StateUnknown
		check.Fresh = false
		check.Reason = "stored server state is stale"
	default:
		// Running with no fresh SLP/RCON observation. The container may be
		// healthy, but that is not evidence that players can join.
		check.Status = StateUnknown
		check.Fresh = false
		check.Reason = "running with no fresh SLP or RCON observation"
	}
	return check
}

func overallChecks(checks []ReadinessCheck) State {
	worst := StateOK
	for _, check := range checks {
		if severity(check.Status) > severity(worst) {
			worst = check.Status
		}
	}
	return worst
}
