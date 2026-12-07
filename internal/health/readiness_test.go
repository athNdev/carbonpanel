// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package health

import (
	"net/http"
	"testing"
	"time"
)

// readinessFixture is a fully observed deployment. Each table case mutates
// one fake observation so the assertions name the layer that changed.
func readinessFixture() Input {
	now := time.Date(2026, 12, 7, 12, 0, 0, 0, time.UTC)
	return Input{
		StartedAt:      now.Add(-time.Hour),
		CheckedAt:      now,
		StaleAfter:     2 * time.Minute,
		Database:       Observation{State: StateOK, Source: SourceSQLite, ObservedAt: now},
		Runtime:        Observation{State: StateOK, Source: SourceDockerPing, ObservedAt: now},
		Routes:         Observation{State: StateOK, Source: SourceProxy, ObservedAt: now},
		ObservedAt:     now,
		RunningStatus:  "running",
		StartingStatus: "creating",
		Servers: []ServerObservation{
			{
				ID:        "srv-a",
				Status:    "running",
				UpdatedAt: now.Add(-10 * time.Second),
				Game:      Probe{Source: SourceSLP, ObservedAt: now.Add(-5 * time.Second), OK: true},
			},
		},
	}
}

func TestReadinessSeparatesAPIFromRuntimeAndGame(t *testing.T) {
	tests := []struct {
		name             string
		mutate           func(*Input)
		wantStatus       State
		wantReady        bool
		wantRuntimeReady bool
		wantHTTP         int
		wantChecks       map[string]State
		wantPlayable     int
	}{
		{
			name:             "all healthy",
			mutate:           func(*Input) {},
			wantStatus:       StateOK,
			wantReady:        true,
			wantRuntimeReady: true,
			wantHTTP:         http.StatusOK,
			wantChecks: map[string]State{
				"process":              StateOK,
				"database":             StateOK,
				"docker":               StateOK,
				"server_runtime:srv-a": StateOK,
				"server_game:srv-a":    StateOK,
			},
			wantPlayable: 1,
		},
		{
			name: "db only, no runtime configured",
			mutate: func(in *Input) {
				in.Runtime = Observation{State: StateUnknown, Detail: "no Docker client is configured", Source: SourceDockerPing, ObservedAt: in.CheckedAt}
				in.Servers[0].Game = Probe{}
			},
			wantStatus:       StateUnknown,
			wantReady:        true,
			wantRuntimeReady: false,
			wantHTTP:         http.StatusOK,
			wantChecks: map[string]State{
				"database":             StateOK,
				"docker":               StateUnknown,
				"server_runtime:srv-a": StateUnknown,
				"server_game:srv-a":    StateUnknown,
			},
			wantPlayable: 0,
		},
		{
			name: "database down fails the API probe",
			mutate: func(in *Input) {
				in.Database = Observation{State: StateUnavailable, Detail: "database ping failed", Source: SourceSQLite, ObservedAt: in.CheckedAt}
			},
			wantStatus:       StateUnavailable,
			wantReady:        false,
			wantRuntimeReady: true,
			wantHTTP:         http.StatusServiceUnavailable,
			wantChecks: map[string]State{
				"database": StateUnavailable,
				"docker":   StateOK,
			},
			wantPlayable: 1,
		},
		{
			name: "docker down does not look runtime ready",
			mutate: func(in *Input) {
				in.Runtime = Observation{State: StateUnavailable, Detail: "the Docker daemon did not answer within 2s", Source: SourceDockerPing, ObservedAt: in.CheckedAt}
				in.Servers[0].Game = Probe{}
			},
			wantStatus:       StateUnavailable,
			wantReady:        true,
			wantRuntimeReady: false,
			wantHTTP:         http.StatusOK,
			wantChecks: map[string]State{
				"database":             StateOK,
				"docker":               StateUnavailable,
				"server_runtime:srv-a": StateUnavailable,
				"server_game:srv-a":    StateUnknown,
			},
			wantPlayable: 0,
		},
		{
			name: "running container without fresh game evidence is not playable",
			mutate: func(in *Input) {
				in.Servers[0].Game = Probe{}
			},
			wantStatus:       StateUnknown,
			wantReady:        true,
			wantRuntimeReady: true,
			wantHTTP:         http.StatusOK,
			wantChecks: map[string]State{
				"server_runtime:srv-a": StateOK,
				"server_game:srv-a":    StateUnknown,
			},
			wantPlayable: 0,
		},
		{
			name: "stale runtime observation is unknown",
			mutate: func(in *Input) {
				in.ObservedAt = in.CheckedAt.Add(-10 * time.Minute)
				in.Runtime.ObservedAt = in.CheckedAt.Add(-10 * time.Minute)
				in.Servers[0].UpdatedAt = in.CheckedAt.Add(-10 * time.Minute)
				in.Servers[0].Game = Probe{}
			},
			wantStatus:       StateUnknown,
			wantReady:        true,
			wantRuntimeReady: false,
			wantHTTP:         http.StatusOK,
			wantChecks: map[string]State{
				"docker":               StateUnknown,
				"server_runtime:srv-a": StateUnknown,
				"server_game:srv-a":    StateUnknown,
			},
			wantPlayable: 0,
		},
		{
			name: "stale game observation is unknown",
			mutate: func(in *Input) {
				in.Servers[0].Game.ObservedAt = in.CheckedAt.Add(-10 * time.Minute)
			},
			wantStatus:       StateUnknown,
			wantReady:        true,
			wantRuntimeReady: true,
			wantHTTP:         http.StatusOK,
			wantChecks: map[string]State{
				"server_runtime:srv-a": StateOK,
				"server_game:srv-a":    StateUnknown,
			},
			wantPlayable: 0,
		},
		{
			name: "stale database observation is unknown and not ready",
			mutate: func(in *Input) {
				in.Database.ObservedAt = in.CheckedAt.Add(-10 * time.Minute)
			},
			wantStatus:       StateUnknown,
			wantReady:        false,
			wantRuntimeReady: true,
			wantHTTP:         http.StatusServiceUnavailable,
			wantChecks: map[string]State{
				"database": StateUnknown,
				"docker":   StateOK,
			},
			wantPlayable: 1,
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			in := readinessFixture()
			tt.mutate(&in)
			got := ComputeReadiness(in)

			if got.Status != tt.wantStatus {
				t.Fatalf("status = %s, want %s: %+v", got.Status, tt.wantStatus, got.Checks)
			}
			if got.Ready != tt.wantReady {
				t.Errorf("ready = %v, want %v", got.Ready, tt.wantReady)
			}
			if got.RuntimeReady != tt.wantRuntimeReady {
				t.Errorf("runtimeReady = %v, want %v", got.RuntimeReady, tt.wantRuntimeReady)
			}
			if code := got.HTTPStatus(); code != tt.wantHTTP {
				t.Errorf("HTTP status = %d, want %d", code, tt.wantHTTP)
			}
			if got.Servers.Playable != tt.wantPlayable {
				t.Errorf("playable servers = %d, want %d", got.Servers.Playable, tt.wantPlayable)
			}
			for name, want := range tt.wantChecks {
				check, ok := readinessCheck(got, name)
				if !ok {
					t.Fatalf("check %q is missing: %+v", name, got.Checks)
				}
				if check.Status != want {
					t.Errorf("check %s status = %s, want %s (%s)", name, check.Status, want, check.Reason)
				}
			}

			// Every check must carry enough freshness data to explain itself.
			for _, check := range got.Checks {
				if check.MaxAgeSeconds <= 0 {
					t.Errorf("check %s has no maximum age", check.Name)
				}
				if check.Status != StateOK && check.Reason == "" {
					t.Errorf("non-ok check %s has no reason", check.Name)
				}
			}
		})
	}
}

func readinessCheck(r Readiness, name string) (ReadinessCheck, bool) {
	for _, check := range r.Checks {
		if check.Name == name {
			return check, true
		}
	}
	return ReadinessCheck{}, false
}
