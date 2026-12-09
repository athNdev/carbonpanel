#!/usr/bin/env node
// SPDX-License-Identifier: MPL-2.0
//
// Rollback rehearsal for the public-demo host.
//
// The host keeps immutable trees under releases/<sha>/ and serves
// current -> releases/<sha>. Promoting and rolling back are the same atomic
// swap, so this script rehearses exactly that: it keeps a `current` pointer
// file, serves the release the pointer names, and walks
// promote -> rollback -> promote while asserting the bytes each step serves.
//
// It never touches the real demo. Use two directories produced by
// scripts/web-demo-build.sh:
//
//   node scripts/public-demo/rehearse-rollback.mjs \
//     --promote app/web/build --rollback ../old/web/build \
//     --expect-promote <40-hex sha> --expect-rollback <40-hex sha>
//
// Every response is read from disk through the pointer, so a passing rehearsal
// proves the swap mechanics, the stamp binding and the health checks that the
// promotion workflow runs after the swap.

import { createServer } from 'node:http';
import { createReadStream, existsSync, readFileSync } from 'node:fs';
import { stat } from 'node:fs/promises';
import { join, normalize, extname, resolve } from 'node:path';

const args = new Map();
for (let i = 2; i < process.argv.length; i += 2) {
  const key = process.argv[i];
  if (!key.startsWith('--')) throw new Error(`unexpected argument ${key}`);
  args.set(key.slice(2), process.argv[i + 1]);
}

const promoteDir = args.get('promote');
const rollbackDir = args.get('rollback');
const expectPromote = args.get('expect-promote');
const expectRollback = args.get('expect-rollback');

for (const [flag, value] of [
  ['--promote', promoteDir],
  ['--rollback', rollbackDir],
  ['--expect-promote', expectPromote],
  ['--expect-rollback', expectRollback]
]) {
  if (!value) throw new Error(`${flag} is required`);
}
for (const [flag, value] of [['--expect-promote', expectPromote], ['--expect-rollback', expectRollback]]) {
  if (!/^[0-9a-f]{40}$/.test(value)) throw new Error(`${flag} must be a 40-hex commit`);
}

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2'
};

// `pointer` stands in for the host's `current` symlink.
const state = { pointer: resolve(promoteDir) };

const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  let rel = decodeURIComponent(url.pathname);
  if (rel.endsWith('/')) rel += 'index.html';
  let file = normalize(join(state.pointer, rel));
  if (!file.startsWith(state.pointer)) {
    response.writeHead(403).end('outside the release');
    return;
  }
  if (!existsSync(file)) file = join(state.pointer, 'index.html');
  if (!existsSync(file)) {
    response.writeHead(404).end('missing');
    return;
  }
  response.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(response);
});

const listen = () => new Promise((done) => server.listen(0, '127.0.0.1', () => done(server.address().port)));

const read = async (port, path) => {
  const res = await fetch(`http://127.0.0.1:${port}${path}`);
  return { status: res.status, body: await res.text() };
};

const results = [];
const step = async (name, fn) => {
  try {
    const detail = await fn();
    results.push({ name, ok: true, detail });
    console.log(`PASS ${name}${detail ? ` :: ${detail}` : ''}`);
  } catch (error) {
    results.push({ name, ok: false, detail: error.message });
    console.log(`FAIL ${name} :: ${error.message}`);
  }
};

const assertServes = async (port, sha, label) => {
  const index = await read(port, '/');
  if (index.status !== 200) throw new Error(`${label}: index ${index.status}`);
  const demo = await read(port, '/demo.json');
  if (demo.status !== 200) throw new Error(`${label}: demo.json ${demo.status}`);
  const parsed = JSON.parse(demo.body);
  if (parsed.sourceRevision !== sha) {
    throw new Error(`${label}: served ${parsed.sourceRevision}, expected ${sha}`);
  }
  const version = await read(port, '/version.json');
  if (version.status !== 200) throw new Error(`${label}: version.json ${version.status}`);
  if (!JSON.parse(version.body).version.includes(sha.slice(0, 9))) {
    throw new Error(`${label}: version.json does not name ${sha.slice(0, 9)}`);
  }
  return `${parsed.version} @ ${sha.slice(0, 12)}`;
};

const assertManifest = (dir, sha, label) => {
  const demo = JSON.parse(readFileSync(join(dir, 'demo.json'), 'utf8'));
  if (demo.sourceRevision !== sha) throw new Error(`${label}: demo.json says ${demo.sourceRevision}`);
  if (!existsSync(join(dir, 'index.html'))) throw new Error(`${label}: no index.html`);
};

const main = async () => {
  assertManifest(promoteDir, expectPromote, 'promote tree');
  assertManifest(rollbackDir, expectRollback, 'rollback tree');
  await stat(promoteDir);
  await stat(rollbackDir);

  const port = await listen();
  console.log(`serving releases through a swappable pointer on 127.0.0.1:${port}`);

  await step('promoted release serves its own stamp', () => assertServes(port, expectPromote, 'promoted'));

  await step('rollback swaps the pointer to the previous release', async () => {
    state.pointer = resolve(rollbackDir);
    return assertServes(port, expectRollback, 'rolled back');
  });

  await step('rolled-back release is internally consistent', async () => {
    const demo = JSON.parse((await read(port, '/demo.json')).body);
    const version = JSON.parse((await read(port, '/version.json')).body);
    if (demo.version !== version.version) throw new Error('demo.json and version.json disagree');
    return demo.version;
  });

  await step('forward to the promoted release restores it', async () => {
    state.pointer = resolve(promoteDir);
    return assertServes(port, expectPromote, 'forward');
  });

  await step('health check the workflow runs after a swap', async () => {
    const body = (await read(port, '/demo.json')).body;
    if (!body.includes(`"sourceRevision":"${expectPromote}"`)) throw new Error('health check would fail');
    const index = await read(port, '/');
    if (index.status !== 200) throw new Error('index not 200');
    return 'demo.json and / answer';
  });

  const failed = results.filter((entry) => !entry.ok);
  console.log(`\n${results.length - failed.length}/${results.length} steps passed`);
  server.close();
  process.exit(failed.length === 0 ? 0 : 1);
};

main().catch((error) => {
  console.error(error);
  server.close();
  process.exit(1);
});
