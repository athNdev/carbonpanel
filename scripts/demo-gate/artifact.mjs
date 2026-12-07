// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Artifact identity for the demo gate: a deterministic digest over the
// compiled static output and a manifest the promotion step can compare.
// The digest deliberately excludes only the named metadata manifests, so each
// manifest can carry the digest it describes. Any other added, removed or
// changed file still changes the digest.

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

export const DEMO_MANIFEST_FILE = 'demo-manifest.json';
export const PUBLICATION_MANIFEST_FILE = 'public-demo-manifest.json';

// The build stamps demo-manifest.json; packaging adds public-demo-manifest.json
// beside the same compiled bytes. Both carry identity, neither is content.
export const ARTIFACT_METADATA_FILES = Object.freeze([
  DEMO_MANIFEST_FILE,
  PUBLICATION_MANIFEST_FILE,
]);

/**
 * Validate a matrix-supplied metadata exclusion list against the one explicit
 * contract above. The list is never inferred from the artifact directory, so a
 * matrix edit that drops, adds, reorders or duplicates an entry fails closed
 * instead of silently changing what the digest covers.
 */
export function validateManifestFiles(manifestFiles) {
  const expected = ARTIFACT_METADATA_FILES;
  if (!Array.isArray(manifestFiles)) {
    return [`artifact.manifestFiles must be exactly ${JSON.stringify(expected)}`];
  }
  const issues = [];
  const seen = new Set();
  const duplicates = new Set();
  for (const entry of manifestFiles) {
    if (typeof entry !== 'string') {
      issues.push(`artifact.manifestFiles has a non-string entry: ${JSON.stringify(entry)}`);
      continue;
    }
    if (seen.has(entry)) duplicates.add(entry);
    else seen.add(entry);
  }
  if (duplicates.size > 0) {
    issues.push(`artifact.manifestFiles has duplicate entries: ${[...duplicates].join(', ')}`);
  }
  const missing = expected.filter((name) => !seen.has(name));
  const extra = [...seen].filter((name) => !expected.includes(name));
  if (missing.length > 0) {
    issues.push(`artifact.manifestFiles is missing: ${missing.join(', ')}`);
  }
  if (extra.length > 0) {
    issues.push(`artifact.manifestFiles has unexpected entries: ${extra.join(', ')}`);
  }
  if (
    issues.length === 0 &&
    (manifestFiles.length !== expected.length ||
      manifestFiles.some((name, index) => name !== expected[index]))
  ) {
    issues.push(
      `artifact.manifestFiles must be exactly ${JSON.stringify(expected)} in that order`,
    );
  }
  if (issues.length > 0) {
    issues.push(`expected explicit metadata files ${JSON.stringify(expected)}`);
  }
  return issues;
}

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

/**
 * SHA-256 over sorted `path NUL bytes` records.
 *
 * Hashing excludes the explicit `manifestFiles` metadata list plus
 * `manifestFile`. The list is never inferred and never matches arbitrary JSON:
 * adding a file outside it fails validation. `manifestFiles` defaults to the
 * two known identity files, so a raw demo build (demo-manifest.json only) and a
 * packaged root (both identity files) recompute the same digest.
 */
export function hashArtifact(
  root,
  { manifestFile = DEMO_MANIFEST_FILE, manifestFiles = ARTIFACT_METADATA_FILES } = {},
) {
  const excluded = new Set(manifestFiles);
  excluded.add(manifestFile);
  const hash = createHash('sha256');
  for (const file of artifactFiles(root)) {
    if (excluded.has(file.relative)) continue;
    hash.update(file.relative);
    hash.update('\0');
    hash.update(readFileSync(file.absolute));
    hash.update('\0');
  }
  return hash.digest('hex');
}

export function readArtifactManifest(root, { manifestFile = DEMO_MANIFEST_FILE } = {}) {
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
