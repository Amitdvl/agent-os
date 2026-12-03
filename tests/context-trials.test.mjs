import assert from 'node:assert/strict';
import test from 'node:test';
import { evaluate, fixtures, providerUsage } from '../scripts/context-evaluation.mjs';
import { runTrials } from '../scripts/context-trials.mjs';

test('real local trials retain correct decisions and count drill-down work', async () => {
  const { report, traces, inputBytes } = await runTrials();
  assert.equal(report.mode, 'measured');
  assert.equal(report.totals.baseline.accepted, 4);
  assert.equal(report.totals.candidate.accepted, 4);
  assert.equal(report.totals.candidate.calls, report.totals.baseline.calls + 1);
  assert.equal(report.totals.candidate.rework, 1);
  assert.ok(inputBytes.records > 1000);
  for (const arm of ['baseline', 'candidate']) {
    assert.equal(traces.find(t => t.case === 'action' && t.arm === arm).rejectedWrong, true);
    assert.equal(traces.find(t => t.case === 'handoff' && t.arm === arm).inspectedLate, true);
    assert.ok(traces.find(t => t.case === 'code' && t.arm === arm).commands.includes('node-synthetic-test'));
  }
  assert.deepEqual(traces.find(t => t.case === 'handoff' && t.arm === 'candidate').commands, ['context-query', 'context-query']);
});
test('provider metadata normalizes cached and uncached tokens without double counting reasoning', () => {
  assert.deepEqual(providerUsage({ provider: 'codex', id: 'c1', usage: { input_tokens: 100, cached_input_tokens: 40, output_tokens: 30, reasoning_output_tokens: 12 } }), { uncachedInput: 60, cachedInput: 40, output: 30, reasoning: 12 });
  assert.deepEqual(providerUsage({ provider: 'claude', id: 'a1', usage: { input_tokens: 20, cache_read_input_tokens: 40, cache_creation_input_tokens: 10, output_tokens: 30 } }), { uncachedInput: 30, cachedInput: 40, output: 30, reasoning: null });
  assert.throws(() => providerUsage({ provider: 'codex', id: 'c1', usage: { input_tokens: 3, cached_input_tokens: 4, output_tokens: 1 } }));
});
test('paired models and effort must match and duplicated provider deltas fail', () => {
  const input = structuredClone(fixtures());
  for (const arm of ['baseline', 'candidate']) {
    const actor = input.cases[0][arm].actors[0];
    delete actor.usage;
    actor.model = 'model-a'; actor.effort = 'high';
    actor.providerRecords = [{ provider: 'claude', id: 'record-one', usage: { input_tokens: 20, cache_read_input_tokens: 40, cache_creation_input_tokens: 10, output_tokens: 30 } }];
  }
  const report = evaluate(input);
  assert.equal(report.cases[0].runs.baseline.reasoningActors, 0);
  assert.equal(report.cases[0].runs.baseline.usage.uncachedInput, 30);
  const wrong = structuredClone(input); wrong.cases[0].candidate.actors[0].effort = 'low';
  assert.throws(() => evaluate(wrong), /unmatched actor/);
  const duplicate = structuredClone(input); duplicate.cases[0].baseline.actors[1].providerRecords = duplicate.cases[0].baseline.actors[0].providerRecords; duplicate.cases[0].baseline.actors[1].model = 'model-a'; duplicate.cases[0].baseline.actors[1].effort = 'high'; duplicate.cases[0].candidate.actors[1].model = 'model-a'; duplicate.cases[0].candidate.actors[1].effort = 'high';
  assert.throws(() => evaluate(duplicate), /duplicate provider record/);
});
