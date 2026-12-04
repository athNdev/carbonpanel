// SPDX-License-Identifier: MPL-2.0
package services

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"connectrpc.com/connect"
	"github.com/athNdev/carbon-panel/internal/config"
	storage "github.com/athNdev/carbon-panel/internal/db"
	"github.com/athNdev/carbon-panel/internal/docker"
	"github.com/athNdev/carbon-panel/pkg/logger"
	v1 "github.com/athNdev/carbon-panel/pkg/proto/carbonpanel/v1"
	"google.golang.org/protobuf/proto"
)

func cloneAdditionalPorts(ports []*v1.AdditionalPort) []*v1.AdditionalPort {
	cloned := make([]*v1.AdditionalPort, len(ports))
	for i, port := range ports {
		if port != nil {
			cloned[i] = proto.Clone(port).(*v1.AdditionalPort)
		}
	}
	return cloned
}

func TestUpdateServer_DescriptionPresenceSeparatesOmittedClearAndValue(t *testing.T) {
	tests := []struct {
		name       string
		request    func(string) *v1.UpdateServerRequest
		wantCode   connect.Code
		wantStored string
	}{
		{
			name: "omitted empty description preserves the stored value",
			request: func(id string) *v1.UpdateServerRequest {
				return &v1.UpdateServerRequest{Id: id, Description: ""}
			},
			wantStored: "unchanged description",
		},
		{
			name: "explicit clear removes the stored value",
			request: func(id string) *v1.UpdateServerRequest {
				return &v1.UpdateServerRequest{Id: id, ClearDescription: true}
			},
			wantStored: "",
		},
		{
			name: "non-empty description still writes",
			request: func(id string) *v1.UpdateServerRequest {
				return &v1.UpdateServerRequest{Id: id, Description: "renamed description"}
			},
			wantStored: "renamed description",
		},
		{
			name: "contradictory clear and value is refused",
			request: func(id string) *v1.UpdateServerRequest {
				return &v1.UpdateServerRequest{Id: id, Description: "value", ClearDescription: true}
			},
			wantCode:   connect.CodeInvalidArgument,
			wantStored: "unchanged description",
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			store, server := newWholeFormUpdateServer(t)
			defer func() { _ = store.Close() }()
			// A nil Docker client proves a description write never recreates the
			// container; only the explicit clear flag changes the stored value.
			svc := &ServerService{store: store, config: &config.Config{}, log: logger.New()}
			if tc.wantCode != 0 {
				// Admit the contradictory request far enough to reach its
				// validation instead of stopping at the runtime admission gate.
				server.Status = storage.StatusStopped
				server.ContainerID = ""
				if err := store.UpdateServer(context.Background(), server); err != nil {
					t.Fatalf("seed stopped fixture: %v", err)
				}
			}

			_, err := svc.UpdateServer(ctxWithRole("operator"), connect.NewRequest(tc.request(server.ID)))
			if tc.wantCode == 0 {
				if err != nil {
					t.Fatalf("UpdateServer() error = %v", err)
				}
			} else if got := connect.CodeOf(err); got != tc.wantCode {
				t.Fatalf("UpdateServer() code = %v, want %v (error %v)", got, tc.wantCode, err)
			}

			updated, err := store.GetServer(context.Background(), server.ID)
			if err != nil {
				t.Fatalf("reload server: %v", err)
			}
			if updated.Description != tc.wantStored {
				t.Fatalf("stored description = %q, want %q", updated.Description, tc.wantStored)
			}
			if tc.wantCode == 0 && (updated.Status != storage.StatusRunning || updated.ContainerID != "existing-container") {
				t.Fatalf("description write changed runtime state: status=%q container=%q", updated.Status, updated.ContainerID)
			}
		})
	}
}

func TestUpdateServer_AdditionalPortsPresenceSeparatesOmittedClearAndValue(t *testing.T) {
	tests := []struct {
		name      string
		request   func(*storage.Server) *v1.UpdateServerRequest
		wantCode  connect.Code
		wantPorts int
	}{
		{
			name: "omitted empty list preserves stored ports",
			request: func(server *storage.Server) *v1.UpdateServerRequest {
				return &v1.UpdateServerRequest{Id: server.ID}
			},
			wantPorts: 1,
		},
		{
			name: "unchanged list preserves stored ports",
			request: func(server *storage.Server) *v1.UpdateServerRequest {
				return &v1.UpdateServerRequest{Id: server.ID, AdditionalPorts: cloneAdditionalPorts(server.AdditionalPorts)}
			},
			wantPorts: 1,
		},
		{
			name: "contradictory clear and list is refused",
			request: func(server *storage.Server) *v1.UpdateServerRequest {
				return &v1.UpdateServerRequest{
					Id:                   server.ID,
					AdditionalPorts:      cloneAdditionalPorts(server.AdditionalPorts),
					ClearAdditionalPorts: true,
				}
			},
			wantCode:  connect.CodeInvalidArgument,
			wantPorts: 1,
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			store, server := newWholeFormUpdateServer(t)
			defer func() { _ = store.Close() }()
			svc := &ServerService{store: store, config: &config.Config{}, log: logger.New()}
			if tc.wantCode != 0 {
				server.Status = storage.StatusStopped
				server.ContainerID = ""
				if err := store.UpdateServer(context.Background(), server); err != nil {
					t.Fatalf("seed stopped fixture: %v", err)
				}
			}
			request := tc.request(server)

			_, err := svc.UpdateServer(ctxWithRole("operator"), connect.NewRequest(request))
			if tc.wantCode == 0 {
				if err != nil {
					t.Fatalf("UpdateServer() error = %v", err)
				}
			} else if got := connect.CodeOf(err); got != tc.wantCode {
				t.Fatalf("UpdateServer() code = %v, want %v (error %v)", got, tc.wantCode, err)
			}

			updated, err := store.GetServer(context.Background(), server.ID)
			if err != nil {
				t.Fatalf("reload server: %v", err)
			}
			if len(updated.AdditionalPorts) != tc.wantPorts {
				t.Fatalf("stored additional ports = %d, want %d", len(updated.AdditionalPorts), tc.wantPorts)
			}
			if tc.wantCode == 0 && (updated.Status != storage.StatusRunning || updated.ContainerID != "existing-container") {
				t.Fatalf("omitted ports changed runtime state: status=%q container=%q", updated.Status, updated.ContainerID)
			}
		})
	}
}

func TestUpdateServer_ConflictingClearIsRejectedBeforeMemoryWrite(t *testing.T) {
	tests := []struct {
		name    string
		request func(*storage.Server) *v1.UpdateServerRequest
	}{
		{
			name: "clear description with a value",
			request: func(server *storage.Server) *v1.UpdateServerRequest {
				return &v1.UpdateServerRequest{
					Id: server.ID, Description: "value", ClearDescription: true, Memory: 4096,
				}
			},
		},
		{
			name: "clear additional ports with a list",
			request: func(server *storage.Server) *v1.UpdateServerRequest {
				return &v1.UpdateServerRequest{
					Id: server.ID, AdditionalPorts: cloneAdditionalPorts(server.AdditionalPorts),
					ClearAdditionalPorts: true, Memory: 4096,
				}
			},
		},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			store, server := newWholeFormUpdateServer(t)
			defer func() { _ = store.Close() }()
			// A confirmed-stopped fixture reaches the contradiction instead of
			// stopping at the running-server runtime admission gate.
			server.Status = storage.StatusStopped
			server.ContainerID = ""
			if err := store.UpdateServer(context.Background(), server); err != nil {
				t.Fatalf("seed stopped fixture: %v", err)
			}
			svc := &ServerService{store: store, config: &config.Config{}, log: logger.New()}

			_, err := svc.UpdateServer(ctxWithRole("operator"), connect.NewRequest(tc.request(server)))
			if got := connect.CodeOf(err); got != connect.CodeInvalidArgument {
				t.Fatalf("UpdateServer() code = %v, want invalid_argument (error %v)", got, err)
			}

			updated, err := store.GetServer(context.Background(), server.ID)
			if err != nil {
				t.Fatalf("reload server: %v", err)
			}
			if updated.Memory != server.Memory {
				t.Fatalf("stored memory = %d, want the unchanged %d", updated.Memory, server.Memory)
			}
			serverConfig, err := store.GetServerConfig(context.Background(), server.ID)
			if err != nil {
				t.Fatalf("reload server config: %v", err)
			}
			if serverConfig.MaxMemory != nil || serverConfig.InitMemory != nil {
				t.Fatalf("config memory was written before the conflict: max=%v init=%v", serverConfig.MaxMemory, serverConfig.InitMemory)
			}
		})
	}
}

func TestUpdateServer_LastPortClearRequiresConfirmedStop(t *testing.T) {
	store, server := newWholeFormUpdateServer(t)
	defer func() { _ = store.Close() }()
	svc := &ServerService{store: store, config: &config.Config{}, log: logger.New()}

	_, err := svc.UpdateServer(ctxWithRole("operator"), connect.NewRequest(&v1.UpdateServerRequest{
		Id:                   server.ID,
		ClearAdditionalPorts: true,
	}))
	if got := connect.CodeOf(err); got != connect.CodeFailedPrecondition {
		t.Fatalf("UpdateServer() code = %v, want failed_precondition (error %v)", got, err)
	}

	updated, err := store.GetServer(context.Background(), server.ID)
	if err != nil {
		t.Fatalf("reload server: %v", err)
	}
	if len(updated.AdditionalPorts) != 1 || updated.ContainerID != server.ContainerID {
		t.Fatalf("refused clear wrote live state: ports=%+v container=%q", updated.AdditionalPorts, updated.ContainerID)
	}
}

type lastPortClearCalls struct {
	mu         sync.Mutex
	removedOld bool
	created    bool
	failImage  bool
}

func (c *lastPortClearCalls) markRemoved() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.removedOld = true
}

func (c *lastPortClearCalls) markCreated() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.created = true
}

func (c *lastPortClearCalls) snapshot() (bool, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.removedOld, c.created
}

func (c *lastPortClearCalls) setFailImage(fail bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.failImage = fail
}

func (c *lastPortClearCalls) imageFails() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.failImage
}

func newLastPortClearFixture(t *testing.T, failImage bool) (*ServerService, *storage.Server, *lastPortClearCalls) {
	t.Helper()
	svc, _ := newDockerPrivilegeTestService(t)
	if err := svc.docker.Close(); err != nil {
		t.Fatalf("close default Docker client: %v", err)
	}
	calls := &lastPortClearCalls{failImage: failImage}
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.URL.Path == "/_ping":
			w.Header().Set("Api-Version", "1.45")
			w.Header().Set("Ostype", "linux")
			w.WriteHeader(http.StatusOK)
		case strings.HasSuffix(r.URL.Path, "/info"):
			_, _ = w.Write([]byte(`{"MemTotal":17179869184}`))
		case strings.Contains(r.URL.Path, "/images/") && strings.HasSuffix(r.URL.Path, "/json"):
			if calls.imageFails() {
				http.Error(w, `{"message":"image unavailable"}`, http.StatusInternalServerError)
				return
			}
			_, _ = w.Write([]byte(`{"Id":"sha256:fixture"}`))
		case strings.HasSuffix(r.URL.Path, "/containers/json"):
			_, _ = w.Write([]byte(`[]`))
		case strings.HasSuffix(r.URL.Path, "/containers/original/json"):
			_, _ = w.Write([]byte(`{"Id":"original","Name":"/original","State":{"Running":false,"Status":"exited"}}`))
		case strings.HasSuffix(r.URL.Path, "/containers/create"):
			calls.markCreated()
			w.WriteHeader(http.StatusCreated)
			_, _ = w.Write([]byte(`{"Id":"replacement"}`))
		case r.Method == http.MethodDelete && strings.HasSuffix(r.URL.Path, "/containers/original"):
			calls.markRemoved()
			w.WriteHeader(http.StatusNoContent)
		case r.Method == http.MethodPost || r.Method == http.MethodDelete:
			w.WriteHeader(http.StatusNoContent)
		default:
			http.NotFound(w, r)
		}
	}))
	t.Cleanup(api.Close)
	client, err := docker.NewClient("tcp://"+strings.TrimPrefix(api.URL, "http://"), svc.log)
	if err != nil {
		t.Fatalf("create Docker client: %v", err)
	}
	t.Cleanup(func() { _ = client.Close() })
	svc.docker, svc.pool = client, nil
	ensureLocalTestNode(t, svc.store, "test-node")

	server := &storage.Server{
		ID: "last-port-clear", Name: "Last Port Clear", NodeID: "test-node",
		ContainerID: "original", Port: 25761, Memory: 1024, MaxPlayers: 20,
		Status: storage.StatusStopped, DataPath: t.TempDir(),
		MCVersion: "1.21.1", ModLoader: storage.ModLoaderFabric, DockerImage: "itzg/minecraft-server:java21",
		AdditionalPorts: []*v1.AdditionalPort{{
			Name: "BlueMap", ContainerPort: 8100, HostPort: 28100, Protocol: "tcp", ExposePublic: true,
		}},
	}
	if err := svc.store.CreateServer(context.Background(), server); err != nil {
		t.Fatalf("create server fixture: %v", err)
	}
	if err := svc.store.SaveServerConfig(context.Background(), svc.store.CreateDefaultServerConfig(server.ID)); err != nil {
		t.Fatalf("save server config fixture: %v", err)
	}
	if err := svc.store.ReplaceAdditionalPortLeases(
		context.Background(), server.NodeID, server.ID, hostPorts(server.AdditionalPorts, false),
	); err != nil {
		t.Fatalf("seed additional port lease: %v", err)
	}
	return svc, server, calls
}

func TestUpdateServer_LastPortRemovalStopsTheOldContainerBeforeReleasingTheLease(t *testing.T) {
	svc, server, calls := newLastPortClearFixture(t, false)

	response, err := svc.UpdateServer(ctxWithRole("operator"), connect.NewRequest(&v1.UpdateServerRequest{
		Id:                   server.ID,
		ClearAdditionalPorts: true,
	}))
	if err != nil {
		t.Fatalf("UpdateServer() error = %v", err)
	}
	if len(response.Msg.GetServer().GetAdditionalPorts()) != 0 {
		t.Fatalf("response ports = %+v, want none", response.Msg.GetServer().GetAdditionalPorts())
	}
	removed, created := calls.snapshot()
	if !created || !removed {
		t.Fatalf("recreation calls: created=%v removed-old=%v; want both", created, removed)
	}

	updated, err := svc.store.GetServer(context.Background(), server.ID)
	if err != nil {
		t.Fatalf("reload server: %v", err)
	}
	if len(updated.AdditionalPorts) != 0 {
		t.Fatalf("stored additional ports = %+v, want none", updated.AdditionalPorts)
	}
	if updated.ContainerID != "replacement" || updated.Status != storage.StatusStopped {
		t.Fatalf("stored runtime = container %q status %q, want replacement stopped", updated.ContainerID, updated.Status)
	}
	var leases []storage.BackendPortLease
	if err := svc.store.DB().Where("server_id = ?", server.ID).Find(&leases).Error; err != nil {
		t.Fatalf("load port leases: %v", err)
	}
	if len(leases) != 0 {
		t.Fatalf("remaining port leases = %+v, want none after the old container was removed", leases)
	}
}

func TestUpdateServer_FailedPortReplacementRetryReservesTheStoredPorts(t *testing.T) {
	svc, server, calls := newLastPortClearFixture(t, true)
	request := &v1.UpdateServerRequest{
		Id: server.ID,
		AdditionalPorts: []*v1.AdditionalPort{{
			Name: "BlueMap", ContainerPort: 8100, HostPort: 28200, Protocol: "tcp", ExposePublic: true,
		}},
	}

	// The first attempt reserves the requested port, then Docker rejects the
	// recreation before the old container is replaced. The handler reports the
	// failure and restores the old lease so the restored container stays safe.
	if _, err := svc.UpdateServer(ctxWithRole("operator"), connect.NewRequest(request)); connect.CodeOf(err) != connect.CodeInternal {
		t.Fatalf("first UpdateServer() code = %v, want internal (error %v)", connect.CodeOf(err), err)
	}
	var leases []storage.BackendPortLease
	if err := svc.store.DB().Where("server_id = ?", server.ID).Find(&leases).Error; err != nil {
		t.Fatalf("load port leases after failure: %v", err)
	}
	if len(leases) != 1 || leases[0].Port != 28100 {
		t.Fatalf("leases after failed replacement = %+v, want only the old 28100 lease", leases)
	}

	// Retrying the same request must reserve the new ports once and release the
	// old set only after the replacement container is authoritative.
	calls.setFailImage(false)
	response, err := svc.UpdateServer(ctxWithRole("operator"), connect.NewRequest(request))
	if err != nil {
		t.Fatalf("retry UpdateServer() error = %v", err)
	}
	if len(response.Msg.GetServer().GetAdditionalPorts()) != 1 || response.Msg.GetServer().GetAdditionalPorts()[0].GetHostPort() != 28200 {
		t.Fatalf("response ports = %+v, want the replacement 28200", response.Msg.GetServer().GetAdditionalPorts())
	}

	updated, err := svc.store.GetServer(context.Background(), server.ID)
	if err != nil {
		t.Fatalf("reload server after retry: %v", err)
	}
	if updated.ContainerID != "replacement" || updated.Status != storage.StatusStopped {
		t.Fatalf("stored runtime = container %q status %q, want replacement stopped", updated.ContainerID, updated.Status)
	}
	if len(updated.AdditionalPorts) != 1 || updated.AdditionalPorts[0].GetHostPort() != 28200 {
		t.Fatalf("stored additional ports = %+v, want the replacement 28200", updated.AdditionalPorts)
	}

	leases = nil
	if err := svc.store.DB().Where("server_id = ?", server.ID).Find(&leases).Error; err != nil {
		t.Fatalf("load port leases after retry: %v", err)
	}
	if len(leases) != 1 || leases[0].Port != 28200 || leases[0].Protocol != "tcp" {
		t.Fatalf("leases after retry = %+v, want exactly one tcp 28200 lease", leases)
	}
}

func TestUpdateServer_FailedPortReplacementRetryKeepsTheOldLeaseWhenItFailsAgain(t *testing.T) {
	svc, server, _ := newLastPortClearFixture(t, true)
	request := &v1.UpdateServerRequest{
		Id: server.ID,
		AdditionalPorts: []*v1.AdditionalPort{{
			Name: "BlueMap", ContainerPort: 8100, HostPort: 28200, Protocol: "tcp", ExposePublic: true,
		}},
	}

	for attempt := 1; attempt <= 2; attempt++ {
		if _, err := svc.UpdateServer(ctxWithRole("operator"), connect.NewRequest(request)); connect.CodeOf(err) != connect.CodeInternal {
			t.Fatalf("attempt %d UpdateServer() code = %v, want internal (error %v)", attempt, connect.CodeOf(err), err)
		}
		var leases []storage.BackendPortLease
		if err := svc.store.DB().Where("server_id = ?", server.ID).Find(&leases).Error; err != nil {
			t.Fatalf("attempt %d load port leases: %v", attempt, err)
		}
		// Re-reserving the row's ports for the retry must not leave the old
		// container's bind unreleased when that retry also fails.
		if len(leases) != 1 || leases[0].Port != 28100 {
			t.Fatalf("attempt %d leases = %+v, want only the old 28100 lease", attempt, leases)
		}
	}
}

func TestUpdateServer_FailedLastPortRemovalKeepsTheOldLeaseAndReportsFailure(t *testing.T) {
	svc, server, calls := newLastPortClearFixture(t, true)

	_, err := svc.UpdateServer(ctxWithRole("operator"), connect.NewRequest(&v1.UpdateServerRequest{
		Id:                   server.ID,
		ClearAdditionalPorts: true,
	}))
	if got := connect.CodeOf(err); got != connect.CodeInternal {
		t.Fatalf("UpdateServer() code = %v, want internal (error %v)", got, err)
	}
	removed, created := calls.snapshot()
	if created || removed {
		t.Fatalf("failed preflight touched the old container: created=%v removed-old=%v", created, removed)
	}

	updated, err := svc.store.GetServer(context.Background(), server.ID)
	if err != nil {
		t.Fatalf("reload server: %v", err)
	}
	if len(updated.AdditionalPorts) != 0 {
		t.Fatalf("stored additional ports = %+v, want the saved clear", updated.AdditionalPorts)
	}
	if updated.Status != storage.StatusError || updated.ContainerID != "original" {
		t.Fatalf("stored runtime = container %q status %q, want original error", updated.ContainerID, updated.Status)
	}
	var leases []storage.BackendPortLease
	if err := svc.store.DB().Where("server_id = ?", server.ID).Find(&leases).Error; err != nil {
		t.Fatalf("load port leases: %v", err)
	}
	if len(leases) != 1 || leases[0].Port != 28100 {
		t.Fatalf("remaining port leases = %+v, want the old 28100 lease", leases)
	}
}
