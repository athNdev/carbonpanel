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

	"github.com/athNdev/carbon-panel/internal/activity"
	"github.com/athNdev/carbon-panel/internal/auth"
	storage "github.com/athNdev/carbon-panel/internal/db"
	"github.com/athNdev/carbon-panel/pkg/logger"
	v1 "github.com/athNdev/carbon-panel/pkg/proto/carbonpanel/v1"
)

type subuserAuditFixture struct {
	store   *storage.Store
	service *SubuserService
	ctx     context.Context
}

func newSubuserAuditFixture(t *testing.T) *subuserAuditFixture {
	t.Helper()
	store := setupTestStore(t)
	t.Cleanup(func() { _ = store.Close() })

	ctx := auth.WithUser(context.Background(), &auth.AuthenticatedUser{
		ID: "u-admin", Username: "admin", Roles: []string{"admin"},
	})
	if err := store.CreateUser(ctx, &storage.User{
		ID: "target-user", Username: "target", AuthProvider: "local", IsActive: true,
	}); err != nil {
		t.Fatalf("CreateUser: %v", err)
	}
	if err := store.CreateServer(ctx, &storage.Server{
		ID: "srv-1", Name: "srv-1", DataPath: t.TempDir(), NodeID: "local",
	}); err != nil {
		t.Fatalf("CreateServer: %v", err)
	}
	return &subuserAuditFixture{
		store:   store,
		service: NewSubuserService(store, logger.New()),
		ctx:     ctx,
	}
}

func (f *subuserAuditFixture) rows(t *testing.T, event string) []storage.ActivityLog {
	t.Helper()
	var rows []storage.ActivityLog
	if err := f.store.DB().Where("event = ?", event).Find(&rows).Error; err != nil {
		t.Fatalf("load %s activity: %v", event, err)
	}
	return rows
}

func decodeAuditProps(t *testing.T, row storage.ActivityLog) map[string]any {
	t.Helper()
	props := map[string]any{}
	if err := json.Unmarshal([]byte(row.Properties), &props); err != nil {
		t.Fatalf("decode properties %q: %v", row.Properties, err)
	}
	return props
}

func TestSetSubuserRecordsAuditRow(t *testing.T) {
	f := newSubuserAuditFixture(t)
	permissions := []string{"servers.start", "servers.stop"}

	if _, err := f.service.SetSubuser(f.ctx, connect.NewRequest(&v1.SetSubuserRequest{
		ServerId: "srv-1", UserId: "target-user", Permissions: permissions,
	})); err != nil {
		t.Fatalf("SetSubuser: %v", err)
	}

	rows := f.rows(t, activity.EventSubuserSet)
	if len(rows) != 1 {
		t.Fatalf("subuser.set rows = %d, want 1", len(rows))
	}
	row := rows[0]
	if row.ActorID != "u-admin" || row.ActorName != "admin" {
		t.Fatalf("actor = %q/%q, want u-admin/admin", row.ActorID, row.ActorName)
	}
	if row.SubjectTyp != "server" {
		t.Fatalf("subject type = %q, want server", row.SubjectTyp)
	}
	if row.SubjectID != "srv-1" || row.ServerID != "srv-1" {
		t.Fatalf("subject/server id = %q/%q, want srv-1/srv-1", row.SubjectID, row.ServerID)
	}

	props := decodeAuditProps(t, row)
	if props["user_id"] != "target-user" {
		t.Fatalf("user_id = %v, want target-user", props["user_id"])
	}
	gotPermissions, ok := props["permissions"].([]any)
	if !ok || len(gotPermissions) != len(permissions) {
		t.Fatalf("permissions = %v, want %v", props["permissions"], permissions)
	}
	for i, want := range permissions {
		if gotPermissions[i] != want {
			t.Fatalf("permissions[%d] = %v, want %s", i, gotPermissions[i], want)
		}
	}
}

func TestRemoveSubuserRecordsAuditRow(t *testing.T) {
	f := newSubuserAuditFixture(t)
	if err := f.store.UpsertSubuser(f.ctx, "srv-1", "target-user", []string{"servers.start"}); err != nil {
		t.Fatalf("UpsertSubuser: %v", err)
	}

	if _, err := f.service.RemoveSubuser(f.ctx, connect.NewRequest(&v1.RemoveSubuserRequest{
		ServerId: "srv-1", UserId: "target-user",
	})); err != nil {
		t.Fatalf("RemoveSubuser: %v", err)
	}

	rows := f.rows(t, activity.EventSubuserRemove)
	if len(rows) != 1 {
		t.Fatalf("subuser.remove rows = %d, want 1", len(rows))
	}
	row := rows[0]
	if row.ActorID != "u-admin" || row.ActorName != "admin" {
		t.Fatalf("actor = %q/%q, want u-admin/admin", row.ActorID, row.ActorName)
	}
	if row.SubjectTyp != "server" {
		t.Fatalf("subject type = %q, want server", row.SubjectTyp)
	}
	if row.SubjectID != "srv-1" || row.ServerID != "srv-1" {
		t.Fatalf("subject/server id = %q/%q, want srv-1/srv-1", row.SubjectID, row.ServerID)
	}

	props := decodeAuditProps(t, row)
	if len(props) != 1 || props["user_id"] != "target-user" {
		t.Fatalf("properties = %v, want only user_id=target-user", props)
	}
}

func TestSetSubuserFailureWritesNoAuditRow(t *testing.T) {
	f := newSubuserAuditFixture(t)

	_, err := f.service.SetSubuser(f.ctx, connect.NewRequest(&v1.SetSubuserRequest{
		ServerId: "srv-1", UserId: "missing-user", Permissions: []string{"servers.start"},
	}))
	if connect.CodeOf(err) != connect.CodeNotFound {
		t.Fatalf("SetSubuser error = %v, want not_found", err)
	}

	var count int64
	if err := f.store.DB().Model(&storage.ActivityLog{}).Count(&count).Error; err != nil {
		t.Fatalf("count activity: %v", err)
	}
	if count != 0 {
		t.Fatalf("activity rows = %d, want none for a rejected set", count)
	}
}
