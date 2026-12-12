import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { compare } from '../scripts/outcome-comparison.mjs';
import { standardCredits } from '../scripts/codex-pricing.mjs';

function fixture() {
  return { version: 1, mode: 'measured', plan: 'pilot', host: 'h', cache: 'cold',
    cases: Array.from({ length: 10 }, (_, i) => {
      const state = 's' + Math.floor(i / 2);
      function run(candidate) {
        const id = (candidate ? 'c' : 'b') + i;
        return { state, criteria: 'g', host: 'h', cache: 'cold', evidence: id, complete: true, independent: true,
          controls: { quality: true, coverage: true, review: true, autonomy: true, authorized: true, negativeControls: true },
          checks: { fresh: true, correct: true, signalPreserved: true, onTime: true }, failures: [],
          wallLatencyMs: 100, actors: [{ id: 'lead', model: candidate ? 'gpt-6.1-sol' : 'gpt-6.3-astra',
            effort: candidate ? 'high' : 'medium', speed: candidate ? 'fast' : 'unknown',
            thread: candidate ? 'disposable' : 'persistent', calls: 1, retries: 0, latencyMs: 90, rework: 0, visibleBytes: 100,
            providerRecords: [{ provider: 'codex', id, phase: 'work', status: 'completed',
              usage: { input_tokens: 1000, cached_input_tokens: 100, output_tokens: 10, reasoning_output_tokens: 5 } }] }] };
      }
      return { id: 'pair' + i, task: state, state, criteria: 'g', kind: 'code-test',
        first: i % 2 ? 'candidate' : 'baseline', baseline: run(false), candidate: run(true) };
    }) };
}

test('reject contradictory provider totals', () => {
  const input = fixture();
  input.cases[0].baseline.actors[0].providerRecords[0].usage.total_tokens = 1;
  assert.throws(() => compare(input), /usage mismatch/);
});

test('matched measured schema, Standard equivalents and separate attributable account evidence', () => {
  const input = fixture();
  const report = compare(input);
  assert.equal(report.pass, true);
  assert.equal(report.accountDebits, null);
  assert.equal(report.totals.baseline.tokens.reasoning, 50);
  assert.equal(report.totals.baseline.tokens.output, 100);
  assert.ok(Math.abs(report.aggregateReduction - .75) < 1e-10);
  assert.ok(report.paired95.every(n => Math.abs(n - .75) < 1e-10));
  for (const pair of input.cases) for (const run of [pair.baseline, pair.candidate]) {
    run.account = { window: run.evidence, isolated: true, comparable: true, resetFree: true, debit: 7 };
  }
  assert.deepEqual(compare(input).accountDebits, { baseline: 70, candidate: 70 });
  input.cases[0].candidate.account.resetFree = false;
  assert.equal(compare(input).accountDebits, null);
});

test('charges all phases, staff and failed attempts even when the final work is accepted', () => {
  const input = fixture();
  for (const { candidate } of input.cases) {
    const worker = structuredClone(candidate.actors[0]);
    candidate.actors.push(worker);
    worker.id = 'worker';
    worker.calls = 4;
    worker.retries = 2;
    worker.rework = 1;
    worker.providerRecords = ['preparation', 'integration', 'rework', 'review'].map((phase, i) => ({
      id: candidate.evidence + phase, provider: 'codex', phase,
      status: ['abandoned', 'failed', 'rejected', 'completed'][i],
      usage: { input_tokens: 1000, cached_input_tokens: 0, output_tokens: 0 },
    }));
  }
  const report = compare(input);
  const b = report.totals.candidate;
  assert.equal(report.gates.aggregate, false);
  assert.equal(b.calls, 50);
  assert.equal(b.retries, 20);
  assert.equal(b.rework, 10);
  assert.equal(b.callsWithReasoning, 10);
  const expected = standardCredits('gpt-6.1-sol', { uncachedInput: 10000, cachedInput: 0, output: 0 });
  for (const amount of [b.phaseCredits.review, b.statusCredits.abandoned, b.statusCredits.rejected, b.statusCredits.failed])
    assert.ok(Math.abs(amount - expected) < 1e-10);
});

test('rejects incomplete, mismatched, duplicated and contradictory observations', () => {
  for (const mutate of [
    run => { delete run.controls.review; }, run => { delete run.independent; }, run => { run.complete = false; },
    run => { run.cache = 'warm'; }, run => { run.host = 'other'; }, run => { run.state = 'other'; },
    run => { run.criteria = 'other'; }, run => { run.failures = ['late']; },
    run => { run.evidence = 'b0'; }, run => { run.actors[0].calls++; },
    run => { run.actors[0].model = 'unsupported'; }, run => { delete run.actors[0].speed; },
    run => { run.actors[0].providerRecords[0].id = 'b0'; },
    run => { delete run.actors[0].providerRecords[0].usage.cached_input_tokens; },
    run => { run.actors[0].providerRecords[0].usage.reasoning_output_tokens = 11; },
  ]) {
    const input = fixture();
    mutate(input.cases[0].candidate);
    assert.throws(() => compare(input), String(mutate));
  }
});

test('vetoes quality loss, rejection, extra output, insufficient replication and excessive latency', () => {
  const input = fixture();
  const run = input.cases[0].candidate;
  for (const key of Object.keys(run.controls)) {
    run.controls[key] = false;
    assert.equal(compare(input).pass, false);
    run.controls[key] = true;
  }
  run.checks.fresh = false;
  run.failures.push('stale');
  run.actors[0].providerRecords[0].usage.output_tokens++;
  for (const pair of input.cases) pair.candidate.wallLatencyMs = 106;
  input.cases.pop();
  const report = compare(input);
  assert.equal(report.totals.candidate.accepted, 8);
  assert.equal(report.totals.candidate.tokens.output, 91);
  for (const key of ['sample', 'accepted', 'latency', 'output']) assert.equal(report.gates[key], false);
});

test('actor identifiers and unknown speed cannot establish a treatment change', () => {
  const input = fixture();
  for (const { candidate, baseline } of input.cases) {
    Object.assign(candidate.actors[0], { id: 'other', thread: 'persistent', model: 'gpt-6.3-astra', effort: 'medium' });
    baseline.actors[0].providerRecords[0].usage.input_tokens *= 2;
  }
  assert.equal(compare(input).gates.changed, false);
  for (const pair of input.cases) pair.baseline.actors[0].speed = 'standard';
  assert.equal(compare(input).pass, true);
});

test('cluster interval vetoes an unstable improvement despite eight winning pairs', () => {
  const input = fixture();
  for (const c of input.cases.slice(0, 2)) c.candidate.actors[0].providerRecords[0].usage.input_tokens = 9700;
  const { gates } = compare(input);
  assert.equal(gates.aggregate, true);
  assert.equal(gates.positive, true);
  assert.equal(gates.interval, false);
});

test('CLI returns 0, 2 and 1 for pass, gate failure and malformed data without echoing raw content', t => {
  const dir = mkdtempSync(join(tmpdir(), 'outcome-'));
  t.after(() => rmSync(dir, { recursive: true }));
  const path = join(dir, 'input.json');
  const input = fixture();
  input.private = 'PRIVATE-SENTINEL';
  function check(content, expected) {
    writeFileSync(path, content);
    const result = spawnSync(process.execPath, ['scripts/outcome-comparison.mjs', '--input', path], { encoding: 'utf8' });
    assert.equal(result.status, expected, result.stderr);
    assert.doesNotMatch(result.stdout + result.stderr, /PRIVATE-SENTINEL/);
  }
  check(JSON.stringify(input), 0);
  input.cases[0].candidate.actors[0].providerRecords[0].usage.output_tokens++;
  check(JSON.stringify(input), 2);
  check('PRIVATE-SENTINEL', 1);
});
