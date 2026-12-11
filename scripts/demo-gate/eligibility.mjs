// SPDX-License-Identifier: MPL-2.0
// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Atomic eligibility. A target is eligible only when every check its stage
// declares has passed in the same run, against the same artifact digest, with
// a manifest that still names the commit under promotion. A partial result is
// never eligible: there is no "mostly green" promotion.

import { pendingMethods } from './inventory.mjs';
import { validateManifest } from './artifact.mjs';

export const STAGE_ORDER = Object.freeze(['baseline', 'artifact', 'public']);

export function stageIndex(stage) {
  return STAGE_ORDER.indexOf(stage);
}

function checkStages(checks) {
  return new Set(checks.map((check) => check.stage));
}

// A check without an id must still be nameable in a blocker. Empty ids are
// ignored by duplicate detection, but an unknown stage is always reported.
function notSet(id) {
  return typeof id === 'string' && id.length > 0 ? id : '(unnamed check)';
}

/**
 * @param {object} options
 * @param {'baseline'|'artifact'|'public'} options.target
 * @param {Array<{id:string,stage:string,status:string,detail?:string,artifactDigest?:string}>} options.checks
 * @param {{digest:string,manifest:object}|null} options.artifact
 * @param {string|null} options.head source commit the gate was invoked for
 * @param {object|null} options.matrix coverage matrix, for pending-method checks
 */
export function evaluateEligibility({
  target = 'baseline',
  checks = [],
  artifact = null,
  head = null,
  matrix = null,
} = {}) {
  const blockers = [];
  const targetIndex = stageIndex(target);
  if (targetIndex < 0) {
    return { eligible: false, target, blockers: [`unknown stage ${target}`], counts: {} };
  }

  const present = checkStages(checks);
  const requiredStages = STAGE_ORDER.slice(0, targetIndex + 1);
  for (const stage of requiredStages) {
    if (!present.has(stage)) blockers.push(`no ${stage} checks were recorded`);
  }

  // A stage outside STAGE_ORDER is never silently skipped: an evidence file
  // must not be able to hide a check behind a typo.
  for (const check of checks) {
    if (stageIndex(check.stage) < 0) {
      blockers.push(`${notSet(check.id)}: unknown stage ${check.stage}`);
    }
  }

  const idCounts = new Map();
  for (const check of checks) {
    if (typeof check.id !== 'string' || check.id.length === 0) continue;
    idCounts.set(check.id, (idCounts.get(check.id) ?? 0) + 1);
  }
  for (const [id, occurrences] of idCounts) {
    if (occurrences > 1) blockers.push(`check id ${id} was recorded more than once`);
  }

  for (const check of checks) {
    const index = stageIndex(check.stage);
    if (index < 0 || index > targetIndex) continue;
    if (check.status !== 'passed') {
      blockers.push(`${check.id} is ${check.status}${check.detail ? `: ${check.detail}` : ''}`);
    }
    if (artifact?.digest && check.artifactDigest && check.artifactDigest !== artifact.digest) {
      blockers.push(`${check.id} was recorded against a different artifact digest`);
    }
  }

  if (targetIndex >= stageIndex('artifact')) {
    if (!artifact?.digest) {
      blockers.push('no artifact digest was computed');
    }
    if (!artifact?.manifest) {
      blockers.push('no demo manifest was read');
    } else {
      blockers.push(
        ...validateManifest({
          manifest: artifact.manifest,
          digest: artifact.digest,
          buildProfiles: artifact.buildProfiles ?? ['demo', 'public-demo', 'nightly-demo'],
        }).map((issue) => `manifest: ${issue}`),
      );
    }
  }

  if (targetIndex >= stageIndex('public')) {
    if (!head) blockers.push('no head commit was supplied for public eligibility');
    else if (artifact?.manifest?.sourceCommit !== head) {
      blockers.push(
        `manifest sourceCommit ${artifact?.manifest?.sourceCommit ?? '(missing)'} does not match head ${head}`,
      );
    }
    if (!matrix) blockers.push('no coverage matrix was supplied');
    else {
      const pending = pendingMethods(matrix);
      if (pending.length > 0) {
        blockers.push(
          `${pending.length} generated methods still have a pending disposition (first: ${pending[0].key})`,
        );
      }
    }
  }

  // Count only the checks this target actually considers. A baseline verdict
  // must never sit above failed or skipped artifact-stage rows: those rows were
  // not part of the decision and are reported in the table for context.
  const counts = { passed: 0, failed: 0, skipped: 0 };
  for (const check of checks) {
    const index = stageIndex(check.stage);
    if (index < 0 || index > targetIndex) continue;
    counts[check.status] = (counts[check.status] ?? 0) + 1;
  }
  return { eligible: blockers.length === 0, target, blockers, counts };
}

export function formatEligibility(result) {
  const verdict = result.eligible ? 'ELIGIBLE' : 'INELIGIBLE';
  const counts = result.counts ?? {};
  const summary = `${counts.passed ?? 0} passed, ${counts.failed ?? 0} failed, ${counts.skipped ?? 0} skipped`;
  const lines = [`${verdict} for stage ${result.target}`, `Checks: ${summary}`];
  for (const blocker of result.blockers) lines.push(`- ${blocker}`);
  if (result.blockers.length === 0) lines.push('- every required check passed in this run');
  return lines.join('\n');
}
