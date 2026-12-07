// SPDX-License-Identifier: MPL-2.0
// Bounded application-log reads for the public demo. The demo host has no log
// file, so the Settings -> Logs tab gets a small seeded transcript that names
// the synthetic session instead of blaming file logging or probing the host.

import { create } from '@bufbuild/protobuf';
import type { PublicDemoRuntime } from '../runtime';
import {
	GetApplicationLogsResponseSchema,
	type GetApplicationLogsRequest
} from '$lib/proto/carbonpanel/v1/support_pb';

const DEMO_LOG_LIMIT = 100;

function demoLogLines(generation: number): string[] {
	return [
		'2026-12-04T12:00:00.000Z INFO carbon-panel public demo: synthetic session started',
		`2026-12-04T12:00:00.100Z INFO carbon-panel public demo: generation ${generation}`,
		'2026-12-04T12:00:00.200Z INFO carbon-panel public demo: loaded 2 nodes and 3 seeded servers',
		'2026-12-04T12:00:00.300Z INFO carbon-panel public demo: settings adapters registered (config, tasks, users, roles)',
		'2026-12-04T12:00:00.400Z INFO carbon-panel public demo: application logs are seeded, not read from a host file',
		'2026-12-04T12:00:00.500Z INFO carbon-panel public demo: no controller, Docker host, proxy or provider is connected',
		'2026-12-04T12:00:00.600Z INFO carbon-panel public demo: requests stay in this tab; reset discards demo state'
	];
}

export function createDemoSupportHandlers(runtime: PublicDemoRuntime) {
	return {
		async getApplicationLogs(req: GetApplicationLogsRequest) {
			const lines = demoLogLines(runtime.currentModel.generation);
			const requested = req.tail > 0 ? req.tail : lines.length;
			const bounded = Math.min(requested, DEMO_LOG_LIMIT);
			const selected = bounded > 0 ? lines.slice(-bounded) : [];
			const content = selected.length > 0 ? `${selected.join('\n')}\n` : '';
			return create(GetApplicationLogsResponseSchema, {
				content,
				filename: 'carbon-panel-demo.log',
				size: BigInt(new TextEncoder().encode(content).length)
			});
		}
	};
}

export type DemoSupportHandlers = ReturnType<typeof createDemoSupportHandlers>;
