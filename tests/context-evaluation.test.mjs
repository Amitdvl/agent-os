import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { evaluate, fixtures } from '../scripts/context-evaluation.mjs';

const fresh = () => structuredClone(fixtures());
test('matched replay covers four tasks and rejects each observed failure', () => {
  const report = evaluate(fresh());
  assert.equal(report.mode, 'deterministic-replay');
  assert.deepEqual(new Set(report.cases.map(c => c.kind)), new Set(['code-test', 'research', 'simulated-action', 'long-handoff']));
  assert.equal(report.totals.baseline.accepted, 8);
  assert.equal(report.totals.candidate.accepted, 4);
  for (const failure of ['stale', 'wrong', 'noisy', 'late']) {
    const result = report.cases.find(c => c.id === failure).runs.candidate;
    assert.equal(result.accepted, false);
    assert.deepEqual(result.failures, [failure]);
  }
});
test('all actors and actual UTF-8 bytes roll up; reasoning is not added twice', () => {
  const input = fresh();
  const report = evaluate(input);
  const actors = input.cases[0].baseline.actors;
  assert.equal(actors[0].visibleBytes, Buffer.byteLength('שלום longer evidence', 'utf8'));
  assert.notEqual(actors[0].visibleBytes, 'שלום longer evidence'.length);
  const total = report.totals.baseline;
  assert.equal(total.actorCount, 16);
  assert.equal(total.calls, 24);
  assert.equal(total.retries, 8);
  assert.equal(total.actorLatencyMs, 1360);
  assert.equal(total.wallLatencyMs, 1200);
  assert.equal(total.visibleBytes, 8 * actors.reduce((n, a) => n + a.visibleBytes, 0));
  assert.equal(total.usageActors, 8);
  assert.deepEqual(total.usage, { uncachedInput: 96, cachedInput: 32, output: 48, reasoning: 16 });
});
test('mismatch, contradictory evidence and invalid accounting fail closed', () => {
  for (const mutate of [
    x => x.cases[0].candidate.state = 'other',
    x => x.cases[0].candidate.criteria = 'other',
    x => x.cases[0].candidate.checks.fresh = false,
    x => x.cases[0].candidate.failures.push('wrong'),
    x => x.cases[0].candidate.actors[0].usage.reasoning = 7,
    x => x.cases[0].candidate.actors[0].retries = 3,
    x => x.cases[0].candidate.actors.push(x.cases[0].candidate.actors[0]),
    x => x.cases[0].candidate.actors[0].visibleBytes = -1,
    x => x.cases.push(x.cases[0]),
  ]) {
    const input = fresh(); mutate(input);
    assert.throws(() => evaluate(input));
  }
});
test('unknown private payloads are never copied into reports', () => {
  const input = fresh();
  input.cases[0].candidate.actors[0].prompt = 'PRIVATE_EXAMPLE';
  assert.ok(!JSON.stringify(evaluate(input)).includes('PRIVATE_EXAMPLE'));
});

test('unobserved provider usage is unknown even when a trial passes', () => {
  const input = fresh();
  for (const row of input.cases) for (const arm of ['baseline', 'candidate']) {
    for (const actor of row[arm].actors) delete actor.usage;
  }
  const report = evaluate(input);
  assert.equal(report.totals.candidate.usage, null);
  assert.equal(report.cases[0].runs.candidate.usage, null);
});
test('CLI emits parseable replay and errors on bad invocation', () => {
  const ok = spawnSync(process.execPath, ['scripts/context-evaluation.mjs', '--fixtures'], { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(JSON.parse(ok.stdout).mode, 'deterministic-replay');
  const bad = spawnSync(process.execPath, ['scripts/context-evaluation.mjs'], { encoding: 'utf8' });
  assert.notEqual(bad.status, 0);
  assert.match(bad.stderr, /usage:/);
});

test('opt-in Codex exec receipt reads turn usage without exposing event contents', async t => {
  const temporary = await mkdtemp(join(tmpdir(), 'agent-os-exec-receipt-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const path = join(temporary, 'receipt.jsonl');
  const read = async events => {
    await writeFile(path, '\uFEFF' + events.map(event => typeof event === 'string' ? event : JSON.stringify(event)).join('\r\n') + '\r\n');
    return spawnSync(process.execPath, ['scripts/context-evaluation.mjs', '--codex-exec-receipt', path], { encoding: 'utf8' });
  };
  const header = [
    { type: 'thread.started', thread_id: 'PRIVATE_EXAMPLE_THREAD' },
    { type: 'turn.started' },
    { type: 'item.completed', item: { type: 'agent_message', text: 'PRIVATE_EXAMPLE_TEXT' } },
  ];
  const complete = { type: 'turn.completed', usage: { input_tokens: 100, cached_input_tokens: 30, output_tokens: 7 } };
  const ok = await read([...header, complete]);
  assert.equal(ok.status, 0, ok.stderr);
  assert.doesNotMatch(ok.stdout + ok.stderr, /PRIVATE_EXAMPLE/);
  const usage = JSON.parse(ok.stdout);
  assert.deepEqual(usage, { uncachedInput: 70, cachedInput: 30, output: 7, reasoning: null });
  const input = fresh();
  input.cases[0].candidate.actors[0].usage = usage;
  assert.deepEqual(evaluate(input).cases[0].runs.candidate.usage, usage);
  const withReasoning = await read([...header, { ...complete, usage: { ...complete.usage, reasoning_output_tokens: 0 } }]);
  assert.equal(withReasoning.status, 0, withReasoning.stderr);
  assert.equal(JSON.parse(withReasoning.stdout).reasoning, 0);

  for (const events of [
    header,
    [complete],
    [...header, complete, ...header, complete],
    [...header, complete, { type: 'turn.failed' }],
    [...header, { type: 'error', message: 'PRIVATE_EXAMPLE_ERROR' }, complete],
    [...header, 'PRIVATE_EXAMPLE_BAD_JSON', complete],
    [...header, { ...complete, usage: { ...complete.usage, cached_input_tokens: 101 } }],
    [...header, { ...complete, usage: { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 } }],
  ]) {
    const invalid = await read(events);
    assert.equal(invalid.status, 1);
    assert.equal(invalid.stdout, '');
    assert.doesNotMatch(invalid.stderr, /PRIVATE_EXAMPLE/);
  }
});
