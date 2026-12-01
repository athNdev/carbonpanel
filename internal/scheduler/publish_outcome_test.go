// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package scheduler

import (
	"context"
	"errors"
	"testing"

	"github.com/athNdev/carbon-panel/internal/docker"
	"github.com/athNdev/carbon-panel/internal/serverruntime"
	"github.com/athNdev/carbon-panel/internal/staging"
	"github.com/stretchr/testify/require"
)

func TestClassifyRecreateFailureKeepsPreAcceptanceFailuresDefinite(t *testing.T) {
	old := &docker.RecreateContainerResult{NewContainerID: "old"}
	require.False(t, staging.IsUncertainPublish(classifyRecreateFailure("old", old, errors.New("invalid port"))))
	require.True(t, staging.IsUncertainPublish(classifyRecreateFailure("old", old, context.DeadlineExceeded)))
	require.True(t, staging.IsUncertainPublish(classifyRecreateFailure("old", &docker.RecreateContainerResult{NewContainerID: "replacement"}, errors.New("start failed"))))
	require.True(t, staging.IsUncertainPublish(classifyRecreateFailure("old", nil, errors.New("daemon disconnected"))))
	require.True(t, staging.IsUncertainPublish(classifyRecreateFailure("old", old, &serverruntime.RecreationError{Persistence: errors.New("identity save failed")})))
}
