// SPDX-License-Identifier: MPL-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  buildMatrix,
  MATRIX_DOC_PATH,
  MATRIX_PATH,
  METHOD_STATUSES,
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
  assert.ok(matrix.routes.some((route) => route.path === '/'));
  assert.ok(matrix.routes.some((route) => route.dynamic));
  assert.ok(matrix.methods.some((method) => method.key === 'ServerService.ListServers'));
  assert.ok(matrix.methods.every((method) => ['unary', 'server', 'client', 'bidi'].includes(method.stream)));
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
