// SPDX-License-Identifier: MPL-2.0
// Route-level proof for the public-demo login honesty change. The route asks the
// build-selected session seam whether this is the isolated synthetic build; the
// mutable mock below exercises both answers in one process. The ordinary answer
// is restored after the file so later modules see the production seam.
import test, { after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { get } from 'svelte/store';
import '../../../test/dom-setup.mjs';
// @ts-expect-error -- Bun supplies this test-only module; the app tsconfig omits Bun types.
import { mock } from 'bun:test';

const gotoPaths: string[] = [];
mock.module('$app/navigation', () => ({
	goto: (path: string) => {
		gotoPaths.push(path);
		return Promise.resolve();
	},
	beforeNavigate: () => {},
	afterNavigate: () => {},
	invalidateAll: async () => {},
	onNavigate: () => {},
	pushState: () => {},
	replaceState: () => {},
	preloadData: async () => {}
}));
mock.module('$app/paths', () => ({
	resolve: (path: string) => path,
	asset: (path: string) => path
}));
mock.module('$app/env', () => ({ browser: true }));
mock.module('$app/state', () => ({
	page: { url: new URL('http://localhost/login'), params: {}, data: {} }
}));
mock.module('svelte-sonner', () => ({
	toast: { success: () => {}, error: () => {}, info: () => {} }
}));

// The build alias points this specifier at the demo session module. The mutable
// flag lets one process mount both sides of the same seam; set it back to the
// ordinary value for any later files that import the layout.
let demoMode = true;
mock.module('$lib/api/panel-session', () => ({
	PANEL_SESSION_KIND: demoMode ? 'public-demo' : 'production',
	isPublicDemoSession: () => demoMode,
	preparePanelSession: async () => ({ loadedAdapters: [], guardInstalled: false })
}));

const flush = async (ms = 50) => {
	await new Promise((resolve) => setTimeout(resolve, ms));
};

async function waitFor(check: () => boolean, message: string, timeoutMs = 5_000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (check()) return;
		await flush(25);
	}
	throw new Error(message);
}

const cleanAuthState = {
	user: null,
	token: null,
	permissions: [],
	isAuthenticated: false,
	isLoading: false,
	localAuthEnabled: true,
	oidcEnabled: false,
	canLinkOidc: false,
	firstUserSetup: false,
	allowRegistration: false,
	anonymousAccessEnabled: false
};

const calls = {
	getAuthStatus: 0,
	getCurrentUser: 0,
	login: 0,
	register: 0,
	validateInvite: 0,
	getOIDCLoginURL: 0,
	useRecoveryKey: 0,
	logout: 0
};
type AuthMethod = keyof typeof calls;

const authStatusResponse = {
	localAuthEnabled: true,
	oidcEnabled: false,
	firstUserSetup: false,
	allowRegistration: false,
	anonymousAccessEnabled: false
};

const { rpcClient } = await import('$lib/api/rpc-client');
const { authStore } = await import('$lib/stores/auth');
const authClient = rpcClient.auth as unknown as Record<AuthMethod, (...args: unknown[]) => unknown>;
const originalAuthMethods = {} as Record<AuthMethod, (...args: unknown[]) => unknown>;
for (const name of Object.keys(calls) as AuthMethod[]) {
	originalAuthMethods[name] = authClient[name];
}
Object.assign(authClient, {
	getAuthStatus: async () => {
		calls.getAuthStatus++;
		return authStatusResponse;
	},
	getCurrentUser: async () => {
		calls.getCurrentUser++;
		return { user: null, permissions: [], canLinkOidc: false };
	},
	login: async () => {
		calls.login++;
		throw new Error('the public demo must not call AuthService.login');
	},
	register: async () => {
		calls.register++;
		throw new Error('the public demo must not call AuthService.register');
	},
	validateInvite: async () => {
		calls.validateInvite++;
		throw new Error('the public demo must not call AuthService.validateInvite');
	},
	getOIDCLoginURL: async () => {
		calls.getOIDCLoginURL++;
		throw new Error('the public demo must not call AuthService.getOIDCLoginURL');
	},
	useRecoveryKey: async () => {
		calls.useRecoveryKey++;
		throw new Error('the public demo must not call AuthService.useRecoveryKey');
	},
	logout: async () => {
		calls.logout++;
		return {};
	}
});

const originalAuthState = get(authStore);
const { mount, unmount } = await import('svelte');
const { default: LoginPage } = await import('./+page.svelte');

let cleanup: (() => void) | null = null;

function mountLogin() {
	cleanup?.();
	document.body.innerHTML = '';
	const target = document.createElement('div');
	document.body.appendChild(target);
	const instance = mount(LoginPage as never, { target });
	cleanup = () => {
		unmount(instance as never);
		target.remove();
		cleanup = null;
	};
	return target;
}

function resetCalls() {
	for (const name of Object.keys(calls) as AuthMethod[]) calls[name] = 0;
	gotoPaths.length = 0;
}

function buttonByText(text: string): HTMLButtonElement | undefined {
	return [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
		(button.textContent ?? '').replace(/\s+/g, ' ').trim().includes(text)
	);
}

afterEach(() => {
	cleanup?.();
	document.body.innerHTML = '';
	authStore.restoreState(cleanAuthState);
	resetCalls();
});

after(() => {
	Object.assign(authClient, originalAuthMethods);
	authStore.restoreState(originalAuthState);
	demoMode = false;
});

test('the login route reads public-demo mode from the build session seam', () => {
	const source = readFileSync(new URL('./+page.svelte', import.meta.url), 'utf8');
	assert.match(source, /import \{ isPublicDemoSession \} from '\$lib\/api\/panel-session';/);
	assert.match(source, /const publicDemo = isPublicDemoSession\(\);/);
});

test('a public-demo session renders an honest notice, no credential inputs and no auth RPCs', async () => {
	resetCalls();
	// An already-established synthetic session is exactly the direct-visit case:
	// it must stay on the shell route instead of bouncing to the root guard.
	authStore.restoreState({
		...cleanAuthState,
		token: 'demo-placeholder',
		isAuthenticated: true,
		isLoading: true
	});

	demoMode = true;
	const target = mountLogin();
	await flush(80);

	const notice = target.querySelector('[data-testid="public-demo-login-notice"]');
	assert.ok(notice, 'the public-demo notice is rendered');
	assert.match(notice.textContent ?? '', /isolated synthetic public demo/i);
	assert.match(notice.textContent ?? '', /sign-in is disabled/i);
	assert.match(notice.textContent ?? '', /Demo/i, 'the demo badge stays visible');

	assert.equal(
		target.querySelectorAll('input').length,
		0,
		'the demo must not expose any credential input'
	);
	assert.equal(target.querySelector('form'), null, 'the demo must not render an auth form');
	assert.doesNotMatch(target.textContent ?? '', /Create account/i);
	assert.equal(gotoPaths.length, 0, 'an established demo session must not redirect away');

	for (const name of Object.keys(calls) as AuthMethod[]) {
		assert.equal(calls[name], 0, `the demo must not call AuthService.${name}`);
	}

	const action = buttonByText('Return to the demo servers');
	assert.ok(action, 'the notice offers a primary demo action');
	action?.click();
	await flush(10);
	assert.deepEqual(gotoPaths, ['/servers']);
});

test('the production kind keeps the existing credential form path', async () => {
	resetCalls();
	authStore.restoreState(cleanAuthState);

	demoMode = false;
	const target = mountLogin();
	await waitFor(
		() => target.querySelector('[data-testid="auth-login-username"]') !== null,
		'the production login form renders'
	);

	assert.equal(target.querySelector('[data-testid="public-demo-login-notice"]'), null);
	assert.ok(target.querySelector('[data-testid="auth-login-username"]'), 'username field present');
	assert.ok(target.querySelector('[data-testid="auth-login-password"]'), 'password field present');
	assert.ok(target.querySelector('form'), 'the ordinary form path is preserved');
	assert.equal(calls.getAuthStatus, 1, 'production still checks auth status');
	assert.equal(calls.login, 0, 'rendering the form must not sign in by itself');
	assert.equal(calls.register, 0);
	assert.equal(calls.validateInvite, 0);
	assert.equal(calls.getOIDCLoginURL, 0);
});
