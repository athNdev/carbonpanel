// SPDX-License-Identifier: MPL-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateEligibility } from './eligibility.mjs';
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
