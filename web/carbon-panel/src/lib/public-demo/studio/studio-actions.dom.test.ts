// SPDX-License-Identifier: MPL-2.0
// Real-DOM behaviour for Studio action refusals in the public demo: the upload
// pre-step, deploy and export dialogs, mod actions and the synthetic indexer
// label. These mount the real components against the local demo runtime; no
// network, provider or real upload is used.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import '../../../../test/dom-setup.mjs';
// @ts-expect-error -- Bun supplies this test-only module; the app tsconfig omits Bun types.
import { mock } from 'bun:test';

const pageState = {
	url: new URL('http://localhost/modpacks/studio/sample'),
	params: { id: 'sample' } as Record<string, string>,
	data: {}
};

mock.module('$app/navigation', () => ({
	goto: async () => {},
	beforeNavigate: () => {},
	afterNavigate: () => {},
	invalidateAll: async () => {},
	onNavigate: () => {},
	pushState: () => {},
	replaceState: () => {},
	preloadData: async () => {}
}));
mock.module('$app/paths', () => ({
	resolve: (path: string, params?: Record<string, string>) =>
		path.replace(/\[(\w+)\]/g, (_, key: string) => params?.[key] ?? `:${key}`),
	asset: (path: string) => path
}));
mock.module('$app/env', () => ({ browser: true }));
mock.module('$app/state', () => ({ page: pageState }));

const errorToasts: string[] = [];
const successToasts: string[] = [];
mock.module('svelte-sonner', () => ({
	toast: {
		error: (message: unknown) => errorToasts.push(String(message)),
		success: (message: unknown) => successToasts.push(String(message)),
		warning: (message: unknown) => successToasts.push(String(message)),
		info: () => {}
	}
}));

const flush = async (ms = 40) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check: () => boolean, message: string, timeoutMs = 10_000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (check()) return;
		await flush(25);
	}
	throw new Error(message);
}

function textOf(element: Element | null): string {
	return (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

function buttonByText(text: string, root: ParentNode = document): HTMLButtonElement | undefined {
	return [...root.querySelectorAll<HTMLButtonElement>('button')].find((button) =>
		textOf(button).includes(text)
	);
}

function requireButton(text: string, root: ParentNode = document): HTMLButtonElement {
	const button = buttonByText(text, root);
	assert.ok(button, `button "${text}" renders`);
	return button;
}

function selectFiles(files: File[]): void {
	const input = document.querySelector<HTMLInputElement>('input[type="file"]');
	assert.ok(input, 'the upload control renders a file input');
	const liveFiles = {
		...files,
		get length() {
			return files.length;
		},
		item: (index: number) => files[index] ?? null
	};
	Object.defineProperty(input, 'files', {
		configurable: true,
		get: () => liveFiles as unknown as FileList
	});
	Object.defineProperty(input, 'value', {
		configurable: true,
		get: () => `C:\\fakepath\\${files[0]?.name ?? ''}`,
		set: () => {}
	});
	input.dispatchEvent(new Event('change', { bubbles: true }));
}

const { createClient, createRouterTransport } = await import('@connectrpc/connect');
const { getPublicDemoRuntime } = await import('../runtime');
await import('../boot');
const { registerPublicDemoFleet } = await import('../fleet/register');
const { registerPublicDemoStudio } = await import('./register');
const { installPublicDemoNetworkGuard } = await import('../guard');
const { UploadService } = await import('$lib/proto/carbonpanel/v1/upload_pb');
const { ServerService } = await import('$lib/proto/carbonpanel/v1/server_pb');
const { ModpackService } = await import('$lib/proto/carbonpanel/v1/modpack_pb');
const { MinecraftService } = await import('$lib/proto/carbonpanel/v1/minecraft_pb');

const runtime = getPublicDemoRuntime();
registerPublicDemoFleet(runtime);
registerPublicDemoStudio(runtime);

const transport = createRouterTransport((router) => {
	for (const registration of runtime.getServiceRegistrations()) {
		router.service(
			registration.service,
			registration.implementation as Parameters<typeof router.service>[1]
		);
	}
});

const { rpcClient } = await import('$lib/api/rpc-client');
const services = {
	upload: UploadService,
	server: ServerService,
	modpack: ModpackService,
	minecraft: MinecraftService
};
const originals: Record<string, unknown> = {};
for (const [key, service] of Object.entries(services)) {
	originals[key] = (rpcClient as unknown as Record<string, unknown>)[key];
	(rpcClient as unknown as Record<string, unknown>)[key] = createClient(
		service as never,
		transport
	);
}

const { mount, unmount } = await import('svelte');
let cleanup: (() => void) | null = null;

before(() => {
	delete (window as Window & { __carbonPublicDemoGuard?: boolean }).__carbonPublicDemoGuard;
	assert.equal(installPublicDemoNetworkGuard(runtime), true);
});

after(() => {
	cleanup?.();
	for (const [key, original] of Object.entries(originals)) {
		(rpcClient as unknown as Record<string, unknown>)[key] = original;
	}
	delete (window as Window & { __carbonPublicDemoGuard?: boolean }).__carbonPublicDemoGuard;
	document.body.innerHTML = '';
});

async function mountComponent(component: unknown, props: Record<string, unknown> = {}) {
	cleanup?.();
	document.body.innerHTML = '';
	runtime.reset();
	errorToasts.length = 0;
	successToasts.length = 0;
	const target = document.createElement('div');
	document.body.appendChild(target);
	const instance = mount(component as never, { target, props });
	cleanup = () => {
		(unmount as (instance: unknown) => void)(instance);
		target.remove();
		cleanup = null;
	};
	await flush(120);
	return target;
}

test(
	'pack content upload shows the demo sentence, not a raw Connect error',
	{ timeout: 20_000 },
	async () => {
		const { default: PackContentPanel } = await import('$lib/components/pack-content-panel.svelte');
		const target = await mountComponent(PackContentPanel, {
			packId: 'sample',
			kind: 'datapack',
			items: [],
			mcVersion: '1.21.1',
			datapackFolder: 'world/datapacks',
			onchanged: async () => {}
		});
		await waitFor(() => buttonByText('Add Datapacks', target) !== undefined, 'add control renders');
		requireButton('Add Datapacks', target).click();
		await waitFor(() => buttonByText('Upload archive') !== undefined, 'upload tab renders');
		requireButton('Upload archive').click();
		await waitFor(
			() => document.querySelector('input[type="file"]') !== null,
			'the upload input renders'
		);
		selectFiles([new File(['zip'], 'demo-datapack.zip', { type: 'application/zip' })]);
		await waitFor(() => buttonByText('Upload datapack') !== undefined, 'upload button renders');
		requireButton('Upload datapack').click();

		await waitFor(() => errorToasts.length > 0, 'the refusal toast renders');
		assert.equal(errorToasts.at(-1), 'Uploading archives is not available in the public demo.');
		assert.doesNotMatch(errorToasts.join(' '), /\[[a-z0-9_]+\]|unimplemented|HTTP\s*\d{3}/i);
	}
);

test(
	'the Studio Overrides tab upload uses the same demo refusal',
	{ timeout: 20_000 },
	async () => {
		const { default: StudioDetail } =
			await import('../../../routes/modpacks/studio/[id]/+page.svelte');
		const target = await mountComponent(StudioDetail);
		await waitFor(
			() => (target.textContent ?? '').includes('Studio Sample Pack'),
			'the sample pack renders'
		);
		requireButton('Overrides', target).click();
		await waitFor(
			() => buttonByText('Upload Datapack', target) !== undefined,
			'upload button renders'
		);
		await waitFor(
			() => document.querySelector('input[type="file"]') !== null,
			'the upload input renders'
		);
		selectFiles([new File(['zip'], 'demo-datapack.zip', { type: 'application/zip' })]);

		await waitFor(() => errorToasts.length > 0, 'the refusal toast renders');
		assert.equal(errorToasts.at(-1), 'Uploading archives is not available in the public demo.');
		assert.doesNotMatch(errorToasts.join(' '), /\[[a-z0-9_]+\]|unimplemented|HTTP\s*\d{3}/i);
	}
);

test(
	'the deploy dialog shows the demo refusal and no false success',
	{ timeout: 20_000 },
	async () => {
		const { default: DeployDialog } = await import('$lib/components/modpack-deploy-dialog.svelte');
		await mountComponent(DeployDialog, {
			open: true,
			packId: 'sample',
			packName: 'Studio Sample Pack',
			mcVersion: '1.21.1',
			modLoader: 'fabric'
		});
		await waitFor(() => {
			const deploy = buttonByText('Deploy to server');
			return deploy !== undefined && !deploy.disabled;
		}, 'deploy button becomes enabled');

		requireButton('Deploy to server').click();
		await waitFor(() => errorToasts.length > 0, 'the refusal toast renders');
		assert.equal(
			errorToasts.at(-1),
			'Deploying a modpack to a server is not available in the public demo.'
		);
		assert.ok(!successToasts.some((message) => message.includes('deployed')));
	}
);

test(
	'the export dialog shows the demo refusal and saves nothing',
	{ timeout: 20_000 },
	async () => {
		const { default: ExportDialog } =
			await import('../../../routes/modpacks/studio/export-dialog.svelte');
		await mountComponent(ExportDialog, {
			open: true,
			packId: 'sample',
			packName: 'Studio Sample Pack',
			mods: []
		});
		await waitFor(() => buttonByText('Export .mrpack') !== undefined, 'export button renders');
		requireButton('Export .mrpack').click();

		await waitFor(() => errorToasts.length > 0, 'the refusal toast renders');
		assert.equal(errorToasts.at(-1), 'Pack exports are not available in the public demo.');
		assert.ok(!successToasts.some((message) => message.includes('Exported')));
	}
);

test('mod side, pin and remove toasts keep the demo sentence', { timeout: 20_000 }, async () => {
	const { default: StudioDetail } =
		await import('../../../routes/modpacks/studio/[id]/+page.svelte');
	await mountComponent(StudioDetail);
	await waitFor(
		() => document.querySelector('[data-testid="showcase-mods-table"]') !== null,
		'the mod table renders'
	);

	const side = document.querySelector<HTMLButtonElement>(
		'button[aria-label^="Toggle side for Demo Terrain Tweaks"]'
	);
	assert.ok(side);
	side.click();
	await waitFor(() => errorToasts.length === 1, 'side refusal toast renders');
	assert.equal(
		errorToasts.at(-1),
		'Changing mods in a Studio pack is not available in the public demo.'
	);

	errorToasts.length = 0;
	const pin = document.querySelector<HTMLButtonElement>(
		'button[aria-label="Pin version for Demo HUD Notes"]'
	);
	assert.ok(pin);
	pin.click();
	await waitFor(() => errorToasts.length === 1, 'pin refusal toast renders');
	assert.equal(
		errorToasts.at(-1),
		'Changing mods in a Studio pack is not available in the public demo.'
	);

	errorToasts.length = 0;
	const remove = document.querySelector<HTMLButtonElement>(
		'button[aria-label="Remove Demo Terrain Tweaks"]'
	);
	assert.ok(remove);
	remove.click();
	await waitFor(() => errorToasts.length === 1, 'remove refusal toast renders');
	assert.equal(
		errorToasts.at(-1),
		'Changing mods in a Studio pack is not available in the public demo.'
	);
});

test(
	'the modpacks library shows no false provider badge for the demo preset',
	{ timeout: 20_000 },
	async () => {
		const { default: ModpacksList } = await import('../../../routes/modpacks/+page.svelte');
		await mountComponent(ModpacksList);
		await waitFor(
			() => (document.body.textContent ?? '').includes('Atlas Expedition'),
			'the demo modpack renders'
		);
		const row = [...document.querySelectorAll('tr')].find((candidate) =>
			(candidate.textContent ?? '').includes('Atlas Expedition')
		);
		assert.ok(row, 'the demo modpack row renders');
		assert.match(row.textContent ?? '', /Demo library/);
		assert.doesNotMatch(row.textContent ?? '', /Modrinth|CurseForge/i);
	}
);
