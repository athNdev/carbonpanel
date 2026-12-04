// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package services

import (
	"context"
	"errors"
	"fmt"

	"connectrpc.com/connect"
	"google.golang.org/protobuf/proto"

	storage "github.com/athNdev/carbon-panel/internal/db"
	v1 "github.com/athNdev/carbon-panel/pkg/proto/carbonpanel/v1"
)

// changedStopOnlyFields reports which restart-bound runtime values an immediate
// UpdateServer request actually changes. Presence alone is not a change: the
// whole-form editor sends unchanged values, and those must not be treated as a
// stop-only edit. OSS-509 owns the general no-op recreation behavior; this
// helper only decides whether the stop-only admission gate applies.
func changedStopOnlyFields(server *storage.Server, msg *v1.UpdateServerRequest) []string {
	if server == nil || msg == nil {
		return nil
	}
	var changed []string
	if msg.Port != nil && int(*msg.Port) != server.Port {
		changed = append(changed, "port")
	}
	if msg.GetMaxPlayers() > 0 && int(msg.GetMaxPlayers()) != server.MaxPlayers {
		changed = append(changed, "max players")
	}
	if msg.GetMemory() > 0 && int(msg.GetMemory()) != server.Memory {
		changed = append(changed, "memory")
	}
	if additionalPortsChanged(server.AdditionalPorts, msg.GetAdditionalPorts()) {
		changed = append(changed, "additional ports")
	}
	if msg.DockerOverrides != nil && !proto.Equal(msg.DockerOverrides, server.DockerOverrides) {
		changed = append(changed, "Docker overrides")
	}
	if msg.GetMcVersion() != "" && msg.GetMcVersion() != server.MCVersion {
		changed = append(changed, "Minecraft version")
	}
	if msg.GetModLoader() != "" && parseModLoaderString(msg.GetModLoader()) != server.ModLoader {
		changed = append(changed, "mod loader")
	}
	if msg.LoaderVersion != nil && *msg.LoaderVersion != server.LoaderVersion {
		changed = append(changed, "loader version")
	}
	if msg.GetDockerImage() != "" && msg.GetDockerImage() != server.DockerImage {
		changed = append(changed, "Docker image")
	}
	return changed
}

// additionalPortsChanged compares the whole-form editor's additional-port list
// with the stored one. The protocol defaults to TCP in the update path, so a
// stored "tcp" and an omitted protocol are the same publish. Order is part of
// the request identity here: a reorder still recreates the container.
func additionalPortsChanged(current, requested []*v1.AdditionalPort) bool {
	if len(requested) == 0 {
		return false
	}
	if len(current) != len(requested) {
		return true
	}
	for i := range current {
		if !proto.Equal(normalizeAdditionalPort(current[i]), normalizeAdditionalPort(requested[i])) {
			return true
		}
	}
	return false
}

func normalizeAdditionalPort(port *v1.AdditionalPort) *v1.AdditionalPort {
	if port == nil {
		return nil
	}
	out := proto.Clone(port).(*v1.AdditionalPort)
	if out.Protocol == "" {
		out.Protocol = "tcp"
	}
	return out
}

// confirmStoppedForRuntimeChange fails closed unless both the stored state and
// the owning node confirm the instance is stopped. Paused, deep-sleeping,
// starting and unknown containers are not confirmed stops; an unreachable node
// cannot prove one either.
func (s *ServerService) confirmStoppedForRuntimeChange(ctx context.Context, server *storage.Server) error {
	if server == nil {
		return connect.NewError(connect.CodeFailedPrecondition, errors.New("server is required"))
	}
	if server.ContainerID == "" {
		return nil
	}
	if server.Status != storage.StatusStopped {
		return connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf(
			"stop the server before changing restart-bound settings immediately; the recorded state is %q",
			server.Status))
	}
	dockerCli, err := s.getDockerClientStrict(server.NodeID)
	if err != nil || dockerCli == nil {
		if err == nil {
			err = errors.New("no Docker client for node")
		}
		return connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf(
			"cannot confirm server %s is stopped on node %s: %w", server.ID, server.NodeID, err))
	}
	status, err := dockerCli.GetContainerStatus(ctx, server.ContainerID)
	if err != nil {
		return connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf(
			"cannot confirm server %s is stopped: %w", server.ID, err))
	}
	if status != storage.StatusStopped {
		return connect.NewError(connect.CodeFailedPrecondition, fmt.Errorf(
			"stop the server before changing restart-bound settings immediately; the container is %q", status))
	}
	return nil
}
