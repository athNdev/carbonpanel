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
