// SPDX-License-Identifier: MPL-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import {
  assertManifestHead,
  assertNoErrorPage,
  assertTargetCompatible,
  demoJourneyName,
  parseArgs,
  renderReport,
} from './run.mjs';
import { evaluateEligibility } from './eligibility.mjs';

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

test('artifact runs target artifact and reject an explicit baseline or public target', () => {
  assert.equal(assertTargetCompatible({ artifactDir: 'tmp/demo-build' }), 'artifact');
  assert.equal(assertTargetCompatible({ target: 'artifact', artifactDir: 'tmp/demo-build' }), 'artifact');
  assert.equal(assertTargetCompatible({ target: 'baseline' }), 'baseline');
  assert.equal(assertTargetCompatible({ target: 'public' }), 'public');
  assert.equal(assertTargetCompatible(), 'baseline');
  const expected = (target) =>
    `--artifact is incompatible with --target ${target}; an artifact run always evaluates stage artifact`;
  assert.throws(
    () => assertTargetCompatible({ target: 'baseline', artifactDir: 'tmp/demo-build' }),
    { message: expected('baseline') },
  );
  assert.throws(
    () => assertTargetCompatible({ target: 'public', artifactDir: 'tmp/demo-build' }),
    { message: expected('public') },
  );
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

function syntheticCheck(id, status) {
  return { id, stage: 'baseline', status, detail: `${status} detail` };
}

function renderSynthetic(checks, outDir) {
  const result = {
    outDir,
    checks,
    artifacts: null,
    observations: [],
    shots: [join(outDir, 'first-visit.png')],
    limits: ['synthetic limit'],
    driver: null,
  };
  const eligibility = evaluateEligibility({ target: 'baseline', checks });
  const text = renderReport(result, { target: 'baseline', head: null, eligibility });
  return { text, eligibility };
}

test('report renders all-pass, skip, fail and skip+fail as distinct outcomes', () => {
  const outDir = resolve('tmp', 'demo-gate-output', 'synthetic-report');
  const cases = [
    {
      name: 'all-pass',
      checks: [syntheticCheck('baseline.one', 'passed'), syntheticCheck('baseline.two', 'passed')],
      eligible: true,
      counts: '2 passed, 0 failed, 0 skipped',
      labels: ['| pass |', '| pass |'],
    },
    {
      name: 'one-skip',
      checks: [syntheticCheck('baseline.one', 'passed'), syntheticCheck('baseline.two', 'skipped')],
      eligible: false,
      counts: '1 passed, 0 failed, 1 skipped',
      labels: ['| pass |', '| skipped |'],
    },
    {
      name: 'one-fail',
      checks: [syntheticCheck('baseline.one', 'passed'), syntheticCheck('baseline.two', 'failed')],
      eligible: false,
      counts: '1 passed, 1 failed, 0 skipped',
      labels: ['| pass |', '| fail |'],
    },
    {
      name: 'skip+fail',
      checks: [
        syntheticCheck('baseline.one', 'passed'),
        syntheticCheck('baseline.two', 'skipped'),
        syntheticCheck('baseline.three', 'failed'),
      ],
      eligible: false,
      counts: '1 passed, 1 failed, 1 skipped',
      labels: ['| pass |', '| skipped |', '| fail |'],
    },
  ];

  for (const item of cases) {
    const { text, eligibility } = renderSynthetic(item.checks, outDir);
    assert.equal(eligibility.eligible, item.eligible, item.name);
    assert.ok(text.includes(`**${item.eligible ? 'ELIGIBLE' : 'INELIGIBLE'} for stage baseline**`), item.name);
    assert.ok(text.includes(`Checks: ${item.counts}`), `${item.name}: ${text}`);
    for (const label of item.labels) assert.ok(text.includes(label), `${item.name}: missing ${label}\n${text}`);
    assert.equal((text.match(/\*\*INELIGIBLE for stage/g) ?? []).length, item.eligible ? 0 : 1, item.name);
    assert.ok(!text.includes('**skipped'), item.name);
    assert.ok(!text.includes('**fail**'), item.name);
  }
});

test('report shows evidence paths relative to the output directory, never absolute', () => {
  const outDir = resolve('tmp', 'demo-gate-output', 'synthetic-paths');
  const { text } = renderSynthetic([syntheticCheck('baseline.one', 'passed')], outDir);
  assert.ok(text.includes("- `first-visit.png`"), text);
  assert.ok(text.includes("All paths are relative to this report's output directory."), text);
  assert.ok(!text.includes(outDir), text);
  assert.doesNotMatch(text, /[A-Za-z]:[\\/]/);
});

