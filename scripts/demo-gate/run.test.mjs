// SPDX-License-Identifier: MPL-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { assertManifestHead, assertNoErrorPage, demoJourneyName, parseArgs } from './run.mjs';

function fakePage({ headings = [], alerts = [] } = {}) {
  const groups = new Map([
    ['h1', headings],
    ['[role="alert"]', alerts],
  ]);
  return {
    locator(selector) {
      const values = groups.get(selector) ?? [];
      return {
        count: async () => values.length,
        first: () => ({
          count: async () => (values.length > 0 ? 1 : 0),
          innerText: async () => values[0] ?? '',
        }),
        nth: (index) => ({
          innerText: async () => values[index] ?? '',
        }),
      };
    },
  };
}

test('assertNoErrorPage accepts a loaded view with a benign alert', async () => {
  await assertNoErrorPage(
    fakePage({
      headings: ['Studio Sample Pack'],
      alerts: ['Scheduled changes are paused while the server restarts.'],
    }),
  );
});

test('assertNoErrorPage still rejects the SvelteKit error headings', async () => {
  await assert.rejects(
    assertNoErrorPage(fakePage({ headings: ['Page not found'] })),
    /route rendered the error page/,
  );
});

test('assertNoErrorPage rejects an app-level CarbonErrorState over a 200 shell', async () => {
  await assert.rejects(
    assertNoErrorPage(
      fakePage({
        headings: [],
        alerts: ['Failed to load modpack project\nThis modpack is not available in the public demo.'],
      }),
    ),
    /route rendered an app error state/,
  );
});

test('assertNoErrorPage rejects the Studio refusal message on its own', async () => {
  await assert.rejects(
    assertNoErrorPage(
      fakePage({ alerts: ['This modpack is not available in the public demo.'] }),
    ),
    /route rendered an app error state/,
  );
});

const HEAD = 'a'.repeat(40);

test('assertManifestHead binds the manifest source to the supplied head', () => {
  assert.equal(assertManifestHead({ sourceCommit: HEAD }, HEAD), `manifest names head ${HEAD}`);
});

test('assertManifestHead rejects a missing, malformed or mismatched head', () => {
  assert.throws(
    () => assertManifestHead({ sourceCommit: HEAD }, null),
    /artifact eligibility needs --head/,
  );
  assert.throws(
    () => assertManifestHead({ sourceCommit: HEAD }, 'not-a-sha'),
    /40-character lowercase commit SHA/,
  );
  assert.throws(
    () => assertManifestHead({ sourceCommit: HEAD }, 'b'.repeat(40)),
    /does not match head/,
  );
});

test('parseArgs rejects an unknown option instead of silently ignoring it', () => {
  assert.deepEqual(parseArgs(['--artifact', 'tmp/demo-build', '--head', HEAD]), {
    artifact: 'tmp/demo-build',
    head: HEAD,
  });
  assert.throws(() => parseArgs(['--headles', HEAD]), /unknown option --headles/);
});

test('demoJourneyName keeps a unique, inventory-safe suffix', () => {
  assert.equal(
    demoJourneyName('2026-12-08T20:00:00.000Z'),
    'Gate Created 2026-12-08T20-00-00.000Z',
  );
  assert.equal(demoJourneyName('run 42/alpha'), 'Gate Created run-42-alpha');
  assert.equal(demoJourneyName(''), 'Gate Created local');
  assert.equal(demoJourneyName(undefined), 'Gate Created local');
  const long = demoJourneyName(`prefix-${'x'.repeat(40)}`);
  assert.ok(long.startsWith('Gate Created '), long);
  assert.ok(long.length <= 'Gate Created '.length + 24, long);
  assert.match(long, /^Gate Created [a-zA-Z0-9._-]+$/);
});
