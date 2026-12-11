// SPDX-License-Identifier: MPL-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateEligibility, formatEligibility } from './eligibility.mjs';
import { readMatrix } from './inventory.mjs';

const DIGEST = 'a'.repeat(64);
const COMMIT = 'b'.repeat(40);
const manifest = {
  sourceCommit: COMMIT,
  buildProfile: 'public-demo',
  assetDigest: DIGEST,
};
const matrix = {
  methods: [
    { key: 'ServerService.ListServers', status: 'modeled' },
    { key: 'NodeService.ListNodes', status: 'unavailable' },
  ],
};
const baseline = [{ id: 'baseline.one', stage: 'baseline', status: 'passed' }];
const artifactChecks = [
  { id: 'artifact.one', stage: 'artifact', status: 'passed', artifactDigest: DIGEST },
];
const publicChecks = [
  { id: 'public.one', stage: 'public', status: 'passed', artifactDigest: DIGEST },
];

test('baseline is eligible only when every baseline check passed', () => {
  assert.equal(evaluateEligibility({ target: 'baseline', checks: baseline }).eligible, true);
  const failed = [{ id: 'baseline.one', stage: 'baseline', status: 'failed', detail: 'boom' }];
  const result = evaluateEligibility({ target: 'baseline', checks: failed });
  assert.equal(result.eligible, false);
  assert.match(result.blockers.join(' '), /baseline\.one is failed: boom/);
  assert.equal(evaluateEligibility({ target: 'baseline', checks: [] }).eligible, false);
});

test('artifact eligibility needs a manifest, matching digest and artifact checks', () => {
  const result = evaluateEligibility({
    target: 'artifact',
    checks: [...baseline, ...artifactChecks],
    artifact: { digest: DIGEST, manifest, buildProfiles: ['public-demo'] },
  });
  assert.equal(result.eligible, true, result.blockers.join('; '));

  const noArtifact = evaluateEligibility({ target: 'artifact', checks: [...baseline, ...artifactChecks] });
  assert.equal(noArtifact.eligible, false);
  assert.match(noArtifact.blockers.join(' '), /no artifact digest/);

  const mismatched = evaluateEligibility({
    target: 'artifact',
    checks: [...baseline, { ...artifactChecks[0], artifactDigest: 'c'.repeat(64) }],
    artifact: { digest: DIGEST, manifest, buildProfiles: ['public-demo'] },
  });
  assert.equal(mismatched.eligible, false);
  assert.match(mismatched.blockers.join(' '), /different artifact digest/);

  const wrongAsset = evaluateEligibility({
    target: 'artifact',
    checks: [...baseline, ...artifactChecks],
    artifact: { digest: DIGEST, manifest: { ...manifest, assetDigest: 'c'.repeat(64) }, buildProfiles: ['public-demo'] },
  });
  assert.equal(wrongAsset.eligible, false);
  assert.match(wrongAsset.blockers.join(' '), /does not match artifact/);
});

test('public eligibility additionally requires head identity and no pending methods', () => {
  const eligible = evaluateEligibility({
    target: 'public',
    checks: [...baseline, ...artifactChecks, ...publicChecks],
    artifact: { digest: DIGEST, manifest, buildProfiles: ['public-demo'] },
    head: COMMIT,
    matrix,
  });
  assert.equal(eligible.eligible, true, eligible.blockers.join('; '));

  const stale = evaluateEligibility({
    target: 'public',
    checks: [...baseline, ...artifactChecks, ...publicChecks],
    artifact: { digest: DIGEST, manifest, buildProfiles: ['public-demo'] },
    head: 'd'.repeat(40),
    matrix,
  });
  assert.equal(stale.eligible, false);
  assert.match(stale.blockers.join(' '), /does not match head/);

  const pending = evaluateEligibility({
    target: 'public',
    checks: [...baseline, ...artifactChecks, ...publicChecks],
    artifact: { digest: DIGEST, manifest, buildProfiles: ['public-demo'] },
    head: COMMIT,
    matrix: { methods: [{ key: 'FileService.ReadFile', status: 'pending' }] },
  });
  assert.equal(pending.eligible, false);
  assert.match(pending.blockers.join(' '), /pending disposition/);

  const noHead = evaluateEligibility({
    target: 'public',
    checks: [...baseline, ...artifactChecks, ...publicChecks],
    artifact: { digest: DIGEST, manifest, buildProfiles: ['public-demo'] },
    matrix,
  });
  assert.equal(noHead.eligible, false);
  assert.match(noHead.blockers.join(' '), /no head commit/);
});

test('the committed matrix does not block public eligibility on pending dispositions', () => {
  const result = evaluateEligibility({
    target: 'public',
    checks: [...baseline, ...artifactChecks, ...publicChecks],
    artifact: { digest: DIGEST, manifest, buildProfiles: ['public-demo'] },
    head: COMMIT,
    matrix: readMatrix(),
  });
  assert.equal(result.eligible, true, result.blockers.join('; '));
  assert.ok(!result.blockers.some((blocker) => /pending disposition/.test(blocker)));
});

test('counts only include checks considered by the target stage', () => {
  const checks = [
    { id: 'baseline.one', stage: 'baseline', status: 'passed' },
    { id: 'artifact.one', stage: 'artifact', status: 'failed', artifactDigest: DIGEST },
    { id: 'artifact.two', stage: 'artifact', status: 'skipped' },
    { id: 'public.one', stage: 'public', status: 'failed' },
  ];

  const baselineResult = evaluateEligibility({ target: 'baseline', checks });
  assert.equal(baselineResult.eligible, true, baselineResult.blockers.join('; '));
  assert.deepEqual(baselineResult.counts, { passed: 1, failed: 0, skipped: 0 });
  assert.ok(formatEligibility(baselineResult).includes('Checks: 1 passed, 0 failed, 0 skipped'));

  const blockedBaseline = evaluateEligibility({
    target: 'baseline',
    checks: [checks[0], { id: 'baseline.two', stage: 'baseline', status: 'failed' }, checks[1]],
  });
  assert.equal(blockedBaseline.eligible, false);
  assert.deepEqual(blockedBaseline.counts, { passed: 1, failed: 1, skipped: 0 });

  const artifactResult = evaluateEligibility({ target: 'artifact', checks });
  assert.equal(artifactResult.eligible, false);
  assert.deepEqual(artifactResult.counts, { passed: 1, failed: 1, skipped: 1 });

  const publicResult = evaluateEligibility({ target: 'public', checks });
  assert.deepEqual(publicResult.counts, { passed: 1, failed: 2, skipped: 1 });
});

test('artifact and public targets consider 61 and 63 checks across a full run', () => {
  const checks = [
    { id: 'baseline.one', stage: 'baseline', status: 'passed' },
    ...Array.from({ length: 60 }, (_, index) => ({
      id: `artifact.${index}`,
      stage: 'artifact',
      status: 'passed',
      artifactDigest: DIGEST,
    })),
    { id: 'public.manifest-head', stage: 'public', status: 'failed' },
    { id: 'public.method-declarations', stage: 'public', status: 'passed' },
  ];
  const artifactResult = evaluateEligibility({
    target: 'artifact',
    checks,
    artifact: { digest: DIGEST, manifest, buildProfiles: ['public-demo'] },
  });
  assert.equal(artifactResult.eligible, true, artifactResult.blockers.join('; '));
  assert.deepEqual(artifactResult.counts, { passed: 61, failed: 0, skipped: 0 });

  const publicResult = evaluateEligibility({
    target: 'public',
    checks,
    artifact: { digest: DIGEST, manifest, buildProfiles: ['public-demo'] },
    head: COMMIT,
    matrix,
  });
  assert.equal(publicResult.eligible, false);
  assert.deepEqual(publicResult.counts, { passed: 62, failed: 1, skipped: 0 });
  assert.match(publicResult.blockers.join(' '), /public\.manifest-head is failed/);
});

test('a skipped or missing required stage blocks the whole target', () => {
  const skipped = evaluateEligibility({
    target: 'artifact',
    checks: [...baseline, { ...artifactChecks[0], status: 'skipped' }],
    artifact: { digest: DIGEST, manifest, buildProfiles: ['public-demo'] },
  });
  assert.equal(skipped.eligible, false);
  assert.match(skipped.blockers.join(' '), /is skipped/);

  const missing = evaluateEligibility({
    target: 'artifact',
    checks: baseline,
    artifact: { digest: DIGEST, manifest, buildProfiles: ['public-demo'] },
  });
  assert.equal(missing.eligible, false);
  assert.match(missing.blockers.join(' '), /no artifact checks/);
});

test('unknown targets are rejected instead of silently passing', () => {
  assert.equal(evaluateEligibility({ target: 'nightly', checks: baseline }).eligible, false);
});

test('a check with an unknown stage blocks the gate and is not counted', () => {
  const result = evaluateEligibility({
    target: 'artifact',
    checks: [
      ...baseline,
      ...artifactChecks,
      { id: 'artifact.typo', stage: 'artifactt', status: 'failed' },
    ],
    artifact: { digest: DIGEST, manifest, buildProfiles: ['public-demo'] },
  });
  assert.equal(result.eligible, false);
  assert.ok(
    result.blockers.includes('artifact.typo: unknown stage artifactt'),
    result.blockers.join('; '),
  );
  assert.deepEqual(result.counts, { passed: 2, failed: 0, skipped: 0 });
  assert.match(formatEligibility(result), /^INELIGIBLE for stage artifact$/m);

  const unnamed = evaluateEligibility({
    target: 'baseline',
    checks: [{ stage: 'artifactt', status: 'passed' }],
  });
  assert.equal(unnamed.eligible, false);
  assert.ok(
    unnamed.blockers.includes('(unnamed check): unknown stage artifactt'),
    unnamed.blockers.join('; '),
  );
});

test('two checks with the same id block the gate', () => {
  const result = evaluateEligibility({
    target: 'baseline',
    checks: [
      { id: 'baseline.one', stage: 'baseline', status: 'passed' },
      { id: 'baseline.one', stage: 'baseline', status: 'passed' },
    ],
  });
  assert.equal(result.eligible, false);
  assert.ok(
    result.blockers.includes('check id baseline.one was recorded more than once'),
    result.blockers.join('; '),
  );
  assert.match(formatEligibility(result), /^INELIGIBLE for stage baseline$/m);
});

test('a valid all-stage manifest stays eligible with the same counts', () => {
  const checks = [...baseline, ...artifactChecks, ...publicChecks];
  const result = evaluateEligibility({
    target: 'public',
    checks,
    artifact: { digest: DIGEST, manifest, buildProfiles: ['public-demo'] },
    head: COMMIT,
    matrix,
  });
  assert.equal(result.eligible, true, result.blockers.join('; '));
  assert.deepEqual(result.counts, { passed: 3, failed: 0, skipped: 0 });
  assert.match(formatEligibility(result), /^ELIGIBLE for stage public$/m);
  assert.ok(!result.blockers.some((blocker) => /unknown stage|recorded more than once/.test(blocker)));
});

function baselineCheck(id, status) {
  return { id, stage: 'baseline', status, detail: `${status} detail` };
}

test('formatted summary labels all-pass, skip, fail and skip+fail distinctly', () => {
  const cases = [
    {
      name: 'all-pass',
      checks: [baselineCheck('baseline.one', 'passed'), baselineCheck('baseline.two', 'passed')],
      eligible: true,
      counts: '2 passed, 0 failed, 0 skipped',
    },
    {
      name: 'one-skip',
      checks: [baselineCheck('baseline.one', 'passed'), baselineCheck('baseline.two', 'skipped')],
      eligible: false,
      counts: '1 passed, 0 failed, 1 skipped',
    },
    {
      name: 'one-fail',
      checks: [baselineCheck('baseline.one', 'passed'), baselineCheck('baseline.two', 'failed')],
      eligible: false,
      counts: '1 passed, 1 failed, 0 skipped',
    },
    {
      name: 'skip+fail',
      checks: [
        baselineCheck('baseline.one', 'passed'),
        baselineCheck('baseline.two', 'skipped'),
        baselineCheck('baseline.three', 'failed'),
      ],
      eligible: false,
      counts: '1 passed, 1 failed, 1 skipped',
    },
  ];

  for (const item of cases) {
    const result = evaluateEligibility({ target: 'baseline', checks: item.checks });
    assert.equal(result.eligible, item.eligible, item.name);
    assert.deepEqual(result.counts, {
      passed: item.checks.filter((check) => check.status === 'passed').length,
      failed: item.checks.filter((check) => check.status === 'failed').length,
      skipped: item.checks.filter((check) => check.status === 'skipped').length,
    });
    const output = formatEligibility(result);
    assert.match(output, new RegExp(`^${item.eligible ? 'ELIGIBLE' : 'INELIGIBLE'} for stage baseline$`, 'm'));
    assert.ok(output.includes(`Checks: ${item.counts}`), `${item.name}: ${output}`);
    for (const check of item.checks) {
      if (check.status === 'passed') continue;
      const label = check.status === 'skipped' ? 'is skipped' : 'is failed';
      assert.ok(output.includes(`${check.id} ${label}`), `${item.name}: ${output}`);
      if (check.status === 'skipped') {
        assert.ok(!output.includes(`${check.id} is failed`), `${item.name}: skipped must not print as failed`);
      }
    }
  }
});

