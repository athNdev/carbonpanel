// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package scheduler

import (
	"context"
	"encoding/json"
	"testing"

	"github.com/athNdev/carbon-panel/internal/activity"
	storage "github.com/athNdev/carbon-panel/internal/db"
	"github.com/athNdev/carbon-panel/internal/docker"
	"github.com/athNdev/carbon-panel/internal/module"
	"github.com/athNdev/carbon-panel/internal/staging"
	"github.com/athNdev/carbon-panel/pkg/logger"
	"github.com/stretchr/testify/require"
)

func seedSchedulerModule(t *testing.T, store *storage.Store, serverID, moduleID, templateID string, hostExtension bool, marker string) {
	t.Helper()
	metadata := map[string]string(nil)
	if hostExtension {
		metadata = map[string]string{docker.ModuleSecurityProfileMetadataKey: docker.ModuleProfileHostExtension}
	}
	require.NoError(t, store.DB().Create(&storage.ModuleTemplate{
		ID: templateID, Name: templateID, DockerImage: "example/extension:test",
		Metadata: metadata,
	}).Error)
	require.NoError(t, store.DB().Create(&storage.Module{
		ID: moduleID, Name: moduleID, ServerID: serverID, TemplateID: templateID,
		NodeID: "local", Status: storage.ModuleStatusRunning, ContainerID: "existing",
		HostExtensionApproval: marker,
	}).Error)
}

func TestPublishStagedBatchDeniesHostExtensionWithoutApproval(t *testing.T) {
	ctx := context.Background()
	store := setupTestStore(t)
	t.Cleanup(func() { _ = store.Close() })
	server := &storage.Server{ID: "srv-publish", Name: "server", NodeID: "local", Status: storage.StatusStopped}
	require.NoError(t, store.CreateServer(ctx, server))
	seedSchedulerModule(t, store, server.ID, "mod-publish", "tmpl-host", true, "")

	scheduler := NewScheduler(store, nil, nil, nil, nil, logger.New())
	calls := 0
	scheduler.SetModuleRecreator(func(context.Context, string) error {
		calls++
		return nil
	})

	err := scheduler.publishStagedBatch(ctx, server, staging.Plan{ModuleIDs: []string{"mod-publish"}})
	require.Error(t, err)
	require.True(t, module.IsHostExtensionProvisioningDenied(err))
	require.Zero(t, calls, "a denial must not reach the module recreate callback")
	requireAuditDenial(t, store, "mod-publish")
	stopped, err := store.GetModule(ctx, "mod-publish")
	require.NoError(t, err)
	require.Equal(t, storage.ModuleStatusStopped, stopped.Status, "a denial leaves the module stopped")
}

func TestPublishStagedBatchAllowsHostExtensionWithMatchingApproval(t *testing.T) {
	ctx := context.Background()
	store := setupTestStore(t)
	t.Cleanup(func() { _ = store.Close() })
	server := &storage.Server{ID: "srv-allowed", Name: "server", NodeID: "local", Status: storage.StatusStopped}
	require.NoError(t, store.CreateServer(ctx, server))
	template := &storage.ModuleTemplate{
		ID: "tmpl-allowed", Name: "tmpl-allowed", DockerImage: "example/extension:test",
		Metadata: map[string]string{docker.ModuleSecurityProfileMetadataKey: docker.ModuleProfileHostExtension},
	}
	require.NoError(t, store.DB().Create(template).Error)
	approval, ok := module.BuildHostExtensionApproval(template, "user-1", "operator", false)
	require.True(t, ok)
	require.NoError(t, store.DB().Create(&storage.Module{
		ID: "mod-allowed", Name: "module", ServerID: server.ID, TemplateID: template.ID,
		NodeID: "local", Status: storage.ModuleStatusRunning, ContainerID: "existing",
		HostExtensionApproval: approval,
	}).Error)

	scheduler := NewScheduler(store, nil, nil, nil, nil, logger.New())
	calls := 0
	scheduler.SetModuleRecreator(func(context.Context, string) error {
		calls++
		return nil
	})
	require.NoError(t, scheduler.publishStagedBatch(ctx, server, staging.Plan{ModuleIDs: []string{"mod-allowed"}}))
	require.Equal(t, 1, calls)
}

func TestPublishStagedBatchBaselineNeedsNoApproval(t *testing.T) {
	ctx := context.Background()
	store := setupTestStore(t)
	t.Cleanup(func() { _ = store.Close() })
	server := &storage.Server{ID: "srv-baseline", Name: "server", NodeID: "local", Status: storage.StatusStopped}
	require.NoError(t, store.CreateServer(ctx, server))
	seedSchedulerModule(t, store, server.ID, "mod-baseline", "tmpl-baseline", false, "")

	scheduler := NewScheduler(store, nil, nil, nil, nil, logger.New())
	calls := 0
	scheduler.SetModuleRecreator(func(context.Context, string) error {
		calls++
		return nil
	})
	require.NoError(t, scheduler.publishStagedBatch(ctx, server, staging.Plan{ModuleIDs: []string{"mod-baseline"}}))
	require.Equal(t, 1, calls)
}

func TestScheduledRestartStagedModuleDeniedWithoutApproval(t *testing.T) {
	ctx := context.Background()
	store := setupTestStore(t)
	t.Cleanup(func() { _ = store.Close() })
	server := &storage.Server{
		ID: "srv-restart", Name: "server", NodeID: "local", Status: storage.StatusRunning,
		DataPath: t.TempDir(),
	}
	require.NoError(t, store.CreateServer(ctx, server))
	seedSchedulerModule(t, store, server.ID, "mod-restart", "tmpl-restart", true, "")

	_, err := staging.StageModuleChange(ctx, store, server, "mod-restart", "restart", true,
		map[string]staging.ModuleField{"memory": {Base: 512, Value: 1024}})
	require.NoError(t, err)

	calls := 0
	handled, err := recreateForPendingStagedConfig(ctx, store, nil, logger.New(), server, true, true,
		func(context.Context, string) error {
			calls++
			return nil
		})
	require.True(t, handled)
	require.Error(t, err)
	require.True(t, module.IsHostExtensionProvisioningDenied(err))
	require.Zero(t, calls, "scheduled restart must not reach the module recreate callback")

	// The staged row and the live module fields stay recoverable for an
	// operator grant rather than being silently dropped.
	rows, listErr := store.ListStagedContent(ctx, server.ID)
	require.NoError(t, listErr)
	require.Len(t, rows, 1)
	live, getErr := store.GetModule(ctx, "mod-restart")
	require.NoError(t, getErr)
	require.Equal(t, 512, live.Memory, "failed apply must restore the live module row")
	requireAuditDenial(t, store, "mod-restart")
}

func requireAuditDenial(t *testing.T, store *storage.Store, moduleID string) {
	t.Helper()
	var rows []storage.ActivityLog
	require.NoError(t, store.DB().Where("event = ? AND subject_id = ?", activity.EventModuleHostExtensionProvisionDenied, moduleID).Find(&rows).Error)
	require.NotEmpty(t, rows, "denial must be written to the activity audit trail")
	var props map[string]string
	require.NoError(t, json.Unmarshal([]byte(rows[0].Properties), &props))
	require.Equal(t, moduleID, props["module_id"])
	require.NotEmpty(t, props["reason"])
	require.NotEmpty(t, props["template_id"])
	require.NotEmpty(t, props["server_id"])
}
