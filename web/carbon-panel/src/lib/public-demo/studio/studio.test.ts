// SPDX-License-Identifier: MPL-2.0
// Focused contract for the OSS-520 Studio REST adapter: deterministic seed,
// create/import read-back, honest deep-link refusal, reset isolation and the
// deterministic disabled indexer. No provider or external URL is contacted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Code, ConnectError } from '@connectrpc/connect';
import { PublicDemoRuntime } from '../runtime';
import { registerPublicDemoStudio } from './register';
import { fetchStudioPack } from '../../features/modpacks/studio/pack-metadata';
import { formatRpcError } from '../../api/rpc-error';

const SEED_IDS = ['sample', 'demo-studio-starter'];

function runtimeWithStudio(): PublicDemoRuntime {
	const runtime = new PublicDemoRuntime();
	registerPublicDemoStudio(runtime);
	return runtime;
}

async function call(
	runtime: PublicDemoRuntime,
	method: string,
	path: string,
	init?: RequestInit
): Promise<Response> {
	const url = new URL(path, 'http://demo.local');
	const request = new Request(url, { method, ...(init ?? {}) });
	const response = await runtime.dispatchRest(method, url.pathname, request);
	assert.ok(response, `${method} ${path} has a demo handler`);
	return response;
}

async function packIds(runtime: PublicDemoRuntime): Promise<string[]> {
	const response = await call(runtime, 'GET', '/api/v1/packwiz/packs');
	assert.equal(response.status, 200);
	const body = (await response.json()) as { packs: Array<{ id: string }> };
	return body.packs.map((pack) => pack.id);
}

function strings(value: unknown): string[] {
	if (typeof value === 'string') return [value];
	if (Array.isArray(value)) return value.flatMap(strings);
	if (value && typeof value === 'object') {
		return Object.values(value as Record<string, unknown>).flatMap(strings);
	}
	return [];
}

function assertNoTransportText(body: unknown): void {
	const joined = strings(body).join(' ');
	assert.doesNotMatch(joined, /HTTP\s*\d{3}|\[unimplemented\]|not implemented/i);
}

test('list serves the deterministic Studio seed including the sample deep link', async () => {
	const runtime = runtimeWithStudio();
	const response = await call(runtime, 'GET', '/api/v1/packwiz/packs');
	assert.equal(response.status, 200);
	const body = (await response.json()) as {
		packs: Array<{
			id: string;
			name: string;
			mc_version: string;
			mod_loader: string;
			mod_count: number;
		}>;
	};
	assert.deepEqual(
		body.packs.map((pack) => pack.id),
		SEED_IDS
	);
	const sample = body.packs.find((pack) => pack.id === 'sample');
	assert.equal(sample?.name, 'Studio Sample Pack');
	assert.equal(sample?.mc_version, '1.21.1');
	assert.equal(sample?.mod_loader, 'fabric');
	assert.equal(sample?.mod_count, 2);
	assertNoTransportText(body);
});

test('create is listed and read back exactly', async () => {
	const runtime = runtimeWithStudio();
	const created = await call(runtime, 'POST', '/api/v1/packwiz/packs', {
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			name: 'Demo Created Pack',
			author: 'Visitor',
			version: '2.0.0',
			mc_version: '1.21.4',
			mod_loader: 'neoforge',
			loader_version: '21.4.121'
		})
	});
	assert.equal(created.status, 201);
	const pack = (await created.json()) as { id: string; name: string };
	assert.equal(pack.id, 'demo-created-pack');
	assert.equal(pack.name, 'Demo Created Pack');

	const read = await call(runtime, 'GET', `/api/v1/packwiz/packs/${pack.id}`);
	assert.equal(read.status, 200);
	assert.deepEqual(await read.json(), pack);

	assert.deepEqual(await packIds(runtime), [...SEED_IDS, 'demo-created-pack']);

	const duplicate = await call(runtime, 'POST', '/api/v1/packwiz/packs', {
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ name: 'Demo Created Pack' })
	});
	assert.equal(((await duplicate.json()) as { id: string }).id, 'demo-created-pack-2');
});

test('the sample deep link loads while an unknown id renders a clear refusal', async () => {
	const runtime = runtimeWithStudio();
	const sample = await call(runtime, 'GET', '/api/v1/packwiz/packs/sample');
	assert.equal(sample.status, 200);
	assert.equal(((await sample.json()) as { id: string }).id, 'sample');

	const unknown = await call(runtime, 'GET', '/api/v1/packwiz/packs/not-in-demo');
	assert.equal(unknown.status, 404);
	const refusal = (await unknown.json()) as { error: { message: string } };
	assert.equal(refusal.error.message, 'This modpack is not available in the public demo.');
	assert.doesNotMatch(refusal.error.message, /HTTP\s*\d{3}|unimplemented|501/i);

	// The route surfaces the same sentence, not `HTTP 404`.
	const apiFetch = async (input: RequestInfo | URL, init?: RequestInit) => {
		const url = new URL(String(input), 'http://demo.local');
		return call(runtime, init?.method ?? 'GET', `${url.pathname}${url.search}`, init);
	};
	await assert.rejects(
		() => fetchStudioPack('not-in-demo', apiFetch),
		(error: Error) => {
			assert.equal(error.message, 'This modpack is not available in the public demo.');
			assert.doesNotMatch(error.message, /HTTP\s*\d{3}|unimplemented|501/i);
			return true;
		}
	);
});

test('import reads the uploaded file name back from the pack list', async () => {
	const runtime = runtimeWithStudio();
	const form = new FormData();
	form.append(
		'file',
		new File([new Uint8Array([1, 2, 3])], 'Imported Demo Pack.mrpack', {
			type: 'application/zip'
		})
	);
	form.append('name', 'Imported Demo Pack');
	const response = await call(runtime, 'POST', '/api/v1/packwiz/packs/import', {
		method: 'POST',
		body: form
	});
	assert.equal(response.status, 201);
	const imported = (await response.json()) as { id: string; name: string };
	assert.equal(imported.id, 'imported-demo-pack');
	assert.equal(imported.name, 'Imported Demo Pack');

	const read = await call(runtime, 'GET', `/api/v1/packwiz/packs/${imported.id}`);
	assert.equal(read.status, 200);
	assert.deepEqual(await read.json(), imported);
	assert.ok((await packIds(runtime)).includes('imported-demo-pack'));
});

test('a malformed import is an explicit refusal and creates nothing', async () => {
	const runtime = runtimeWithStudio();
	const before = await packIds(runtime);
	const response = await call(runtime, 'POST', '/api/v1/packwiz/packs/import', {
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ name: 'Not a multipart import' })
	});
	assert.equal(response.status, 400);
	const refusal = (await response.json()) as { error: { message: string } };
	assert.equal(refusal.error.message, 'Choose a modpack archive to import in the public demo.');
	assertNoTransportText(refusal);
	assert.deepEqual(await packIds(runtime), before);
});

test('a normal Studio detail load has no unregistered 501 seam', async () => {
	const runtime = runtimeWithStudio();
	for (const path of [
		'/api/v1/packwiz/packs/sample',
		'/api/v1/packwiz/packs/sample/files',
		'/api/v1/packwiz/packs/sample/updates',
		'/api/v1/packwiz/loaders/fabric/versions?game_version=1.21.1',
		'/api/v1/packwiz/sample/pack.toml'
	]) {
		const response = await call(runtime, 'GET', path);
		assert.equal(response.status, 200, path);
		const body = await response.text();
		assert.doesNotMatch(body, /HTTP\s*501|\[unimplemented\]|not implemented/i, path);
	}
});

test('seeded and imported packs contain no real provider URL', async () => {
	const runtime = runtimeWithStudio();
	const list = await call(runtime, 'GET', '/api/v1/packwiz/packs');
	for (const summary of ((await list.json()) as { packs: Array<{ id: string }> }).packs) {
		const read = await call(runtime, 'GET', `/api/v1/packwiz/packs/${summary.id}`);
		const body = (await read.json()) as unknown;
		const joined = strings(body).join(' ');
		assert.doesNotMatch(joined, /modrinth\.com|curseforge\.com|forgecdn|github\.com/i);
		for (const value of strings(body)) {
			if (/^https?:\/\//i.test(value)) assert.match(value, /^https?:\/\/[^/]*\.invalid\//i);
		}
	}
});

test('reset restores the seed and removes created packs', async () => {
	const runtime = runtimeWithStudio();
	await call(runtime, 'POST', '/api/v1/packwiz/packs', {
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ name: 'Created Before Reset' })
	});
	assert.ok((await packIds(runtime)).includes('created-before-reset'));

	runtime.reset();
	assert.deepEqual(await packIds(runtime), SEED_IDS);
	const removed = await call(runtime, 'GET', '/api/v1/packwiz/packs/created-before-reset');
	assert.equal(removed.status, 404);
});

test('two runtimes keep independent Studio state', async () => {
	const first = runtimeWithStudio();
	const second = runtimeWithStudio();
	await call(first, 'POST', '/api/v1/packwiz/packs', {
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ name: 'Visitor Only Pack' })
	});

	assert.ok((await packIds(first)).includes('visitor-only-pack'));
	assert.deepEqual(await packIds(second), SEED_IDS);
	const secondRead = await call(second, 'GET', '/api/v1/packwiz/packs/visitor-only-pack');
	assert.equal(secondRead.status, 404);
});

test('indexer status is deterministic and sync cannot claim success', async () => {
	const runtime = runtimeWithStudio();
	const registration = runtime
		.getServiceRegistrations()
		.find((entry) => entry.service.typeName === 'carbonpanel.v1.ModpackService');
	assert.ok(registration);
	const modpack = registration.implementation as Record<string, (...args: unknown[]) => unknown>;

	const status = (await modpack.getIndexerStatus({})) as {
		indexersAvailable: Record<string, boolean>;
		totalModpacks: number;
		modpacksByIndexer: Record<string, number>;
	};
	assert.deepEqual(status.indexersAvailable, { modrinth: false, fuego: false });
	assert.equal(status.totalModpacks, 1);
	assert.deepEqual(status.modpacksByIndexer, { modrinth: 1 });

	let refusal: unknown;
	try {
		await modpack.syncModpacks({});
	} catch (error) {
		refusal = error;
	}
	assert.ok(refusal instanceof ConnectError);
	assert.equal(refusal.code, Code.FailedPrecondition);
	const message = formatRpcError(refusal, 'Failed to sync modpacks');
	assert.equal(message, 'External catalog sync is disabled in the public demo.');
	assert.doesNotMatch(message, /\[[a-z0-9_]+\]|unimplemented|HTTP\s*\d{3}/i);
});
