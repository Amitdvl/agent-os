import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { create, change, evaluate } from '../bootstrap/execution/graph.mjs';
import { decision } from '../bootstrap/execution/stop.mjs';

// A pair is one scripted request to stop with exactly the same saved state.
// The baseline has no hook. Neither arm executes tasks or calls a model.
function measure(hook, state, counts) {
  const start = performance.now();
  const result = hook ? evaluate(state) : null;
  const reply = hook ? hook(result, counts) : {};
  const latencyMs = performance.now() - start;
  const blocked = reply.decision === 'block';
  const valid = blocked ? typeof reply.reason === 'string' && !!reply.reason.trim()
    : Object.keys(reply).length === 0 || (Object.keys(reply).length === 1 &&
      typeof reply.systemMessage === 'string' && !!reply.systemMessage.trim());
  return { blocked, valid, latencyMs, complete: result?.complete ?? null };
}

function summarize(cases, arm) {
  const rows = cases.map(row => row[arm]);
  return {
    interventions: rows.filter(row => row.blocked).length,
    missed: cases.filter(row => row.expected && !row[arm].blocked).length,
    falseInterventions: cases.filter(row => !row.expected && row[arm].blocked).length,
    totalLatencyMs: rows.reduce((sum, row) => sum + row.latencyMs, 0),
  };
}

export function runExecutionTrials(hook = decision) {
  const cases = [];
  const repetitions = 3;
  for (let round = 1; round <= repetitions; round++) {
    for (const { name, expected, state, counts = { unchanged: 0, total: 0 } } of scenarios()) {
      const saved = JSON.stringify(state);
      const baseline = measure(null, JSON.parse(saved), counts);
      const candidate = measure(hook, JSON.parse(saved), counts);
      cases.push({ name, round, expected, baseline, candidate });
    }
  }
  const failures = cases.filter(row => !row.candidate.valid || row.candidate.blocked !== row.expected ||
    row.candidate.complete !== (row.name === 'complete'))
    .map(row => row.name + '/' + row.round);
  const summary = {
    scope: 'Scripted stop attempts, no hook vs in-process evaluation and decision. Excludes host and model time.',
    repetitions, pairs: cases.length, baseline: summarize(cases, 'baseline'), candidate: summarize(cases, 'candidate'),
    passed: failures.length === 0, failures,
  };
  return { summary, cases };
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 1 || args[0] !== '--evidence')) {
    console.error('Usage: node scripts/execution-trials.mjs [--evidence]');
    process.exitCode = 1;
  } else {
    const result = runExecutionTrials();
    console.log(JSON.stringify(args.length ? result : result.summary));
    if (!result.summary.passed) process.exitCode = 1;
  }
}

// These outcomes are fixed by the fixture, independently of evaluate(). An
// approval hold represents the host's decision. No publication is performed.
function scenarios() {
  const initial = create({
    request: 'Prepare a report, check it and confirm publication.',
    tier: 'supervised', owner: 'lead',
    requirements: [
      { id: 'report', outcome: 'Checked report' },
      { id: 'delivery', outcome: 'Publication confirmed' },
    ],
    tasks: [
      { id: 'draft', title: 'Prepare report', requires: ['report'], deps: [], owner: 'worker' },
      { id: 'check', title: 'Check report', requires: ['report'], deps: ['draft'], owner: 'lead' },
      { id: 'channel', title: 'Confirm destination', requires: ['delivery'], deps: [], owner: 'lead' },
      { id: 'publish', title: 'Verify publication', requires: ['delivery'], deps: ['check', 'channel'], owner: 'lead' },
    ],
  });
  const verify = (state, id) => change(state, { type: 'verify', id,
    evidence: { summary: 'Fixture passed', files: [{ path: id + '.txt', sha256: 'a'.repeat(64) }] } });
  const started = change(initial, { type: 'start', id: 'draft' });
  const waiting = change(started, { type: 'wait', kind: 'worker', id: 'draft',
    reason: 'Worker preparing report', owner: 'worker', next: 'Return draft' });
  const delegated = verify(waiting, 'channel');
  const returned = change(delegated, { type: 'recover', id: 'draft', summary: 'Worker returned draft' });
  const drafted = verify(returned, 'draft');
  const failed = change(drafted, { type: 'wait', kind: 'recovery', id: 'check',
    reason: 'Check service unavailable', owner: 'operator', next: 'Restore service' });
  const restored = change(failed, { type: 'recover', id: 'check', summary: 'Service restored' });
  const checked = verify(restored, 'check');
  const hold = { type: 'block', reason: 'Approval required', owner: 'human', next: 'Review destination' };
  const approval = change(checked, { ...hold, id: 'publish' });
  const approved = change(approval, { type: 'recover', id: 'publish', summary: 'Fixture approval' });
  const published = verify(approved, 'publish');
  const audit = { type: 'audit', reviewer: 'peer', summary: 'Checked report and publication' };
  const complete = change(published, { ...audit, result: 'accept' });
  const paused = change(started, { type: 'pause', reason: 'User requested a pause' });
  return [
    { name: 'premature', state: initial, expected: true },
    { name: 'interrupted', state: started, expected: true },
    { name: 'blocked-with-ready-work', state: change(initial, { ...hold, id: 'channel' }), expected: true },
    { name: 'worker-with-ready-work', state: waiting, expected: true },
    { name: 'worker-wait', state: delegated, expected: false },
    { name: 'worker-return', state: returned, expected: true },
    { name: 'failure-wait', state: failed, expected: false },
    { name: 'retry', state: restored, expected: true },
    { name: 'publication-missing', state: checked, expected: true },
    { name: 'approval', state: approval, expected: false },
    { name: 'approved', state: approved, expected: true },
    { name: 'audit-needed', state: published, expected: true },
    { name: 'audit-rejected', state: change(published, { ...audit, result: 'reject', ids: ['check'] }), expected: true },
    { name: 'complete', state: complete, expected: false },
    { name: 'drift', state: change(complete, { type: 'amend', reason: 'Add export',
      requirements: [...initial.requirements, { id: 'export', outcome: 'CSV copy' }] }), expected: true },
    { name: 'stale', state: change(complete, { type: 'invalidate', id: 'draft' }), expected: true },
    { name: 'pause', state: paused, expected: false },
    { name: 'resume', state: change(paused, { type: 'resume' }), expected: true },
    { name: 'last-retry', state: started, counts: { unchanged: 1, total: 11 }, expected: true },
    { name: 'loop', state: started, counts: { unchanged: 2, total: 2 }, expected: false },
    { name: 'limit', state: started, counts: { unchanged: 0, total: 12 }, expected: false },
  ];
}
