// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package services

import (
	"context"
	"encoding/json"
	"testing"

	"connectrpc.com/connect"
	"github.com/athNdev/carbon-panel/internal/auth"
	storage "github.com/athNdev/carbon-panel/internal/db"
	"github.com/athNdev/carbon-panel/internal/docker"
	"github.com/athNdev/carbon-panel/internal/module"
	"github.com/athNdev/carbon-panel/pkg/logger"
	v1 "github.com/athNdev/carbon-panel/pkg/proto/carbonpanel/v1"
	"github.com/stretchr/testify/require"
)

func hostExtensionUser() context.Context {
	return auth.WithUser(context.Background(), &auth.AuthenticatedUser{
		ID: "u-1", Username: "operator", Roles: []string{"operator"},
	})
}

func decodeStoredApproval(t *testing.T, raw string) module.HostExtensionApproval {
	t.Helper()
	var approval module.HostExtensionApproval
	require.NoError(t, json.Unmarshal([]byte(raw), &approval))
	return approval
}

func TestCreateModuleHostExtensionPersistsApproval(t *testing.T) {
	ctx := context.Background()
	store, manager, serverID, templateID := profileFixture(t, ctx, hostExtensionMetadata())
	svc := &ModuleService{store: store, moduleManager: manager, enforcer: profileAuthorizer{allow: true}, log: logger.New()}

	resp, err := svc.CreateModule(hostExtensionUser(), connect.NewRequest(&v1.CreateModuleRequest{
		Name: "extension", ServerId: serverID, TemplateId: templateID,
	}))
	require.NoError(t, err)
	waitForModuleLifecycleFree(t, manager, serverID)

	stored, err := store.GetModule(ctx, resp.Msg.Module.Id)
	require.NoError(t, err)
	approval := decodeStoredApproval(t, stored.HostExtensionApproval)
	require.Equal(t, module.HostExtensionProvisionScope, approval.Scope)
	require.Equal(t, "u-1", approval.ActorID)
	require.Equal(t, "operator", approval.ActorName)
	require.Equal(t, templateID, approval.TemplateID)
	require.Equal(t, docker.ModuleProfileHostExtension, approval.Profile)
	require.False(t, approval.ApprovedAt.IsZero())
}

func TestUpdateModuleHostExtensionRefreshesApproval(t *testing.T) {
	ctx := context.Background()
	store, manager, serverID, templateID := profileFixture(t, ctx, hostExtensionMetadata())
	mod := &storage.Module{
		ID: "refresh-update", Name: "extension", ServerID: serverID, TemplateID: templateID,
		NodeID: "local", Status: storage.ModuleStatusStopped, HostExtensionApproval: "stale",
	}
	require.NoError(t, store.CreateModule(ctx, mod))

	svc := &ModuleService{store: store, moduleManager: manager, enforcer: profileAuthorizer{allow: true}, log: logger.New()}
	name := "renamed"
	_, err := svc.UpdateModule(hostExtensionUser(), connect.NewRequest(&v1.UpdateModuleRequest{Id: mod.ID, Name: &name}))
	require.NoError(t, err)

	stored, err := store.GetModule(ctx, mod.ID)
	require.NoError(t, err)
	approval := decodeStoredApproval(t, stored.HostExtensionApproval)
	require.Equal(t, "u-1", approval.ActorID)
	require.Equal(t, templateID, approval.TemplateID)
	require.Equal(t, name, stored.Name)
}

func TestUpdateModuleHostExtensionStagedRefreshesApproval(t *testing.T) {
	ctx := context.Background()
	store, manager, serverID, templateID := profileFixture(t, ctx, hostExtensionMetadata())
	mod := &storage.Module{
		ID: "refresh-stage", Name: "extension", ServerID: serverID, TemplateID: templateID,
		NodeID: "local", Status: storage.ModuleStatusStopped, HostExtensionApproval: "stale", Memory: 512,
	}
	require.NoError(t, store.CreateModule(ctx, mod))

	svc := &ModuleService{store: store, moduleManager: manager, enforcer: profileAuthorizer{allow: true}, log: logger.New()}
	memory := int32(1024)
	_, err := svc.UpdateModule(hostExtensionUser(), connect.NewRequest(&v1.UpdateModuleRequest{
		Id: mod.ID, Memory: &memory, Stage: true,
	}))
	require.NoError(t, err)

	stored, err := store.GetModule(ctx, mod.ID)
	require.NoError(t, err)
	approval := decodeStoredApproval(t, stored.HostExtensionApproval)
	require.Equal(t, "u-1", approval.ActorID)
	require.Equal(t, 512, stored.Memory, "staging must not apply the memory change")
	rows, err := store.ListStagedContent(ctx, serverID)
	require.NoError(t, err)
	require.Len(t, rows, 1)
}

func TestDeniedUpdateModuleLeavesExistingApprovalAlone(t *testing.T) {
	ctx := context.Background()
	store, manager, serverID, templateID := profileFixture(t, ctx, hostExtensionMetadata())
	mod := &storage.Module{
		ID: "denied-update", Name: "extension", ServerID: serverID, TemplateID: templateID,
		NodeID: "local", Status: storage.ModuleStatusStopped, HostExtensionApproval: "stale",
	}
	require.NoError(t, store.CreateModule(ctx, mod))

	svc := &ModuleService{store: store, moduleManager: manager, enforcer: profileAuthorizer{allow: false}, log: logger.New()}
	name := "forged"
	_, err := svc.UpdateModule(hostExtensionUser(), connect.NewRequest(&v1.UpdateModuleRequest{Id: mod.ID, Name: &name}))
	require.Equal(t, connect.CodePermissionDenied, connect.CodeOf(err))

	stored, err := store.GetModule(ctx, mod.ID)
	require.NoError(t, err)
	require.Equal(t, "stale", stored.HostExtensionApproval)
	require.Equal(t, "extension", stored.Name)
}

func TestRecreateModuleHostExtensionRefreshesApproval(t *testing.T) {
	ctx := context.Background()
	store, manager, serverID, templateID := profileFixture(t, ctx, hostExtensionMetadata())
	mod := &storage.Module{
		ID: "refresh-recreate", Name: "extension", ServerID: serverID, TemplateID: templateID,
		NodeID: "local", Status: storage.ModuleStatusStopped, ContainerID: "existing", HostExtensionApproval: "stale",
	}
	require.NoError(t, store.CreateModule(ctx, mod))

	svc := &ModuleService{store: store, moduleManager: manager, enforcer: profileAuthorizer{allow: true}, log: logger.New()}
	_, err := svc.RecreateModule(hostExtensionUser(), connect.NewRequest(&v1.RecreateModuleRequest{Id: mod.ID}))
	require.NotEqual(t, connect.CodePermissionDenied, connect.CodeOf(err))

	stored, err := store.GetModule(ctx, mod.ID)
	require.NoError(t, err)
	approval := decodeStoredApproval(t, stored.HostExtensionApproval)
	require.Equal(t, "u-1", approval.ActorID)
	require.Equal(t, templateID, approval.TemplateID)
}

func TestUpdateModuleBaselineProfileWritesNoApproval(t *testing.T) {
	ctx := context.Background()
	store, manager, serverID, templateID := profileFixture(t, ctx, nil)
	mod := &storage.Module{
		ID: "baseline-approval", Name: "baseline", ServerID: serverID, TemplateID: templateID,
		NodeID: "local", Status: storage.ModuleStatusStopped,
	}
	require.NoError(t, store.CreateModule(ctx, mod))

	svc := &ModuleService{store: store, moduleManager: manager, log: logger.New()}
	name := "renamed"
	_, err := svc.UpdateModule(ctx, connect.NewRequest(&v1.UpdateModuleRequest{Id: mod.ID, Name: &name}))
	require.NoError(t, err)

	stored, err := store.GetModule(ctx, mod.ID)
	require.NoError(t, err)
	require.Empty(t, stored.HostExtensionApproval)
}
