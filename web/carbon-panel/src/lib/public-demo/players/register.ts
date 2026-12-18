// SPDX-License-Identifier: MPL-2.0
// OSS-520 registration adapter. Only the read side of PlayerService is mounted;
// banning, kicking, operator/allowlist writes, bulk actions, undo and skin
// refresh stay unmapped so Connect returns a typed Unimplemented refusal.

import { PlayerService } from '$lib/proto/carbonpanel/v1/player_pb';
import { findDemoFleet } from '../fleet/registry';
import type { PublicDemoRuntime } from '../runtime';
import { createDemoPlayerService } from './service';

const registered = new WeakSet<PublicDemoRuntime>();

export function registerPublicDemoPlayers(runtime: PublicDemoRuntime): void {
	const service = createDemoPlayerService(() => findDemoFleet(runtime));
	runtime.registerService(PlayerService, service);

	if (registered.has(runtime)) return;
	registered.add(runtime);
	// The directory is immutable and the service reads the current fleet on
	// every call, so a reset needs no listener and cannot leak visitor state.
}
