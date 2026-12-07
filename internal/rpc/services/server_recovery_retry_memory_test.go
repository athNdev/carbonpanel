// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package services

import (
	"context"
	"strings"
	"testing"
	"time"

	"connectrpc.com/connect"
	storage "github.com/athNdev/carbon-panel/internal/db"
	"github.com/athNdev/carbon-panel/internal/docker"
	v1 "github.com/athNdev/carbon-panel/pkg/proto/carbonpanel/v1"
	"github.com/stretchr/testify/require"
)

// TestUpdateServerRetriesIdenticalMemoryAfterFailedRecreation reproduces
// OSS-526 at the RPC seam. A stopped-mode recreation persists the requested
// Memory before Docker replaces the container. When that replacement fails the
// row keeps the desired Memory, the old container identity and an error status.
// A whole-form retry then sends the identical Memory value. UpdateServer must
// finish the pending recovery instead of treating the already-stored value as a
// no-op and reporting a successful Save against the unchanged container.
func TestUpdateServerRetriesIdenticalMemoryAfterFailedRecreation(t *testing.T) {
	ctx := context.Background()
	svc, _ := newDockerPrivilegeTestService(t)
	api, creates, mu := memoryDockerAPI(t)
	_ = svc.docker.Close()
	client, err := docker.NewClient("tcp://"+strings.TrimPrefix(api.URL, "http://"), svc.log)
	require.NoError(t, err)
	defer func() { _ = client.Close() }()
	svc.docker, svc.pool = client, nil

	started := time.Now().Add(-time.Hour).Truncate(time.Second)
	server := &storage.Server{
		ID:          "oss526-memory-recovery",
		Name:        "OSS-526 Memory Recovery",
		NodeID:      "test-node",
		Status:      storage.StatusError,
		ContainerID: "observed",
		Port:        25764,
		Memory:      4096,
		MCVersion:   "1.21.1",
		ModLoader:   storage.ModLoaderVanilla,
		DockerImage: "java21",
		DataPath:    t.TempDir(),
		LastStarted: &started,
	}
	require.NoError(t, svc.store.CreateServer(ctx, server))
	require.NoError(t, svc.store.SaveServerConfig(ctx, svc.store.CreateDefaultServerConfig(server.ID)))

	response, err := svc.UpdateServer(ctxWithRole("operator"), connect.NewRequest(&v1.UpdateServerRequest{
		Id:     server.ID,
		Memory: 4096,
	}))
	require.NoError(t, err, "the retry itself must not refuse")
	require.NotNil(t, response)

	mu.Lock()
	createCount := len(*creates)
	mu.Unlock()
	require.Equal(t, 1, createCount,
		"identical Memory retry must attempt the pending container recreation, not report success without Docker")

	live, err := svc.store.GetServer(ctx, server.ID)
	require.NoError(t, err)
	require.Equal(t, "replacement-1", live.ContainerID,
		"Save reported success while the tracked container still had the old identity")
	require.Equal(t, storage.StatusStopped, live.Status)
	require.Equal(t, 4096, live.Memory)
}
