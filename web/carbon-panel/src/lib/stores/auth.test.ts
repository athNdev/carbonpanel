// SPDX-License-Identifier: MPL-2.0
// First-user setup is a server-reported bootstrap state. A successful login or
// session validation must clear the client copy so route-change layout logic
// does not reset an authenticated inventory.

import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { get } from 'svelte/store';
import '../../../test/dom-setup.mjs';
// @ts-expect-error -- Bun supplies this test-only module; the app tsconfig omits Bun types.
import { mock } from 'bun:test';

mock.module('$app/navigation', () => ({
	goto: () => Promise.resolve(),
	invalidateAll: () => Promise.resolve(),
	onNavigate: () => {},
	beforeNavigate: () => {},
	afterNavigate: () => {},
	pushState: () => {},
	replaceState: () => {},
	preloadData: () => Promise.resolve()
}));
mock.module('$app/paths', () => ({
	resolve: (path: string) => path
}));
mock.module('$app/env', () => ({ browser: false }));

const { rpcClient } = await import('$lib/api/rpc-client');
const { authStore } = await import('$lib/stores/auth');

const authClient = rpcClient.auth as unknown as {
	getAuthStatus: () => Promise<{
		localAuthEnabled: boolean;
		oidcEnabled: boolean;
		firstUserSetup: boolean;
		allowRegistration: boolean;
		anonymousAccessEnabled: boolean;
	}>;
	login: (request: unknown) => Promise<{
		token: string;
		user: { id: string; username: string };
	}>;
	getCurrentUser: () => Promise<{
		user: { id: string; username: string };
		permissions: Array<{ resource: string; action: string; objectId: string }>;
		canLinkOidc: boolean;
	}>;
	logout: () => Promise<Record<string, never>>;
	useRecoveryKey: () => Promise<Record<string, never>>;
};
const realAuthMethods = {
	getAuthStatus: authClient.getAuthStatus.bind(authClient),
	login: authClient.login.bind(authClient),
	getCurrentUser: authClient.getCurrentUser.bind(authClient),
	logout: authClient.logout.bind(authClient),
	useRecoveryKey: authClient.useRecoveryKey.bind(authClient)
};

const user = { id: 'fixture', username: 'Fixture' };
Object.assign(authClient, {
	getAuthStatus: async () => ({
		localAuthEnabled: true,
		oidcEnabled: false,
		firstUserSetup: true,
		allowRegistration: false,
		anonymousAccessEnabled: false
	}),
	login: async () => ({ token: 'fixture-token', user }),
	getCurrentUser: async () => ({
		user,
		permissions: [{ resource: '*', action: '*', objectId: '*' }],
		canLinkOidc: false
	}),
	logout: async () => ({}),
	useRecoveryKey: async () => ({})
});

after(() => {
	Object.assign(authClient, realAuthMethods);
});

test('successful login clears a stale first-user setup flag', async () => {
	await authStore.checkAuthStatus();
	assert.equal(get(authStore).firstUserSetup, true, 'server reports first-user setup');

	await authStore.login('fixture', 'fixture-password');

	const state = get(authStore);
	assert.equal(state.isAuthenticated, true);
	assert.equal(state.firstUserSetup, false, 'login must clear the bootstrap flag');
});

test('successful session validation clears a stale first-user setup flag', async () => {
	await authStore.useRecoveryKey('fixture-recovery-key');
	assert.equal(get(authStore).firstUserSetup, true, 'recovery restores first-user setup');

	authStore.setToken('fixture-token');
	assert.equal(await authStore.validateSession(), true);

	const state = get(authStore);
	assert.equal(state.firstUserSetup, false, 'a validated authenticated session is not setup');
	assert.equal(state.isAuthenticated, true);
});
