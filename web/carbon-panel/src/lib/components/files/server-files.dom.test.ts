// SPDX-License-Identifier: MPL-2.0
// Real-DOM coverage for the Files tab's single-toast contract: a ListFiles
// failure the RPC interceptor already toasted must not add a second
// "Failed to load files" toast, while an unmarked failure still toasts once.
// Both paths terminate loading; a successful listing renders the tree.
import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
// @ts-expect-error -- Bun supplies this test-only module; the app tsconfig omits Bun types.
import { mock } from 'bun:test';
import '../../../../test/dom-setup.mjs';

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
	page: { url: new URL('http://localhost/servers/srv-1'), params: { id: 'srv-1' }, data: {} }
}));

const errorToasts: string[] = [];
mock.module('svelte-sonner', () => ({
	toast: {
		error: (message: unknown) => errorToasts.push(String(message)),
		success: () => {}
	}
}));

const { mount, unmount } = await import('svelte');
const { Code, ConnectError } = await import('@connectrpc/connect');
const { create } = await import('@bufbuild/protobuf');
const { rpcClient, authInterceptor } = await import('$lib/api/rpc-client');
const { FileInfoSchema } = await import('$lib/proto/carbonpanel/v1/file_pb');
const { ServerSchema, ServerStatus } = await import('$lib/proto/carbonpanel/v1/common_pb');
const { default: ServerFiles } = await import('./server-files.svelte');

type FileClient = {
	listFiles: (request: { serverId: string; path: string; tree: boolean }) => Promise<{
		files: unknown[];
	}>;
};
type FileResponse = Awaited<ReturnType<FileClient['listFiles']>>;

const originalFileClient = rpcClient.file;
afterEach(() => {
	errorToasts.length = 0;
	(rpcClient as unknown as { file: FileClient }).file = originalFileClient as unknown as FileClient;
});

function stubFileClient(listFiles: FileClient['listFiles']) {
	(rpcClient as unknown as { file: FileClient }).file = { listFiles };
}

// Build the failure through the real interceptor rather than hand-setting a
// private tag, so the test proves the production tag path the component reads.
type FakeRequest = {
	header: Headers;
	service: { typeName: string };
	method: { name: string };
};

async function interceptorFailure(message: string): Promise<Error> {
	const next = async (): Promise<never> => {
		throw new ConnectError(message, Code.FailedPrecondition);
	};
	const invokeInterceptor = authInterceptor(next as never) as (
		request: FakeRequest
	) => Promise<unknown>;
	try {
		await invokeInterceptor({
			header: new Headers(),
			service: { typeName: 'carbonpanel.v1.FileService' },
			method: { name: 'ListFiles' }
		});
	} catch (error) {
		assert.ok(error instanceof Error, 'the interceptor rejects with an error');
		return error;
	}
	assert.fail('the interceptor must reject a failing call');
}

const flush = async (ms = 80) => {
	await new Promise((resolve) => setTimeout(resolve, ms));
};

const server = create(ServerSchema, {
	id: 'srv-1',
	name: 'survival',
	containerId: 'container-1',
	status: ServerStatus.RUNNING
});

function file(name: string): unknown {
	return create(FileInfoSchema, {
		name,
		path: `/${name}`,
		isDir: false,
		size: 12n,
		modified: 0n,
		isEditable: true,
		children: []
	});
}

function listResponse(name: string): FileResponse {
	return { files: [file(name)] };
}

function mountUi() {
	const target = document.createElement('div');
	document.body.appendChild(target);
	const instance = mount(ServerFiles as never, { target, props: { server, active: true } });
	return {
		target,
		unmount() {
			unmount(instance);
			target.remove();
		}
	};
}

function rowPaths(target: HTMLElement): string[] {
	return Array.from(target.querySelectorAll('[role="treeitem"]')).map(
		(row) => row.getAttribute('data-path') ?? ''
	);
}

function spinnerCount(target: HTMLElement): number {
	return target.querySelectorAll('.animate-spin').length;
}

test('an interceptor-toasted listing failure adds no component toast but ends loading', async () => {
	const failure = await interceptorFailure('listing rejected by the server');
	assert.deepEqual(
		errorToasts,
		['listing rejected by the server'],
		'the real interceptor reports the failure once'
	);
	errorToasts.length = 0; // count only what the mounted tab adds

	stubFileClient(async () => {
		throw failure;
	});
	const ui = mountUi();
	try {
		await flush();
		assert.deepEqual(errorToasts, [], 'the tab must not repeat the interceptor toast');
		assert.equal(spinnerCount(ui.target), 0, 'loading still terminates');
	} finally {
		ui.unmount();
	}
});

test('an unmarked listing failure produces exactly one component toast and ends loading', async () => {
	stubFileClient(() => Promise.reject(new Error('plain failure')));
	const ui = mountUi();
	try {
		await flush();
		assert.deepEqual(errorToasts, ['Failed to load files']);
		assert.equal(spinnerCount(ui.target), 0, 'loading terminates on an unmarked failure');
	} finally {
		ui.unmount();
	}
});

test('a successful listing renders the tree', async () => {
	stubFileClient(async () => listResponse('server.properties'));
	const ui = mountUi();
	try {
		await flush();
		assert.deepEqual(rowPaths(ui.target), ['/server.properties']);
		assert.equal(spinnerCount(ui.target), 0, 'a successful listing ends loading');
		assert.deepEqual(errorToasts, []);
	} finally {
		ui.unmount();
	}
});
