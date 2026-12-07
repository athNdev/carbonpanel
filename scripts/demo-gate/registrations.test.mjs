// SPDX-License-Identifier: MPL-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readMatrix } from './inventory.mjs';
import {
  declarationRegistrationIssues,
  resolveImplementation,
  scanRegistrations,
} from './registrations.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const DEMO = join(ROOT, 'web', 'carbon-panel', 'src', 'lib', 'public-demo');

function servicesFrom(matrix) {
  return scanRegistrations(ROOT, {
    knownServices: new Set(matrix.services.map((service) => service.name)),
  });
}

test('the public-demo registration adapters resolve without ambiguity', () => {
  const matrix = readMatrix();
  const registration = servicesFrom(matrix);
  assert.deepEqual(registration.issues, []);
  assert.ok(registration.services.size >= 15, `resolved ${registration.services.size} services`);
});

test('every modeled method is mounted and every unavailable method is unregistered', () => {
  const matrix = readMatrix();
  const { services } = servicesFrom(matrix);
  assert.deepEqual(declarationRegistrationIssues(matrix, services), []);
});

test('the scanner resolves object creators, member adapters and class instances', () => {
  const proxy = resolveImplementation(
    join(DEMO, 'proxy', 'register.ts'),
    'createDemoProxyService()',
  );
  assert.equal(proxy.resolved, true);
  assert.ok(proxy.keys.has('getProxyListeners'));

  const fleet = resolveImplementation(
    join(DEMO, 'fleet', 'register.ts'),
    'fleet.serverService',
  );
  assert.equal(fleet.resolved, true);
  assert.ok(fleet.keys.has('updateServer'), [...fleet.keys].join(', '));

  const files = resolveImplementation(
    join(DEMO, 'content', 'register.ts'),
    'serverContent.files',
  );
  assert.equal(files.resolved, true);
  assert.ok(files.keys.has('getFile'), [...files.keys].join(', '));

  const config = resolveImplementation(
    join(DEMO, 'settings', 'register.ts'),
    'session.config',
  );
  assert.equal(config.resolved, true);
  assert.ok(config.keys.has('updateServerConfig'), [...config.keys].join(', '));
});

test('a modeled declaration without a registration fails (PlayerService stale style)', () => {
  const matrix = readMatrix();
  const { services } = servicesFrom(matrix);
  services.delete('PlayerService');
  const issues = declarationRegistrationIssues(matrix, services);
  const player = issues.find((issue) => issue.includes('PlayerService.GetPlayer'));
  assert.ok(player, issues.join('\n'));
  assert.match(player, /modeled but PlayerService has no registered handler getPlayer/);
});

test('a modeled declaration missing from its registered subset fails (ProxyService/UpdateServer/FileService styles)', () => {
  const matrix = readMatrix();
  const cases = [
    ['ProxyService', 'getProxyListeners', 'ProxyService.GetProxyListeners'],
    ['ServerService', 'updateServer', 'ServerService.UpdateServer'],
    ['FileService', 'getFile', 'FileService.GetFile'],
  ];
  for (const [service, handler, methodKey] of cases) {
    const { services } = servicesFrom(matrix);
    const entry = services.get(service);
    assert.ok(entry, `${service} is registered`);
    entry.methods.delete(handler);
    const issues = declarationRegistrationIssues(matrix, services);
    assert.ok(
      issues.some((issue) => issue.includes(methodKey) && issue.includes(`handler ${handler}`)),
      `${methodKey}: ${issues.join('\n')}`,
    );
  }
});

test('an unavailable declaration that is actually registered fails', () => {
  const matrix = readMatrix();
  const method = matrix.methods.find(
    (entry) => entry.status === 'unavailable' && entry.service === 'FileService',
  );
  assert.ok(method, 'FileService has an unavailable method');
  const { services } = servicesFrom(matrix);
  services.get(method.service).methods.add(
    method.method[0].toLowerCase() + method.method.slice(1),
  );
  const issues = declarationRegistrationIssues(matrix, services);
  assert.ok(
    issues.some((issue) => issue.includes(method.key) && issue.includes('is unavailable but')),
    issues.join('\n'),
  );
});
