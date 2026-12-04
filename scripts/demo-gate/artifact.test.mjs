// SPDX-License-Identifier: MPL-2.0
// Regression for the artifact digest contract across a raw demo build and the
// packaged publication root. The packaged root adds public-demo-manifest.json
// beside the build-stamped demo-manifest.json; both are identity metadata, and
// the gate must still recompute the digest the build declared without ignoring
// any other file.

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ARTIFACT_METADATA_FILES,
  DEMO_MANIFEST_FILE,
  PUBLICATION_MANIFEST_FILE,
  hashArtifact,
  readArtifactManifest,
  validateManifest,
  validateManifestFiles,
} from './artifact.mjs';
import { defaultArtifactConfig, readMatrix } from './inventory.mjs';
import { runArtifactGate } from './run.mjs';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const COMMIT = 'a'.repeat(40);
const VERSION = 'public-demo-aaaaaaaaaaaa';
const PROFILE = 'public-demo';
const GATE_SCHEMA = 'carbon-panel-demo-gate/v1';

function pythonBinary() {
  for (const candidate of [process.env.PYTHON, 'python3', 'python']) {
    if (!candidate) continue;
    if (spawnSync(candidate, ['--version'], { stdio: 'ignore' }).status === 0) return candidate;
  }
  throw new Error('python3 or python is required to package the regression fixture');
}

function writeDemoBuild(root) {
  mkdirSync(join(root, '_app', 'immutable'), { recursive: true });
  writeFileSync(join(root, 'index.html'), '<!doctype html><html><body>demo</body></html>\n');
  writeFileSync(join(root, 'version.json'), `${JSON.stringify({ version: VERSION })}\n`);
  writeFileSync(
    join(root, 'demo.json'),
    `${JSON.stringify({
      profile: PROFILE,
      sourceRevision: COMMIT,
      version: VERSION,
      fixtureVersion: 1,
    })}\n`,
  );
  writeFileSync(join(root, '_app', 'immutable', 'app.js'), 'export const demo = true;\n');

  const assetDigest = hashArtifact(root);
  const gate = {
    schema: GATE_SCHEMA,
    sourceCommit: COMMIT,
    buildProfile: PROFILE,
    assetDigest,
  };
  writeFileSync(join(root, DEMO_MANIFEST_FILE), `${JSON.stringify(gate, null, 2)}\n`);
  return gate;
}

function writeNightlyReceipt(path) {
  writeFileSync(
    path,
    `${JSON.stringify({
      channels: {
        nightly: {
          commit: COMMIT,
          image: { digest: `sha256:${'1'.repeat(64)}`, revision: COMMIT },
          promotion: { state: 'final', promoted: true },
        },
      },
    })}\n`,
  );
}

function gateIdentity(root, config) {
  const digest = hashArtifact(root, {
    manifestFile: config.manifestFile,
    manifestFiles: config.manifestFiles,
  });
  const read = readArtifactManifest(root, { manifestFile: config.manifestFile });
  return {
    digest,
    manifest: read.manifest,
    issues: validateManifest({
      manifest: read.manifest,
      digest,
      buildProfiles: config.buildProfiles,
    }),
  };
}

test('metadata exclusions are explicit and include both identity manifests', () => {
  const config = defaultArtifactConfig();
  assert.equal(config.manifestFile, DEMO_MANIFEST_FILE);
  assert.deepEqual(config.manifestFiles, [DEMO_MANIFEST_FILE, PUBLICATION_MANIFEST_FILE]);
  assert.deepEqual(ARTIFACT_METADATA_FILES, [DEMO_MANIFEST_FILE, PUBLICATION_MANIFEST_FILE]);
  assert.deepEqual(readMatrix().artifact.manifestFiles, [...ARTIFACT_METADATA_FILES]);
  assert.deepEqual(validateManifestFiles([...ARTIFACT_METADATA_FILES]), []);
});

test('a matrix metadata list that differs from the contract fails closed', () => {
  const expected = JSON.stringify([DEMO_MANIFEST_FILE, PUBLICATION_MANIFEST_FILE]);
  const rejects = [
    undefined,
    [],
    [DEMO_MANIFEST_FILE],
    [PUBLICATION_MANIFEST_FILE],
    [DEMO_MANIFEST_FILE, PUBLICATION_MANIFEST_FILE, 'notes.json'],
    [PUBLICATION_MANIFEST_FILE, DEMO_MANIFEST_FILE],
    [DEMO_MANIFEST_FILE, DEMO_MANIFEST_FILE],
    [DEMO_MANIFEST_FILE, PUBLICATION_MANIFEST_FILE, PUBLICATION_MANIFEST_FILE],
  ];
  for (const value of rejects) {
    const issues = validateManifestFiles(value);
    assert.ok(issues.length > 0, `accepted ${JSON.stringify(value)}`);
    assert.ok(issues.join(' ').includes(expected), issues.join('; '));
  }

  const missing = validateManifestFiles([DEMO_MANIFEST_FILE]).join(' ');
  assert.match(missing, /is missing: public-demo-manifest\.json/);
  const extra = validateManifestFiles([
    DEMO_MANIFEST_FILE,
    PUBLICATION_MANIFEST_FILE,
    'notes.json',
  ]).join(' ');
  assert.match(extra, /unexpected entries: notes\.json/);
  const reordered = validateManifestFiles([
    PUBLICATION_MANIFEST_FILE,
    DEMO_MANIFEST_FILE,
  ]).join(' ');
  assert.match(reordered, /in that order/);
  const duplicated = validateManifestFiles([
    DEMO_MANIFEST_FILE,
    DEMO_MANIFEST_FILE,
  ]).join(' ');
  assert.match(duplicated, /duplicate entries/);
});

test('the artifact gate refuses a matrix metadata list it cannot trust', async () => {
  const temporary = mkdtempSync(join(tmpdir(), 'demo-gate-matrix-files-'));
  try {
    writeFileSync(join(temporary, 'index.html'), '<!doctype html><html><body>demo</body></html>\n');
    const matrix = readMatrix();
    for (const manifestFiles of [
      undefined,
      [DEMO_MANIFEST_FILE],
      [DEMO_MANIFEST_FILE, PUBLICATION_MANIFEST_FILE, 'notes.json'],
      [PUBLICATION_MANIFEST_FILE, DEMO_MANIFEST_FILE],
    ]) {
      const copy = structuredClone(matrix);
      if (manifestFiles === undefined) delete copy.artifact.manifestFiles;
      else copy.artifact.manifestFiles = manifestFiles;
      await assert.rejects(
        () => runArtifactGate({ artifactDir: temporary, outDir: temporary, matrix: copy }),
        /artifact\.manifestFiles/,
        `accepted ${JSON.stringify(manifestFiles)}`,
      );
    }
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test('a raw demo build hashes and validates with only demo-manifest.json present', () => {
  const temporary = mkdtempSync(join(tmpdir(), 'demo-gate-raw-'));
  try {
    const gate = writeDemoBuild(temporary);
    assert.ok(!existsSync(join(temporary, PUBLICATION_MANIFEST_FILE)));

    const identity = gateIdentity(temporary, defaultArtifactConfig());
    assert.deepEqual(identity.issues, []);
    assert.equal(identity.digest, gate.assetDigest);
    assert.equal(identity.manifest.assetDigest, gate.assetDigest);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});

test('a packaged root recomputes the declared digest and still rejects other drift', () => {
  const temporary = mkdtempSync(join(tmpdir(), 'demo-gate-packaged-'));
  try {
    const site = join(temporary, 'site');
    const artifact = join(temporary, 'artifact');
    const receipt = join(temporary, 'nightly.json');
    const gate = writeDemoBuild(site);
    writeNightlyReceipt(receipt);

    execFileSync(
      pythonBinary(),
      [
        resolve(ROOT, 'scripts', 'public_demo_artifact.py'),
        'package',
        '--site',
        site,
        '--output',
        artifact,
        '--source-commit',
        COMMIT,
        '--ci-run-id',
        '1234567890',
        '--ci-sha',
        COMMIT,
        '--ci-event',
        'push',
        '--ci-ref',
        'refs/heads/main',
        '--ci-status',
        'completed',
        '--ci-conclusion',
        'success',
        '--nightly-receipt',
        receipt,
        '--captured-at',
        '2026-12-04T00:00:00Z',
      ],
      { cwd: ROOT, stdio: 'pipe' },
    );

    assert.ok(existsSync(join(artifact, DEMO_MANIFEST_FILE)));
    assert.ok(existsSync(join(artifact, PUBLICATION_MANIFEST_FILE)));

    const config = defaultArtifactConfig();
    const identity = gateIdentity(artifact, config);
    assert.deepEqual(identity.issues, []);
    assert.equal(identity.digest, gate.assetDigest);
    assert.equal(identity.manifest.assetDigest, gate.assetDigest);
    assert.equal(
      identity.digest,
      JSON.parse(readFileSync(join(artifact, PUBLICATION_MANIFEST_FILE), 'utf8')).gate_manifest
        .asset_sha256,
    );

    writeFileSync(join(artifact, 'notes.json'), '{}\n');
    const extra = gateIdentity(artifact, config);
    assert.notEqual(extra.digest, gate.assetDigest);
    assert.ok(extra.issues.some((issue) => issue.includes('does not match artifact')));
    rmSync(join(artifact, 'notes.json'));

    writeFileSync(join(artifact, '_app', 'immutable', 'app.js'), 'export const demo = false;\n');
    const changed = gateIdentity(artifact, config);
    assert.notEqual(changed.digest, gate.assetDigest);
    assert.ok(changed.issues.some((issue) => issue.includes('does not match artifact')));
    rmSync(join(artifact, '_app', 'immutable', 'app.js'));

    const missing = gateIdentity(artifact, config);
    assert.notEqual(missing.digest, gate.assetDigest);
    assert.ok(missing.issues.some((issue) => issue.includes('does not match artifact')));
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
});
