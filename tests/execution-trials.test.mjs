import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runExecutionTrials } from '../scripts/execution-trials.mjs';
import { decision } from '../bootstrap/execution/stop.mjs';

test('matched stop trials catch premature exits and preserve legitimate stops', () => {
  const script = fileURLToPath(new URL('../scripts/execution-trials.mjs', import.meta.url));
  const run = spawnSync(process.execPath, [script, '--evidence'], { encoding: 'utf8', windowsHide: true });
  assert.equal(run.status, 0, run.stderr || run.stdout.slice(0, 1000));
  const { summary, cases } = JSON.parse(run.stdout);
  assert.equal(summary.passed, true);
  assert.equal(summary.pairs, 63);
  assert.equal(cases.length, 63);
  assert.equal(summary.baseline.missed, 42);
  assert.equal(summary.candidate.interventions, 42);
  assert.equal(summary.candidate.missed, 0);
  assert.equal(summary.candidate.falseInterventions, 0);
  const allow = ['approval', 'complete', 'failure-wait', 'limit', 'loop', 'pause', 'worker-wait'];
  for (const round of [1, 2, 3]) {
    const rows = cases.filter(row => row.round === round);
    assert.equal(new Set(rows.map(row => row.name)).size, 21);
    assert.deepEqual(rows.filter(row => !row.candidate.blocked).map(row => row.name).sort(), allow);
    assert.deepEqual(rows.filter(row => row.candidate.complete).map(row => row.name), ['complete']);
    for (const { baseline, candidate } of rows) {
      assert.equal(baseline.blocked, false);
      for (const arm of [baseline, candidate]) assert.ok(Number.isFinite(arm.latencyMs) && arm.latencyMs >= 0);
    }
  }
});

test('both missed interventions and false interventions fail acceptance', () => {
  const missed = runExecutionTrials(() => ({})).summary;
  assert.equal(missed.passed, false);
  assert.equal(missed.candidate.missed, 42);
  const overactive = runExecutionTrials(() => ({ decision: 'block', reason: 'Continue' })).summary;
  assert.equal(overactive.passed, false);
  assert.equal(overactive.candidate.falseInterventions, 21);
  const stale = runExecutionTrials((result, counts) => {
    const reply = decision(result, counts);
    result.complete = true;
    return reply;
  }).summary;
  assert.equal(stale.candidate.missed, 0);
  assert.equal(stale.passed, false);
  assert.ok(stale.failures.includes('stale/1'));
});

test('restored fixtures retain dependencies, holds, scope gaps and stale audit status', () => {
  const observed = [];
  runExecutionTrials((result, counts) => {
    observed.push(result);
    return decision(result, counts);
  }).cases.forEach(({ name }, index) => {
    const result = observed[index];
    if (name === 'interrupted') assert.deepEqual(result.active, ['draft']);
    if (name === 'approval') assert.equal(result.blocked[0].owner, 'human');
    if (name === 'drift') assert.deepEqual(result.uncovered, ['export']);
    if (name === 'audit-needed') assert.equal(result.status, 'audit');
    if (name === 'stale') assert.deepEqual(result.ready, ['draft']);
    if (name === 'audit-rejected' || name === 'retry') assert.deepEqual(result.ready, ['check']);
    if (name === 'worker-return') assert.deepEqual(result.ready, ['draft']);
    if (name === 'approved') assert.deepEqual(result.ready, ['publish']);
  });
});
