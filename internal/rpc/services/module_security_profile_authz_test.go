// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package services

import (
	"context"
	"testing"

	"connectrpc.com/connect"
	"github.com/athNdev/carbon-panel/internal/auth"
	"github.com/athNdev/carbon-panel/internal/config"
	storage "github.com/athNdev/carbon-panel/internal/db"
	"github.com/athNdev/carbon-panel/internal/docker"
	"github.com/athNdev/carbon-panel/internal/module"
	"github.com/athNdev/carbon-panel/internal/rbac"
	"github.com/athNdev/carbon-panel/pkg/logger"
	v1 "github.com/athNdev/carbon-panel/pkg/proto/carbonpanel/v1"
)

type profileAuthorizer struct {
	allow bool
	err   error
}

func (a profileAuthorizer) Enforce(_ []string, resource, action, _ string) (bool, error) {
	if resource != rbac.ResourceServers || action != rbac.ActionManageDockerPrivileged {
		return false, nil
	}
	return a.allow, a.err
}

// TestNamedModuleSecurityProfileRequiresElevatedPermission proves the named
// exception is gated at the RPC seam and fails closed on a missing identity,
// missing enforcer, denied decision or enforcer error.
func TestNamedModuleSecurityProfileRequiresElevatedPermission(t *testing.T) {
	user := auth.WithUser(context.Background(), &auth.AuthenticatedUser{
		ID: "u-1", Username: "user", Roles: []string{"user"},
	})

	cases := []struct {
		name     string
		ctx      context.Context
		enforcer ModuleAuthorizer
		grant    bool
	}{
		{"no identity", context.Background(), profileAuthorizer{allow: true}, false},
		{"no enforcer", user, nil, false},
		{"denied", user, profileAuthorizer{allow: false}, false},
		{"enforcer error", user, profileAuthorizer{allow: true, err: context.DeadlineExceeded}, false},
		{"granted", user, profileAuthorizer{allow: true}, true},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			svc := &ModuleService{enforcer: tc.enforcer, log: logger.New()}
			err := svc.requireModuleSecurityException(tc.ctx)
			if tc.grant {
				if err != nil {
					t.Fatalf("expected grant, got %v", err)
				}
				return
			}
			if err == nil {
				t.Fatalf("expected denial, got nil")
			}
			if got := connect.CodeOf(err); got != connect.CodePermissionDenied {
				t.Fatalf("code = %v, want permission_denied", got)
			}
		})
	}
}

// profileFixture stores a server and a module template requesting the named
// host-extension confinement profile. The returned manager has no Docker client:
// every case below must be decided before any container work is attempted.
func profileFixture(t *testing.T, ctx context.Context, templateMetadata map[string]string) (*storage.Store, *module.Manager, string, string) {
	t.Helper()
	store := setupTestStore(t)
	t.Cleanup(func() { _ = store.Close() })

	const serverID = "profile-server"
	const templateID = "profile-template"
	if err := store.CreateServer(ctx, &storage.Server{
		ID: serverID, Name: "Profile host", NodeID: "node", Status: storage.StatusStopped,
	}); err != nil {
		t.Fatalf("CreateServer: %v", err)
	}
	if err := store.CreateModuleTemplate(ctx, &storage.ModuleTemplate{
		ID: templateID, Name: "Host extension", DockerImage: "alpine:latest",
		Metadata: templateMetadata,
	}); err != nil {
		t.Fatalf("CreateModuleTemplate: %v", err)
	}
	manager := module.NewManager(store, nil, nil, &config.Config{}, nil, logger.New())
	return store, manager, serverID, templateID
}

func hostExtensionMetadata() map[string]string {
	return map[string]string{docker.ModuleSecurityProfileMetadataKey: docker.ModuleProfileHostExtension}
}

// A create that names the host-extension profile is refused before the module
// row (and therefore its asynchronous container worker) exists.
func TestCreateModuleHostExtensionRequiresElevatedPermission(t *testing.T) {
	ctx := context.Background()
	store, manager, serverID, templateID := profileFixture(t, ctx, hostExtensionMetadata())
	user := auth.WithUser(ctx, &auth.AuthenticatedUser{ID: "u-1", Username: "user", Roles: []string{"operator"}})

	cases := []struct {
		name     string
		ctx      context.Context
		enforcer ModuleAuthorizer
	}{
		{"no identity", ctx, nil},
		{"no enforcer", user, nil},
		{"denied", user, profileAuthorizer{allow: false}},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			svc := &ModuleService{store: store, moduleManager: manager, enforcer: tc.enforcer, log: logger.New()}
			_, err := svc.CreateModule(tc.ctx, connect.NewRequest(&v1.CreateModuleRequest{
				Name: "extension", ServerId: serverID, TemplateId: templateID,
			}))
			if got := connect.CodeOf(err); got != connect.CodePermissionDenied {
				t.Fatalf("CreateModule code = %v, want permission_denied (%v)", got, err)
			}
			modules, listErr := store.ListServerModules(tc.ctx, serverID)
			if listErr != nil {
				t.Fatalf("ListServerModules: %v", listErr)
			}
			if len(modules) != 0 {
				t.Fatalf("CreateModule persisted %d rows before the profile gate", len(modules))
			}
		})
	}
}

// A start that has no container yet provisions one from the template, so it
// must not bypass the create-time named-profile gate.
func TestStartModuleWithoutContainerRequiresHostExtensionPermission(t *testing.T) {
	ctx := context.Background()
	store, manager, serverID, templateID := profileFixture(t, ctx, hostExtensionMetadata())
	user := auth.WithUser(ctx, &auth.AuthenticatedUser{ID: "u-1", Username: "user", Roles: []string{"operator"}})

	mod := &storage.Module{
		ID: "profile-module", Name: "extension", ServerID: serverID, TemplateID: templateID,
		NodeID: "node", Status: storage.ModuleStatusStopped,
	}
	if err := store.CreateModule(ctx, mod); err != nil {
		t.Fatalf("CreateModule: %v", err)
	}

	cases := []struct {
		name     string
		ctx      context.Context
		enforcer ModuleAuthorizer
	}{
		{"no identity", ctx, nil},
		{"no enforcer", user, nil},
		{"denied", user, profileAuthorizer{allow: false}},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			svc := &ModuleService{store: store, moduleManager: manager, enforcer: tc.enforcer, log: logger.New()}
			_, err := svc.StartModule(tc.ctx, connect.NewRequest(&v1.StartModuleRequest{Id: mod.ID}))
			if got := connect.CodeOf(err); got != connect.CodePermissionDenied {
				t.Fatalf("StartModule code = %v, want permission_denied (%v)", got, err)
			}
			persisted, getErr := store.GetModule(tc.ctx, mod.ID)
			if getErr != nil {
				t.Fatalf("GetModule: %v", getErr)
			}
			if persisted.ContainerID != "" {
				t.Fatalf("StartModule provisioned container %q before the profile gate", persisted.ContainerID)
			}
		})
	}
}

// A start whose stored container ID is stale still re-provisions from the
// template: the manager clears the dead ID and recreates the container, so the
// named-profile gate must run before that manager call.
func TestStartModuleStaleContainerRequiresHostExtensionPermission(t *testing.T) {
	ctx := context.Background()
	store, manager, serverID, templateID := profileFixture(t, ctx, hostExtensionMetadata())
	user := auth.WithUser(ctx, &auth.AuthenticatedUser{ID: "u-1", Username: "user", Roles: []string{"operator"}})

	mod := &storage.Module{
		ID: "stale-module", Name: "extension", ServerID: serverID, TemplateID: templateID,
		NodeID: "node", Status: storage.ModuleStatusRunning, ContainerID: "stale-container",
	}
	if err := store.CreateModule(ctx, mod); err != nil {
		t.Fatalf("CreateModule: %v", err)
	}

	cases := []struct {
		name     string
		ctx      context.Context
		enforcer ModuleAuthorizer
	}{
		{"no identity", ctx, nil},
		{"no enforcer", user, nil},
		{"denied", user, profileAuthorizer{allow: false}},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			svc := &ModuleService{store: store, moduleManager: manager, enforcer: tc.enforcer, log: logger.New()}
			_, err := svc.StartModule(tc.ctx, connect.NewRequest(&v1.StartModuleRequest{Id: mod.ID}))
			if got := connect.CodeOf(err); got != connect.CodePermissionDenied {
				t.Fatalf("StartModule code = %v, want permission_denied (%v)", got, err)
			}
			persisted, getErr := store.GetModule(tc.ctx, mod.ID)
			if getErr != nil {
				t.Fatalf("GetModule: %v", getErr)
			}
			if persisted.ContainerID != "stale-container" {
				t.Fatalf("StartModule cleared the stale container before the profile gate: %q", persisted.ContainerID)
			}
		})
	}
}

// The stale-container path is gated only for the named exception: a baseline
// module still reaches the manager, which here fails for lack of a Docker
// client without clearing the stored ID.
func TestStartModuleStaleContainerHardenedProfileNeedsNoElevation(t *testing.T) {
	ctx := context.Background()
	store, manager, serverID, templateID := profileFixture(t, ctx, nil)
	mod := &storage.Module{
		ID: "hardened-stale-module", Name: "baseline", ServerID: serverID, TemplateID: templateID,
		NodeID: "node", Status: storage.ModuleStatusRunning, ContainerID: "stale-container",
	}
	if err := store.CreateModule(ctx, mod); err != nil {
		t.Fatalf("CreateModule: %v", err)
	}

	svc := &ModuleService{store: store, moduleManager: manager, log: logger.New()}
	_, err := svc.StartModule(ctx, connect.NewRequest(&v1.StartModuleRequest{Id: mod.ID}))
	if connect.CodeOf(err) == connect.CodePermissionDenied {
		t.Fatalf("hardened stale-container start was refused as permission_denied: %v", err)
	}
	persisted, getErr := store.GetModule(ctx, mod.ID)
	if getErr != nil {
		t.Fatalf("GetModule: %v", getErr)
	}
	if persisted.ContainerID != "stale-container" {
		t.Fatalf("hardened stale-container start mutated the stored container ID: %q", persisted.ContainerID)
	}
}

// The baseline profile demands no elevated grant: a start still reaches the
// manager (which here fails for lack of a Docker client), proving the new gate
// only fires for the named exception.
func TestStartModuleWithoutContainerHardenedProfileNeedsNoElevation(t *testing.T) {
	ctx := context.Background()
	store, manager, serverID, templateID := profileFixture(t, ctx, nil)
	mod := &storage.Module{
		ID: "hardened-module", Name: "baseline", ServerID: serverID, TemplateID: templateID,
		NodeID: "node", Status: storage.ModuleStatusStopped,
	}
	if err := store.CreateModule(ctx, mod); err != nil {
		t.Fatalf("CreateModule: %v", err)
	}

	svc := &ModuleService{store: store, moduleManager: manager, log: logger.New()}
	_, err := svc.StartModule(ctx, connect.NewRequest(&v1.StartModuleRequest{Id: mod.ID}))
	if connect.CodeOf(err) == connect.CodePermissionDenied {
		t.Fatalf("hardened start was refused as permission_denied: %v", err)
	}
}

// Recreation swaps in a container built from the template, so it must re-check
// the named-profile grant before the manager touches the existing container.
func TestRecreateModuleRequiresHostExtensionPermission(t *testing.T) {
	ctx := context.Background()
	store, manager, serverID, templateID := profileFixture(t, ctx, hostExtensionMetadata())
	user := auth.WithUser(ctx, &auth.AuthenticatedUser{ID: "u-1", Username: "user", Roles: []string{"operator"}})

	mod := &storage.Module{
		ID: "profile-module", Name: "extension", ServerID: serverID, TemplateID: templateID,
		NodeID: "node", Status: storage.ModuleStatusRunning, ContainerID: "existing-container",
	}
	if err := store.CreateModule(ctx, mod); err != nil {
		t.Fatalf("CreateModule: %v", err)
	}

	cases := []struct {
		name     string
		ctx      context.Context
		enforcer ModuleAuthorizer
	}{
		{"no identity", ctx, nil},
		{"no enforcer", user, nil},
		{"denied", user, profileAuthorizer{allow: false}},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			svc := &ModuleService{store: store, moduleManager: manager, enforcer: tc.enforcer, log: logger.New()}
			_, err := svc.RecreateModule(tc.ctx, connect.NewRequest(&v1.RecreateModuleRequest{Id: mod.ID}))
			if got := connect.CodeOf(err); got != connect.CodePermissionDenied {
				t.Fatalf("RecreateModule code = %v, want permission_denied (%v)", got, err)
			}
			persisted, getErr := store.GetModule(tc.ctx, mod.ID)
			if getErr != nil {
				t.Fatalf("GetModule: %v", getErr)
			}
			if persisted.ContainerID != "existing-container" {
				t.Fatalf("RecreateModule removed the container before the profile gate: %q", persisted.ContainerID)
			}
		})
	}
}
