// SPDX-License-Identifier: MPL-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildMatrix,
  declarationEvidencePath,
  MATRIX_DOC_PATH,
  MATRIX_PATH,
  METHOD_STATUSES,
  pendingMethods,
  readMatrix,
  renderMatrixMarkdown,
  scanProto,
  scanRoutes,
  validateMatrix,
} from './inventory.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));

test('the committed matrix is reproduced exactly from routes and protobuf contracts', () => {
  const committed = readMatrix();
  const built = buildMatrix({ root: ROOT, existing: committed });
  assert.equal(`${JSON.stringify(built, null, 2)}\n`, readFileSync(MATRIX_PATH, 'utf8'));
  assert.equal(renderMatrixMarkdown(built), readFileSync(MATRIX_DOC_PATH, 'utf8'));
  assert.deepEqual(validateMatrix(built), []);
});

test('every compiled route and generated method is represented once', () => {
  const matrix = readMatrix();
  const routes = scanRoutes(ROOT);
  const { methods } = scanProto(ROOT);
  assert.equal(matrix.routes.length, routes.length);
  assert.deepEqual(
    matrix.routes.map((route) => route.path),
    routes.map((route) => route.path),
  );
  assert.equal(new Set(matrix.routes.map((route) => route.path)).size, matrix.routes.length);
  assert.equal(matrix.methods.length, methods.length);
  assert.equal(new Set(matrix.methods.map((method) => method.key)).size, matrix.methods.length);
  // A new or renamed generated method changes this ordered key set; the matrix
  // cannot silently grow an unclassified method or keep a stale one.
  assert.deepEqual(
    matrix.methods.map((method) => method.key),
    methods.map((method) => method.key),
  );
  assert.ok(matrix.routes.some((route) => route.path === '/'));
  assert.ok(matrix.routes.some((route) => route.dynamic));
  assert.ok(matrix.methods.some((method) => method.key === 'ServerService.ListServers'));
  assert.ok(matrix.methods.every((method) => ['unary', 'server', 'client', 'bidi'].includes(method.stream)));
});

test('no generated method is left pending in the checked-in matrix', () => {
  const matrix = readMatrix();
  const pending = pendingMethods(matrix);
  assert.deepEqual(
    pending.map((method) => method.key),
    [],
    `pending dispositions: ${pending.map((method) => method.key).join(', ')}`,
  );
  assert.equal(matrix.declarations && Object.keys(matrix.declarations).length, matrix.methods.length);
});

test('every declaration has evidence that names an existing repository path', () => {
  const matrix = readMatrix();
  for (const [key, declaration] of Object.entries(matrix.declarations)) {
    assert.ok(['modeled', 'unavailable'].includes(declaration.status), `${key} status`);
    assert.equal(typeof declaration.evidence, 'string', `${key} evidence`);
    assert.ok(declaration.evidence.trim().length > 0, `${key} evidence is empty`);
    const path = declarationEvidencePath(declaration.evidence);
    assert.ok(path, `${key} evidence does not start with a repo path: ${declaration.evidence}`);
    assert.ok(existsSync(join(ROOT, path)), `${key} evidence path does not exist: ${path}`);
  }
  assert.deepEqual(validateMatrix(matrix, { root: ROOT }), []);
  assert.deepEqual(validateMatrix(matrix), []);
});

test('modeled evidence names a handler that still appears in the referenced file', () => {
  const matrix = readMatrix();
  for (const method of matrix.methods.filter((entry) => entry.status === 'modeled')) {
    const separator = method.evidence.indexOf('#');
    assert.ok(separator > 0, `${method.key} modeled evidence has no handler anchor`);
    const path = declarationEvidencePath(method.evidence);
    const anchor = method.evidence.slice(separator + 1).split(/[\s—(]/)[0];
    const identifier = anchor.split('.').at(-1);
    assert.ok(identifier, `${method.key} modeled evidence has no handler name`);
    const source = readFileSync(join(ROOT, path), 'utf8');
    assert.ok(source.includes(identifier), `${method.key} handler ${anchor} is missing from ${path}`);
  }
});

test('a non-pending evidence path that does not exist is rejected when a root is supplied', () => {
  const matrix = readMatrix();
  const copy = structuredClone(matrix);
  const key = copy.methods[0].key;
  copy.methods[0] = { ...copy.methods[0], status: 'unavailable', evidence: 'web/does/not/exist.ts — missing' };
  copy.declarations[key] = { status: 'unavailable', evidence: 'web/does/not/exist.ts — missing' };
  const issues = validateMatrix(copy, { root: ROOT });
  assert.ok(issues.some((issue) => issue.includes(key) && issue.includes('does not exist')));
});

test('dynamic routes expose a static link prefix, not a parameterised one', () => {
  for (const route of readMatrix().routes.filter((item) => item.dynamic)) {
    assert.match(route.linkPrefix, /^\/[\w\-/]*\/$/, route.path);
    assert.doesNotMatch(route.linkPrefix, /[:*]/, route.path);
  }
});

test('deep-link probes are stable selectors and cover the routes the shell used to hide', () => {
  const matrix = readMatrix();
  const probes = new Map(matrix.routes.map((route) => [route.path, route.probe]));
  for (const path of [
    '/players',
    '/modpacks/studio',
    '/worlds',
    '/worlds/:server/:world',
    '/settings',
    '/library',
    '/docs/api',
  ]) {
    assert.ok(probes.get(path), `${path} has no content probe`);
    assert.match(probes.get(path), /^\[data-/, `${path} probe must be a data hook`);
  }
  // Copy text such as "Server Overview" is not a route contract.
  for (const [path, probe] of probes) {
    if (!probe) continue;
    assert.doesNotMatch(probe, /[A-Z][a-z]+ [A-Z]/, `${path} probe looks like copy text`);
  }
});

test('static routes that used to have no probe now name a data hook', () => {
  const probes = new Map(readMatrix().routes.map((route) => [route.path, route.probe]));
  const expected = {
    '/changelog': '[data-testid="changelog-page"]',
    '/library/import': '[data-testid="library-import-page"]',
    '/library/new': '[data-testid="library-new-page"]',
    '/login': '[data-testid="login-page"]',
    '/servers/new': '[data-testid="server-new-page"]',
  };
  for (const [path, probe] of Object.entries(expected)) {
    assert.equal(probes.get(path), probe, `${path} probe`);
  }
});

test('every route must name a non-empty string probe', () => {
  const matrix = readMatrix();
  assert.deepEqual(
    matrix.routes
      .filter((route) => typeof route.probe !== 'string' || route.probe.trim() === '')
      .map((route) => route.path),
    [],
  );
  for (const probe of [null, undefined, '   ']) {
    const copy = structuredClone(matrix);
    const path = copy.routes[0].path;
    if (probe === undefined) delete copy.routes[0].probe;
    else copy.routes[0].probe = probe;
    const issues = validateMatrix(copy);
    assert.ok(
      issues.includes(`route ${path} has no probe`),
      `${String(probe)} probe should be rejected: ${issues.join('; ')}`,
    );
  }
});

test('dynamic deep-link samples point at real fixtures, including an opaque world key', () => {
  const samples = readMatrix().artifact.routeSamples;
  const world = samples['/worlds/:server/:world'];
  assert.ok(world, 'world sample is configured');
  const match = /^\/worlds\/([^/]+)\/w1\.([A-Za-z0-9_-]+)$/.exec(world);
  assert.ok(match, `world sample is an opaque w1 key: ${world}`);
  const packed = JSON.parse(Buffer.from(match[2], 'base64url').toString('utf8'));
  assert.deepEqual(packed.slice(0, 3), [2, match[1], 'world']);
  assert.equal(samples['/modpacks/studio/:id'], '/modpacks/studio/sample');
});

test('the Studio probe requires loaded pack content, not just the workspace shell', () => {
  const route = readMatrix().routes.find((item) => item.path === '/modpacks/studio/:id');
  assert.ok(route?.probe, 'Studio detail has a content probe');
  assert.match(route.probe, /\[data-testid="showcase-studio-workspace"\]/);
  assert.match(route.probe, /\bh1\b/, 'probe must wait for the seeded pack heading');
});

test('status vocabulary is enforced and non-pending entries need evidence', () => {
  const matrix = readMatrix();
  const method = matrix.methods[0];
  const copy = structuredClone(matrix);
  copy.methods[0] = { ...method, status: 'maybe' };
  assert.ok(validateMatrix(copy).some((issue) => issue.includes('unknown status')));
  const modeled = structuredClone(matrix);
  modeled.methods[0] = { ...method, status: 'modeled', evidence: '' };
  assert.ok(validateMatrix(modeled).some((issue) => issue.includes('without evidence')));
  assert.deepEqual(METHOD_STATUSES, ['pending', 'modeled', 'unavailable']);
});

test('a declaration that does not match a generated method is rejected', () => {
  const matrix = readMatrix();
  const copy = structuredClone(matrix);
  copy.declarations = { 'ServerService.MadeUpMethod': { status: 'unavailable', evidence: 'x' } };
  assert.ok(validateMatrix(copy).some((issue) => issue.includes('does not match a generated method')));
});
