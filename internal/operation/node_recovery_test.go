// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package operation

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/athNdev/carbon-panel/internal/db"
	"github.com/athNdev/carbon-panel/internal/docker"
	"github.com/athNdev/carbon-panel/pkg/logger"
)

type oss545Store struct {
	ops     []db.ServerOperation
	servers map[string]*db.Server
	nodes   map[string]*db.Node

	advances []string
	notes    []string
}

func (s *oss545Store) ListActiveServerOperations(context.Context) ([]db.ServerOperation, error) {
	return append([]db.ServerOperation(nil), s.ops...), nil
}

func (s *oss545Store) AdvanceServerOperation(_ context.Context, id, _, _, detail string) error {
	s.advances = append(s.advances, id+": "+detail)
	return nil
}

func (s *oss545Store) NoteActiveServerOperation(_ context.Context, id, detail string) error {
	s.notes = append(s.notes, id+": "+detail)
	return nil
}

func (s *oss545Store) GetServer(_ context.Context, id string) (*db.Server, error) {
	if server, ok := s.servers[id]; ok {
		return server, nil
	}
	return nil, nil
}

func (s *oss545Store) GetNode(_ context.Context, id string) (*db.Node, error) {
	if node, ok := s.nodes[id]; ok {
		return node, nil
	}
	return nil, nil
}

type oss545Observer struct {
	calls int
}

func (o *oss545Observer) Observe(context.Context, string, string) (Observed, error) {
	o.calls++
	return Observed{}, nil
}

func TestNodeDockerObserverFailsClosedOnResolveError(t *testing.T) {
	resolveErr := errors.New("node daemon is unreachable")
	observer := NewNodeDockerObserver(func(context.Context, string) (*docker.Client, error) {
		return nil, resolveErr
	})

	_, err := observer.Observe(context.Background(), "server-1", "container-1")
	if !errors.Is(err, resolveErr) {
		t.Fatalf("Observe error = %v, want %v", err, resolveErr)
	}
}

func TestRecoverInterruptedRemoteServerIsNotReleasedByLocalAbsence(t *testing.T) {
	store := &oss545Store{
		ops: []db.ServerOperation{{
			ID: "op-remote", ServerID: "server-remote", NodeID: "node-remote",
			EndpointGeneration: 3, DaemonID: "daemon-remote", Kind: "start", Phase: db.ServerOperationExecuting,
		}},
		servers: map[string]*db.Server{"server-remote": {ID: "server-remote", NodeID: "node-remote"}},
		nodes:   map[string]*db.Node{"node-remote": {ID: "node-remote", EndpointGeneration: 3, DaemonID: "daemon-remote"}},
	}
	remoteUnavailable := func(context.Context, string) (*docker.Client, error) {
		return nil, errors.New("remote node is unavailable; local daemon cannot observe it")
	}

	summary, err := RecoverInterrupted(context.Background(), store, NewNodeDockerObserver(remoteUnavailable), logger.New())
	if err != nil {
		t.Fatalf("RecoverInterrupted: %v", err)
	}
	if summary.Recovered != 0 || summary.NeedsReview != 1 {
		t.Fatalf("summary = %+v, want one review and no recovery", summary)
	}
	if len(store.advances) != 0 {
		t.Fatalf("operation was advanced: %v", store.advances)
	}
	if len(summary.ReviewIDs) != 1 || summary.ReviewIDs[0] != "op-remote" {
		t.Fatalf("ReviewIDs = %v, want the remote operation retained for review", summary.ReviewIDs)
	}
}

func TestRecoverInterruptedRefusesChangedGeneration(t *testing.T) {
	store := &oss545Store{
		ops: []db.ServerOperation{{
			ID: "op-generation", ServerID: "server-1", NodeID: "node-1",
			EndpointGeneration: 1, DaemonID: "daemon-a", Kind: "start", Phase: db.ServerOperationExecuting,
		}},
		servers: map[string]*db.Server{"server-1": {ID: "server-1", NodeID: "node-1"}},
		nodes:   map[string]*db.Node{"node-1": {ID: "node-1", EndpointGeneration: 2, DaemonID: "daemon-a"}},
	}
	observer := &oss545Observer{}

	summary, err := RecoverInterrupted(context.Background(), store, observer, logger.New())
	if err != nil {
		t.Fatalf("RecoverInterrupted: %v", err)
	}
	if observer.calls != 0 {
		t.Fatalf("observer called %d times for a changed endpoint generation", observer.calls)
	}
	if summary.Recovered != 0 || summary.NeedsReview != 1 {
		t.Fatalf("summary = %+v, want one review and no recovery", summary)
	}
	if len(store.advances) != 0 {
		t.Fatalf("operation was advanced: %v", store.advances)
	}
	if len(store.notes) != 1 || !strings.Contains(store.notes[0], "endpoint generation") {
		t.Fatalf("notes = %v, want endpoint-generation reason", store.notes)
	}
}

func TestRecoverInterruptedRefusesChangedDaemonID(t *testing.T) {
	store := &oss545Store{
		ops: []db.ServerOperation{{
			ID: "op-daemon", ServerID: "server-1", NodeID: "node-1",
			EndpointGeneration: 2, DaemonID: "daemon-a", Kind: "start", Phase: db.ServerOperationExecuting,
		}},
		servers: map[string]*db.Server{"server-1": {ID: "server-1", NodeID: "node-1"}},
		nodes:   map[string]*db.Node{"node-1": {ID: "node-1", EndpointGeneration: 2, DaemonID: "daemon-b"}},
	}
	observer := &oss545Observer{}

	summary, err := RecoverInterrupted(context.Background(), store, observer, logger.New())
	if err != nil {
		t.Fatalf("RecoverInterrupted: %v", err)
	}
	if observer.calls != 0 {
		t.Fatalf("observer called %d times for a changed daemon", observer.calls)
	}
	if summary.Recovered != 0 || summary.NeedsReview != 1 {
		t.Fatalf("summary = %+v, want one review and no recovery", summary)
	}
	if len(store.advances) != 0 {
		t.Fatalf("operation was advanced: %v", store.advances)
	}
	if len(store.notes) != 1 || !strings.Contains(store.notes[0], "daemon") {
		t.Fatalf("notes = %v, want daemon reason", store.notes)
	}
}
