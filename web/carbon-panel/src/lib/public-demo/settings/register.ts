// SPDX-License-Identifier: MPL-2.0
// OSS-519 registration adapter. ConfigService and TaskService are backed by one
// per-session settings state so a demo visitor can edit settings, stage changes
// and trigger tasks without touching a real server.

import { ConfigService } from '$lib/proto/carbonpanel/v1/config_pb';
import { TaskService } from '$lib/proto/carbonpanel/v1/task_pb';
import type { PublicDemoRuntime } from '../runtime';
import { createSeedModel } from '../fleet/seed';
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

export function getDemoSettingsSession(runtime: PublicDemoRuntime): DemoSettingsSession {
	let session = sessions.get(runtime);
	if (!session) {
		session = createDemoSettingsSession(demoSettingsServerIds());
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
	runtime.onReset(() => {
		// Handlers close over this state object, so replace its fields in place
		// rather than swapping a new object the registered closures cannot see.
		Object.assign(session.state, createDemoSettingsSessionState(demoSettingsServerIds()));
	});
}
