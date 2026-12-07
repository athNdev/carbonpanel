// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package module

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	storage "github.com/athNdev/carbon-panel/internal/db"
	"github.com/athNdev/carbon-panel/internal/docker"
	"github.com/athNdev/carbon-panel/pkg/logger"
)

func TestDeleteModule_DockerRemovalFailurePreservesDatabaseRow(t *testing.T) {
	dockerAPI := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodDelete && strings.Contains(r.URL.Path, "/containers/container-module") {
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = w.Write([]byte(`{"message":"daemon unavailable"}`))
			return
		}
		http.NotFound(w, r)
	}))
	defer dockerAPI.Close()

	store := setupTestStore(t)
	t.Cleanup(func() {
		if err := store.Close(); err != nil {
			t.Errorf("close store: %v", err)
		}
	})
	dockerClient, err := docker.NewClient(strings.Replace(dockerAPI.URL, "http://", "tcp://", 1), logger.New())
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}
	t.Cleanup(func() {
		if err := dockerClient.Close(); err != nil {
			t.Errorf("close Docker client: %v", err)
		}
	})
	manager := NewManager(store, dockerClient, nil, nil, nil, logger.New())
	module := &storage.Module{
		ID: "module-delete-failure", Name: "delete-failure", ServerID: "server-delete-failure",
		NodeID: "local", ContainerID: "container-module", Status: storage.ModuleStatusStopped,
	}
	if err := store.DB().Create(module).Error; err != nil {
		t.Fatalf("create module fixture: %v", err)
	}

	if err := manager.DeleteModule(context.Background(), module.ID); err == nil {
		t.Fatal("DeleteModule error = nil when Docker removal failed")
	}
	var persisted storage.Module
	if err := store.DB().First(&persisted, "id = ?", module.ID).Error; err != nil {
		t.Fatalf("module row was deleted despite Docker removal failure: %v", err)
	}
}

func TestDeleteModuleRemovesAReplacedContainerByModuleLabel(t *testing.T) {
	var mu sync.Mutex
	removed := ""
	dockerAPI := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/containers/json"):
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`[{"Id":"live-replacement","Names":["/carbon-panel-module-module-delete-stale"],"State":"running","Labels":{"carbon-panel.module.id":"module-delete-stale"}}]`))
		case r.Method == http.MethodDelete && strings.Contains(r.URL.Path, "/containers/live-replacement"):
			mu.Lock()
			removed = "live-replacement"
			mu.Unlock()
			w.WriteHeader(http.StatusNoContent)
		case r.Method == http.MethodDelete && strings.Contains(r.URL.Path, "/containers/stale-container"):
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"message":"no such container"}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer dockerAPI.Close()

	store := setupTestStore(t)
	t.Cleanup(func() {
		if err := store.Close(); err != nil {
			t.Errorf("close store: %v", err)
		}
	})
	dockerClient, err := docker.NewClient(strings.Replace(dockerAPI.URL, "http://", "tcp://", 1), logger.New())
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}
	t.Cleanup(func() {
		if err := dockerClient.Close(); err != nil {
			t.Errorf("close Docker client: %v", err)
		}
	})
	manager := NewManager(store, dockerClient, nil, nil, nil, logger.New())
	module := &storage.Module{
		ID: "module-delete-stale", Name: "delete-stale", ServerID: "server-delete-stale",
		NodeID: "local", ContainerID: "stale-container", Status: storage.ModuleStatusStopped,
	}
	if err := store.DB().Create(module).Error; err != nil {
		t.Fatalf("create module fixture: %v", err)
	}

	if err := manager.DeleteModule(context.Background(), module.ID); err != nil {
		t.Fatalf("DeleteModule: %v", err)
	}
	mu.Lock()
	got := removed
	mu.Unlock()
	if got != "live-replacement" {
		t.Fatalf("removed container = %q, want the live replacement", got)
	}
	if _, err := store.GetModule(context.Background(), module.ID); err == nil {
		t.Fatal("module row still exists after delete")
	}
}

func TestForgetModuleDoesNotRemoveTheContainer(t *testing.T) {
	removed := false
	dockerAPI := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodDelete && strings.Contains(r.URL.Path, "/containers/") {
			removed = true
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = w.Write([]byte(`{"message":"would purge volumes"}`))
			return
		}
		http.NotFound(w, r)
	}))
	defer dockerAPI.Close()

	store := setupTestStore(t)
	t.Cleanup(func() {
		if err := store.Close(); err != nil {
			t.Errorf("close store: %v", err)
		}
	})
	dockerClient, err := docker.NewClient(strings.Replace(dockerAPI.URL, "http://", "tcp://", 1), logger.New())
	if err != nil {
		t.Fatalf("NewClient: %v", err)
	}
	t.Cleanup(func() {
		if err := dockerClient.Close(); err != nil {
			t.Errorf("close Docker client: %v", err)
		}
	})
	manager := NewManager(store, dockerClient, nil, nil, nil, logger.New())
	module := &storage.Module{
		ID: "module-forget", Name: "forget", ServerID: "server-forget",
		NodeID: "local", ContainerID: "container-sidecar", Status: storage.ModuleStatusRunning,
	}
	if err := store.DB().Create(module).Error; err != nil {
		t.Fatalf("create module fixture: %v", err)
	}

	if err := manager.ForgetModule(context.Background(), module.ID); err != nil {
		t.Fatalf("ForgetModule: %v", err)
	}
	if removed {
		t.Fatal("ForgetModule must not DELETE the sidecar container")
	}
	var persisted storage.Module
	if err := store.DB().First(&persisted, "id = ?", module.ID).Error; err == nil {
		t.Fatal("module row still exists after ForgetModule")
	}
}
