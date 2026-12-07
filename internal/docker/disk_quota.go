// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

package docker

import (
	"fmt"
	"strings"

	"github.com/moby/moby/api/types/container"
)

// Disk quota capability reasons. They are explicit so a caller can tell the
// difference between "not configured" and "configured but not enforceable".
const (
	DiskQuotaReasonNotRequested      = "not_requested"
	DiskQuotaReasonReadOnlyRootFS    = "read_only_rootfs"
	DiskQuotaReasonHostConfigMissing = "host_config_missing"
	DiskQuotaReasonDaemonUnavailable = "daemon_capabilities_unavailable"
	DiskQuotaReasonRootless          = "rootless_daemon"
	DiskQuotaReasonUsernsRemap       = "userns_remap"
	DiskQuotaReasonStorageDriver     = "storage_driver_unsupported"
	DiskQuotaReasonBackingFilesystem = "backing_filesystem_unsupported"
)

// DiskQuotaCapability is the result of asking whether the daemon can enforce a
// container writable-layer size limit. Applied is true only when storage-opt
// size was actually set. Supported is false when the configured request cannot
// be enforced; callers must fail closed rather than silently ignore it.
type DiskQuotaCapability struct {
	RequestedMB int64
	Supported   bool
	Applied     bool
	Reason      string
	Detail      string
}

// DiskQuotaUnsupportedError reports a configured writable-layer limit that the
// daemon cannot enforce. It is returned from the container-create path.
type DiskQuotaUnsupportedError struct {
	Capability DiskQuotaCapability
}

func (e *DiskQuotaUnsupportedError) Error() string {
	c := e.Capability
	detail := ""
	if c.Detail != "" {
		detail = ": " + c.Detail
	}
	return fmt.Sprintf("writable-layer disk quota %d MB is not enforceable (%s)%s", c.RequestedMB, c.Reason, detail)
}

// ApplyDiskQuotaIfSupported sets storage-opt size only when the daemon
// capability check says the driver/rootless/userns combination supports it.
// The returned capability is always explicit. For a configured writable root
// that cannot be capped, an error is returned so create fails closed.
//
// A read-only root has no writable layer to cap; that is not an error, but the
// capability still reports Reason=read_only_rootfs so the API view can explain
// why the configured limit is not effective.
func ApplyDiskQuotaIfSupported(hostConfig *container.HostConfig, diskMB int64, writableRoot bool, daemon *DaemonEnforcement) (DiskQuotaCapability, error) {
	capability := DiskQuotaCapability{
		RequestedMB: diskMB,
		Supported:   true,
		Reason:      DiskQuotaReasonNotRequested,
	}
	if diskMB <= 0 {
		return capability, nil
	}
	if !writableRoot {
		capability.Reason = DiskQuotaReasonReadOnlyRootFS
		return capability, nil
	}
	unsupported := func(reason, detail string) (DiskQuotaCapability, error) {
		capability.Supported = false
		capability.Reason = reason
		capability.Detail = detail
		return capability, &DiskQuotaUnsupportedError{Capability: capability}
	}
	if hostConfig == nil {
		return unsupported(DiskQuotaReasonHostConfigMissing, "")
	}
	if daemon == nil {
		return unsupported(DiskQuotaReasonDaemonUnavailable, "Docker /info capability check did not complete")
	}
	if daemon.Rootless {
		return unsupported(DiskQuotaReasonRootless, "rootless Docker does not qualify storage-opt size")
	}
	if daemon.UsernsRemap {
		return unsupported(DiskQuotaReasonUsernsRemap, "user-namespace remapping does not qualify storage-opt size")
	}
	driver := strings.TrimSpace(daemon.StorageDriver)
	if !strings.EqualFold(driver, "overlay2") {
		return unsupported(DiskQuotaReasonStorageDriver, fmt.Sprintf("storage driver %q does not support storage-opt size", driver))
	}
	if !daemon.WritableLayerQuotaSupported {
		return unsupported(DiskQuotaReasonBackingFilesystem, "overlay2 backing filesystem is not xfs with project quotas")
	}

	ApplyDiskQuota(hostConfig, diskMB)
	capability.Applied = true
	return capability, nil
}
