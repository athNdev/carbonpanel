// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Artifact identity for the demo gate: a deterministic digest over the
// compiled static output and a manifest the promotion step can compare.
// The digest deliberately excludes the manifest itself so the manifest can
// carry the digest it describes.

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export function artifactFiles(root) {
  const files = [];
  const walk = (directory) => {
    for (const entry of readdirSync(directory).sort()) {
      const absolute = join(directory, entry);
      const stat = statSync(absolute);
      if (stat.isDirectory()) walk(absolute);
      else if (stat.isFile()) files.push(absolute);
    }
  };
  walk(root);
  return files
    .map((absolute) => ({ absolute, relative: relative(root, absolute).split(sep).join('/') }))
    .sort((a, b) => (a.relative < b.relative ? -1 : a.relative > b.relative ? 1 : 0));
}

/** SHA-256 over sorted `path NUL bytes` records, excluding manifestFile. */
export function hashArtifact(root, { manifestFile = 'demo-manifest.json' } = {}) {
  const hash = createHash('sha256');
  for (const file of artifactFiles(root)) {
    if (file.relative === manifestFile) continue;
    hash.update(file.relative);
    hash.update('\0');
    hash.update(readFileSync(file.absolute));
    hash.update('\0');
  }
  return hash.digest('hex');
}

export function readArtifactManifest(root, { manifestFile = 'demo-manifest.json' } = {}) {
  const path = join(root, manifestFile);
  if (!existsSync(path)) return { path, manifest: null, error: `manifest not found: ${path}` };
  try {
    return { path, manifest: JSON.parse(readFileSync(path, 'utf8')), error: null };
  } catch (error) {
    return { path, manifest: null, error: `manifest is not valid JSON: ${error.message}` };
  }
}

const COMMIT = /^[0-9a-f]{40}$/;
const DIGEST = /^[0-9a-f]{64}$/;

/**
 * Validate the fields the gate needs. It intentionally ignores extra fields a
 * publishing workflow may add to the manifest.
 */
export function validateManifest({ manifest, digest, buildProfiles }) {
  const issues = [];
  if (!manifest || typeof manifest !== 'object') return ['manifest is missing or not an object'];
  if (!COMMIT.test(manifest.sourceCommit ?? '')) {
    issues.push('sourceCommit must be a 40-character lowercase git SHA');
  }
  if (!buildProfiles.includes(manifest.buildProfile)) {
    issues.push(`buildProfile must be one of ${buildProfiles.join(', ')}`);
  }
  if (!DIGEST.test(manifest.assetDigest ?? '')) {
    issues.push('assetDigest must be a 64-character lowercase SHA-256');
  } else if (digest && manifest.assetDigest !== digest) {
    issues.push(`assetDigest ${manifest.assetDigest} does not match artifact ${digest}`);
  }
  return issues;
}
