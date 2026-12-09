// SPDX-License-Identifier: MPL-2.0
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { renderReport } from './run.mjs';

const OUT = 'C:\\Users\\gate\\Temp\\demo-gate-output';
const OUTSIDE_SHOT = 'C:\\Users\\gate\\Temp\\elsewhere\\leak.png';

function fixture(checks, shots = []) {
  return {
    outDir: OUT,
    checks,
    shots,
    limits: ['no live services'],
    observations: [],
    artifacts: null,
  };
}

test('report renders a skipped check as skip, not fail', () => {
  const { markdown } = renderReport(
    fixture([
      { id: 'baseline.ok', stage: 'baseline', status: 'passed', detail: 'rendered' },
      { id: 'baseline.optional', stage: 'baseline', status: 'skipped', detail: 'not applicable' },
    ]),
    { target: 'baseline', head: null },
  );
  assert.match(markdown, /\| baseline\.optional \| baseline \| skip \| not applicable \|/);
  assert.doesNotMatch(markdown, /\| baseline\.optional \| baseline \| \*\*fail\*\* \|/);
});

test('report keeps an unknown status visible instead of calling it fail', () => {
  const { markdown } = renderReport(
    fixture([{ id: 'baseline.odd', stage: 'baseline', status: 'inconclusive', detail: 'needs review' }]),
    { target: 'baseline', head: null },
  );
  assert.match(markdown, /\| baseline\.odd \| baseline \| inconclusive \| needs review \|/);
  assert.doesNotMatch(markdown, /\| baseline\.odd \| baseline \| \*\*fail\*\* \|/);
});

test('report never emits an absolute host path or file URL', () => {
  const { markdown, report } = renderReport(
    fixture(
      [{ id: 'baseline.ok', stage: 'baseline', status: 'passed', detail: 'rendered' }],
      [join(OUT, 'first-visit.png'), OUTSIDE_SHOT],
    ),
    { target: 'baseline', head: null },
  );
  assert.doesNotMatch(markdown, /[A-Za-z]:\\/);
  assert.doesNotMatch(markdown, /file:\/\//);
  assert.match(markdown, /first-visit\.png/);
  assert.ok(report.screenshots.every((shot) => !/[A-Za-z]:\\/.test(shot) && !shot.includes('file://')));
});

test('report keeps a failing check bold-fail with a well-formed verdict', () => {
  const { markdown } = renderReport(
    fixture([{ id: 'baseline.broken', stage: 'baseline', status: 'failed', detail: 'boom' }]),
    { target: 'baseline', head: null },
  );
  assert.match(markdown, /\| baseline\.broken \| baseline \| \*\*fail\*\* \| boom \|/);

  const lines = markdown.split('\n');
  const verdict = lines.findIndex((line) => line === '**INELIGIBLE for stage baseline**');
  assert.notEqual(verdict, -1, markdown);
  assert.equal(lines[verdict + 1], '');
  assert.match(lines[verdict + 2], /^- baseline\.broken is failed: boom$/);
});
