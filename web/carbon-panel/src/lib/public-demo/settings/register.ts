// SPDX-License-Identifier: MPL-2.0
// OSS-519 registration adapter. ConfigService and TaskService are backed by one
// per-session settings state so a demo visitor can edit settings, stage changes
// and trigger tasks without touching a real server.

import { ConfigService } from '$lib/proto/carbonpanel/v1/config_pb';
import { TaskService } from '$lib/proto/carbonpanel/v1/task_pb';
import type { PublicDemoRuntime } from '../runtime';
import { getDemoFleet } from '../fleet/register';
import { findDemoFleet } from '../fleet/registry';
import { createSeedModel } from '../fleet/seed';
import { applyDemoNextRestartBatch } from './config';
import {
	createDemoSettingsSession,
	createDemoSettingsSessionState,
	type DemoSettingsSession
} from './index';

const sessions = new WeakMap<PublicDemoRuntime, DemoSettingsSession>();
const registered = new WeakSet<PublicDemoRuntime>();

/** Seed settings for every server in the synthetic fleet seed. */
function demoSettingsServerIds(): string[] {
	return createSeedModel().servers.map((record) => record.server.id);
}

/**
 * A request names a server outside the seed only when the fleet created it in
 * this session. The fleet stays the source of truth, so reset drops created
 * IDs without adding a second fleet namespace to settings.
 */
function demoSettingsServerExists(runtime: PublicDemoRuntime): (serverId: string) => boolean {
	return (serverId) => findDemoFleet(runtime)?.state.server(serverId) !== undefined;
}

export function getDemoSettingsSession(runtime: PublicDemoRuntime): DemoSettingsSession {
	let session = sessions.get(runtime);
	if (!session) {
		session = createDemoSettingsSession(demoSettingsServerIds(), demoSettingsServerExists(runtime));
		sessions.set(runtime, session);
	}
	return session;
}

export function registerPublicDemoSettings(runtime: PublicDemoRuntime): void {
	const session = getDemoSettingsSession(runtime);
	runtime.registerService(ConfigService, session.config);
	runtime.registerService(TaskService, session.tasks);

	if (registered.has(runtime)) return;
	registered.add(runtime);
	// The fleet start/restart/recreate seam applies only NEXT_RESTART batches;
	// AT_TIME and IDLE remain staged for their own schedulers. The subscription
	// outlives reset(), matching the in-place state the handlers close over.
	getDemoFleet(runtime).onServerRunning(({ serverId }) => {
		applyDemoNextRestartBatch(session.state, serverId);
	});
	runtime.onReset(() => {
		// Handlers close over this state object, so replace its fields in place
		// rather than swapping a new object the registered closures cannot see.
		Object.assign(
			session.state,
			createDemoSettingsSessionState(demoSettingsServerIds(), demoSettingsServerExists(runtime))
		);
	});
}
