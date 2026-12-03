// SPDX-License-Identifier: MPL-2.0
// Real-DOM coverage for the role settings form: the Carbon role fields keep
// their labels, ids and validation wiring, and create, permission updates and
// deletion keep their existing RPC behavior.

import test, { after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error -- Bun supplies this test-only module; the app tsconfig omits Bun types.
import { mock } from 'bun:test';
import '../../../test/dom-setup.mjs';

const errorToasts: string[] = [];
const successToasts: string[] = [];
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
	resolve: (path: string) => path,
	asset: (path: string) => path
}));
mock.module('$app/env', () => ({ browser: true }));
mock.module('$app/state', () => ({
	page: { url: new URL('http://localhost/'), params: {}, data: {}, state: {} }
}));
mock.module('svelte-sonner', () => ({
	toast: {
		error: (message: unknown) => errorToasts.push(String(message)),
		success: (message: unknown) => successToasts.push(String(message)),
		info: () => {}
	}
}));

const { create } = await import('@bufbuild/protobuf');
const { rpcClient } = await import('$lib/api/rpc-client');
const { PermissionSchema, RoleSchema } = await import('$lib/proto/carbonpanel/v1/common_pb');
const { authStore } = await import('$lib/stores/auth');

const customRole = create(RoleSchema, {
	id: 'role-mod',
	name: 'moderator',
	description: 'Community moderation',
	permissions: [create(PermissionSchema, { resource: 'servers', action: 'start', objectId: '*' })]
});
const systemRole = create(RoleSchema, {
	id: 'role-admin',
	name: 'admin',
	description: 'Full access',
	isSystem: true,
	isDefault: true,
	permissions: [create(PermissionSchema, { resource: '*', action: '*', objectId: '*' })]
});

const createRequests: Array<{
	name?: string;
	description?: string;
	isDefault?: boolean;
}> = [];
const updateRequests: Array<{
	roleName?: string;
	permissions?: Array<{ resource?: string; action?: string; objectId?: string }>;
}> = [];
const deleteRequests: Array<{ id?: string }> = [];

const roleClient = rpcClient.role as unknown as Record<string, unknown>;
const realRoleMethods = {
	listRoles: rpcClient.role.listRoles.bind(rpcClient.role),
	getPermissionMatrix: rpcClient.role.getPermissionMatrix.bind(rpcClient.role),
	createRole: rpcClient.role.createRole.bind(rpcClient.role),
	updatePermissions: rpcClient.role.updatePermissions.bind(rpcClient.role),
	deleteRole: rpcClient.role.deleteRole.bind(rpcClient.role)
};
Object.assign(roleClient, {
	listRoles: async () => ({ roles: [systemRole, customRole] }),
	getPermissionMatrix: async () => ({
		resourceActions: [{ resource: 'servers', actions: ['start', 'stop'] }],
		rolePermissions: {},
		availableObjects: []
	}),
	createRole: async (request: (typeof createRequests)[number]) => {
		createRequests.push(request);
		return {};
	},
	updatePermissions: async (request: (typeof updateRequests)[number]) => {
		updateRequests.push(request);
		return {};
	},
	deleteRole: async (request: (typeof deleteRequests)[number]) => {
		deleteRequests.push(request);
		return {};
	}
});

const authClient = rpcClient.auth as unknown as Record<string, unknown>;
const realAuthMethods = {
	getAuthStatus: rpcClient.auth.getAuthStatus.bind(rpcClient.auth),
	getCurrentUser: rpcClient.auth.getCurrentUser.bind(rpcClient.auth)
};
Object.assign(authClient, {
	getAuthStatus: async () => ({
		localAuthEnabled: false,
		oidcEnabled: false,
		firstUserSetup: false,
		allowRegistration: false,
		anonymousAccessEnabled: true
	}),
	getCurrentUser: async () => ({
		user: null,
		permissions: [
			{ resource: 'roles', action: 'read', objectId: '*' },
			{ resource: 'roles', action: 'create', objectId: '*' },
			{ resource: 'roles', action: 'update', objectId: '*' },
			{ resource: 'roles', action: 'delete', objectId: '*' }
		],
		canLinkOidc: false
	})
});
// Load the real auth store with the role permissions the UI gates on.
await authStore.checkAuthStatus();

afterEach(() => {
	errorToasts.length = 0;
	successToasts.length = 0;
	createRequests.length = 0;
	updateRequests.length = 0;
	deleteRequests.length = 0;
});

after(async () => {
	try {
		await authStore.logout();
	} finally {
		Object.assign(roleClient, realRoleMethods);
		Object.assign(authClient, realAuthMethods);
	}
});

const { mount, unmount } = await import('svelte');
const { default: RoleSettings } = await import('./role-settings.svelte');

const flush = async (ms = 100) => {
	await new Promise((resolve) => setTimeout(resolve, ms));
};

function mountUi() {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const instance = mount(RoleSettings as never, { target });
	return {
		target,
		destroy() {
			unmount(instance);
			target.remove();
		}
	};
}

function buttonByText(root: ParentNode, text: string): HTMLButtonElement {
	const button = Array.from(root.querySelectorAll('button')).find(
		(candidate) => candidate.textContent?.trim() === text
	);
	assert.ok(button, `expected a "${text}" button`);
	return button;
}

function rowByText(root: ParentNode, text: string): HTMLTableRowElement {
	const row = Array.from(root.querySelectorAll('tr')).find((candidate) =>
		candidate.textContent?.includes(text)
	);
	assert.ok(row, `expected a row containing "${text}"`);
	return row;
}

function dialogContent(): HTMLElement {
	const dialogs = document.querySelectorAll<HTMLElement>('[data-slot="dialog-content"]');
	const dialog = dialogs[dialogs.length - 1];
	assert.ok(dialog, 'expected an open dialog');
	return dialog;
}

function typeInto(input: HTMLInputElement, value: string) {
	input.value = value;
	input.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true }));
}

async function openCreateDialog(view: ReturnType<typeof mountUi>) {
	buttonByText(view.target, 'Create Role').click();
	await flush();
	return dialogContent();
}

test('the create dialog exposes labelled Carbon fields and reports an empty name on the field', async () => {
	const view = mountUi();
	try {
		await flush();
		const content = await openCreateDialog(view);
		const name = content.querySelector<HTMLInputElement>('#role-name');
		const description = content.querySelector<HTMLInputElement>('#role-desc');
		assert.ok(name, 'the role name field renders');
		assert.ok(description, 'the description field renders');
		assert.equal(content.querySelector('label[for="role-name"]')?.textContent?.trim(), 'Role Name');
		assert.equal(
			content.querySelector('label[for="role-desc"]')?.textContent?.trim(),
			'Description'
		);

		buttonByText(content, 'Create role').click();
		await flush();

		assert.equal(createRequests.length, 0, 'an empty name never reaches the RPC');
		assert.equal(name.getAttribute('aria-invalid'), 'true');
		const describedBy = name.getAttribute('aria-describedby');
		assert.equal(describedBy, 'role-name-desc', 'the error is associated with the field');
		const error = content.querySelector(`#${describedBy}`);
		assert.equal(error?.getAttribute('role'), 'alert');
		assert.equal(error?.textContent?.trim(), 'Role name is required');
		assert.deepEqual(errorToasts, ['Role name is required']);

		typeInto(name, 'moderator');
		await flush(10);
		assert.equal(name.getAttribute('aria-invalid'), null, 'typing clears the field error');
	} finally {
		view.destroy();
	}
});

test('creating a role sends the description and the default toggle', async () => {
	const view = mountUi();
	try {
		await flush();
		const content = await openCreateDialog(view);
		const name = content.querySelector<HTMLInputElement>('#role-name');
		const description = content.querySelector<HTMLInputElement>('#role-desc');
		const toggle = content.querySelector<HTMLButtonElement>('#role-default');
		assert.ok(name);
		assert.ok(description);
		assert.ok(toggle, 'the default-role switch renders');

		typeInto(name, 'moderator');
		typeInto(description, 'Community moderation');
		await flush(10);
		assert.equal(toggle.getAttribute('aria-checked'), 'false');
		toggle.click();
		await flush(10);
		assert.equal(toggle.getAttribute('aria-checked'), 'true');

		buttonByText(content, 'Create role').click();
		await flush();

		assert.equal(createRequests.length, 1);
		assert.equal(createRequests[0].name, 'moderator');
		assert.equal(createRequests[0].description, 'Community moderation');
		assert.equal(createRequests[0].isDefault, true);
		assert.deepEqual(successToasts, ['Role created']);
	} finally {
		view.destroy();
	}
});

test('the permission editor saves toggled actions for the edited role', async () => {
	const view = mountUi();
	try {
		await flush();
		const edit = buttonByText(rowByText(view.target, 'moderator'), 'Edit (1)');
		edit.click();
		await flush();
		const content = dialogContent();
		assert.match(content.textContent ?? '', /Global Permissions/);

		const servers = rowByText(content, 'servers');
		const selectAll = servers.querySelector<HTMLButtonElement>('[role="checkbox"]');
		assert.ok(selectAll, 'the resource row exposes its select-all checkbox');
		selectAll.click();
		await flush(10);

		buttonByText(content, 'Save permissions').click();
		await flush();

		assert.equal(updateRequests.length, 1);
		assert.equal(updateRequests[0].roleName, 'moderator');
		const permissions = (updateRequests[0].permissions ?? [])
			.map((permission) => `${permission.resource}:${permission.action}:${permission.objectId}`)
			.sort();
		assert.deepEqual(permissions, ['servers:start:*', 'servers:stop:*']);
		assert.deepEqual(successToasts, ['Permissions updated']);
	} finally {
		view.destroy();
	}
});

test('deleting a custom role waits for the Carbon confirm before the RPC', async () => {
	const view = mountUi();
	try {
		await flush();
		const row = rowByText(view.target, 'moderator');
		const deleteButton = row.querySelector<HTMLButtonElement>(
			'button[aria-label="Delete role moderator"]'
		);
		assert.ok(deleteButton, 'the custom role exposes its named delete action');
		deleteButton.click();
		await flush();

		assert.equal(deleteRequests.length, 0, 'opening the confirm sends no request');
		const confirm = document.querySelector<HTMLElement>('[role="dialog"]');
		assert.ok(confirm);
		assert.match(confirm.textContent ?? '', /Delete role\?/);

		buttonByText(confirm, 'Delete role').click();
		await flush();

		assert.equal(deleteRequests.length, 1);
		assert.equal(deleteRequests[0].id, 'role-mod');
		assert.deepEqual(successToasts, ['Role deleted']);
	} finally {
		view.destroy();
	}
});

test('cancelling the create dialog clears the draft before it is reopened', async () => {
	const view = mountUi();
	try {
		await flush();
		let content = await openCreateDialog(view);
		const name = content.querySelector<HTMLInputElement>('#role-name');
		const description = content.querySelector<HTMLInputElement>('#role-desc');
		const toggle = content.querySelector<HTMLButtonElement>('#role-default');
		assert.ok(name, 'the role name field renders');
		assert.ok(description, 'the description field renders');
		assert.ok(toggle, 'the default-role switch renders');

		typeInto(name, 'draft-cancel');
		typeInto(description, 'draft description');
		await flush(10);
		toggle.click();
		await flush(10);
		assert.equal(toggle.getAttribute('aria-checked'), 'true');

		// Leave the field error visible at cancel time so the reset covers it too.
		typeInto(name, '');
		await flush(10);
		buttonByText(content, 'Create role').click();
		await flush(10);
		assert.equal(name.getAttribute('aria-invalid'), 'true');
		assert.equal(createRequests.length, 0, 'the empty draft never reaches the RPC');

		buttonByText(content, 'Cancel').click();
		await flush();

		content = await openCreateDialog(view);
		const reopenedName = content.querySelector<HTMLInputElement>('#role-name');
		const reopenedDescription = content.querySelector<HTMLInputElement>('#role-desc');
		const reopenedToggle = content.querySelector<HTMLButtonElement>('#role-default');
		assert.ok(reopenedName && reopenedDescription && reopenedToggle);
		assert.equal(reopenedName.value, '', 'a cancelled name does not survive reopen');
		assert.equal(reopenedDescription.value, '', 'a cancelled description does not survive reopen');
		assert.equal(reopenedToggle.getAttribute('aria-checked'), 'false', 'the default toggle resets');
		assert.equal(reopenedName.getAttribute('aria-invalid'), null, 'the field error resets');
		assert.equal(
			content.querySelector('#role-name-desc'),
			null,
			'the cancelled error message is gone'
		);
		assert.equal(createRequests.length, 0);
	} finally {
		view.destroy();
	}
});

test('icon-only role actions expose stable accessible names', async () => {
	const view = mountUi();
	try {
		await flush();
		const row = rowByText(view.target, 'moderator');
		const deleteButton = row.querySelector<HTMLButtonElement>(
			'button[aria-label="Delete role moderator"]'
		);
		assert.ok(deleteButton, 'the delete action is named after the role it removes');
		assert.equal(deleteButton.getAttribute('title'), 'Delete role');
		assert.equal(deleteButton.textContent?.trim(), '', 'the delete action stays icon-only');

		buttonByText(row, 'Edit (1)').click();
		await flush();
		const content = dialogContent();
		const close = content.querySelector<HTMLButtonElement>(
			'button[aria-label="Close permissions editor"]'
		);
		assert.ok(close, 'the permissions editor close control is named');
		assert.equal(close.getAttribute('title'), 'Close');
		assert.equal(close.textContent?.trim(), '', 'the close control stays icon-only');
	} finally {
		view.destroy();
	}
});

test('the dialogs keep narrow-safe structure and short-height guards', async () => {
	const view = mountUi();
	try {
		await flush();
		const create = await openCreateDialog(view);
		assert.ok(
			(create.className ?? '').includes('overflow-y-auto'),
			'the create dialog scrolls instead of clipping'
		);
		assert.match(
			create.className ?? '',
			/max-h-\[/,
			'the create dialog is bounded by the viewport height'
		);
		const toggle = create.querySelector<HTMLButtonElement>('#role-default');
		assert.ok(toggle, 'the default-role switch renders');
		assert.ok(
			toggle.className.includes('focus-visible:outline-solid'),
			'the switch opts into a solid focus-visible outline'
		);
		assert.ok(
			toggle.className.includes('focus-visible:outline-2'),
			'the switch keeps its 2px focus-visible outline width'
		);

		buttonByText(create, 'Cancel').click();
		await flush();

		buttonByText(rowByText(view.target, 'moderator'), 'Edit (1)').click();
		await flush();
		const content = dialogContent();
		const body = content.firstElementChild as HTMLElement | null;
		assert.ok(body, 'the permissions editor has a layout body');
		assert.ok(
			body.className.includes('flex-col') && body.className.includes('md:flex-row'),
			'the permissions editor stacks below md and returns to a row from md up'
		);
		const main = body.lastElementChild as HTMLElement | null;
		assert.ok(main, 'the permissions editor has a main column');
		assert.ok(
			main.className.includes('min-w-0') && main.className.includes('flex-1'),
			'the main column can shrink instead of collapsing the row'
		);
		const scroller = main.querySelector<HTMLElement>('.overflow-y-auto');
		assert.ok(scroller, 'the permission matrix has its own scroll area');
		assert.ok(
			scroller.className.includes('min-h-0'),
			'the matrix scroll area can shrink inside the dialog'
		);
		const navLabels = Array.from(content.querySelectorAll('nav button > span')).filter((span) =>
			span.textContent?.includes('Permissions')
		);
		assert.equal(navLabels.length, 2, 'both permission sections expose a label');
		for (const label of navLabels) {
			assert.ok(
				label.className.includes('min-w-0') && label.className.includes('truncate'),
				'the nav label stays truncatable below md'
			);
			assert.ok(
				label.className.includes('md:flex-1'),
				'the nav label expands from md up so the count badge keeps the right edge'
			);
		}
	} finally {
		view.destroy();
	}
});
