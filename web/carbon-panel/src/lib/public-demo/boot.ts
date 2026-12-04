// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Boot-only registrations. These are intentionally the minimum reads the real
// shell/dashboard needs, backed by the shared demo model rather than HTTP. Any
// method not listed here is left to Connect's typed Unimplemented fallback.
import { Code, ConnectError } from '@connectrpc/connect';
import { AuthService } from '$lib/proto/carbonpanel/v1/auth_pb';
import { NodeService } from '$lib/proto/carbonpanel/v1/node_pb';
import { ServerService } from '$lib/proto/carbonpanel/v1/server_pb';
import { getPublicDemoRuntime } from './runtime';

const runtime = getPublicDemoRuntime();

runtime.registerService(AuthService, {
	getAuthStatus: () => ({
		localAuthEnabled: true,
		oidcEnabled: false,
		allowRegistration: false,
		firstUserSetup: false,
		anonymousAccessEnabled: false
	}),
	getCurrentUser: () => ({
		user: runtime.currentModel.session.user,
		permissions: runtime.currentModel.session.permissions,
		canLinkOidc: false
	})
});

runtime.registerService(NodeService, {
	listNodes: () => ({ nodes: runtime.currentModel.nodes }),
	getNode: (request) => {
		const node = runtime.currentModel.nodes.find((entry) => entry.id === request.id);
		if (!node) throw new ConnectError('Demo node not found.', Code.NotFound);
		return { node };
	}
});

runtime.registerService(ServerService, {
	listServers: () => ({ servers: runtime.currentModel.servers }),
	getServer: (request) => {
		const server = runtime.currentModel.servers.find((entry) => entry.id === request.id);
		if (!server) throw new ConnectError('Demo server not found.', Code.NotFound);
		return { server };
	},
	getServerLogs: (request) => {
		const logs = runtime.currentModel.logs.get(request.id) ?? [];
		const tail = request.tail > 0 ? logs.slice(-request.tail) : logs;
		return { logs: [...tail], total: logs.length };
	},
	clearServerLogs: (request) => {
		runtime.currentModel.logs.set(request.id, []);
		return {};
	}
});
