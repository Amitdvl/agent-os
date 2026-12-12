import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { evaluate } from '../scripts/context-evaluation.mjs';
import { runGuideTrials } from '../scripts/guide-trials.mjs';

const script = fileURLToPath(new URL('../scripts/guide-trials.mjs', import.meta.url));

test('guide evidence replays three complete matched rounds with every follow-up charged', () => {
  const result = spawnSync(process.execPath, [script, '--evidence'], { encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr || result.stdout.slice(-1000));
  const evidence = JSON.parse(result.stdout);
  const { summary, cases } = evidence;
  assert.equal(summary.passed, true);
  assert.deepEqual(summary.accepted, { baseline: 21, candidate: 21 });
  const { totals } = evaluate(evidence);
  assert.equal(totals.baseline.calls, 21);
  assert.equal(totals.candidate.calls, 45);
  assert.equal(totals.candidate.usage, null);
  assert.equal(summary.aggregate.candidate, totals.candidate.visibleBytes);
  assert.equal(summary.aggregate.baseline, 21 * summary.startup.baseline);
  assert.ok(summary.startup.candidate * 2 <= summary.startup.baseline);
  assert.ok(summary.aggregate.candidate * 5 <= summary.aggregate.baseline * 4);
  for (const row of cases) {
    const { candidate, routes } = row;
    assert.equal(candidate.bytes.length, 1 + routes.length);
    assert.equal(candidate.bytes.reduce((sum, value) => sum + value), candidate.actors[0].visibleBytes);
    assert.equal(row.baseline.hashes[0], row.state);
  }
  assert.doesNotMatch(result.stdout, /# Focus Protection|# Core Agent Policy/);
});

test('even a single lost safeguard rejects the run despite meeting both byte targets', () => {
  let first = true;
  // Cache the real CLI output for fault injection, never for measurement.
  const cache = new Map();
  function fetch(topic) {
    if (!cache.has(topic)) {
      const cli = fileURLToPath(new URL('../bootstrap/cli.mjs', import.meta.url));
      const args = topic ? ['--topic', topic] : ['--brief'];
      const result = spawnSync(process.execPath, [cli, 'guide', ...args], { encoding: 'utf8', windowsHide: true });
      assert.equal(result.status, 0, result.stderr);
      cache.set(topic, result.stdout);
    }
    return cache.get(topic);
  }
  const fault = runGuideTrials(topic => {
    const text = fetch(topic);
    if (!first) return text;
    first = false;
    return text.replace('Never request secrets in chat', 'omitted');
  });
  assert.equal(fault.summary.passed, false);
  assert.equal(fault.summary.accepted.candidate, 20);
  assert.deepEqual(fault.summary.failures, ['routine-1 candidate missing: Secrets']);
  assert.equal(evaluate(fault).totals.candidate.accepted, 20);

  // Even the coding case, which retrieves full publication instructions,
  // must fail if the startup cue goes missing.
  const hidden = runGuideTrials(topic => topic ? fetch(topic) : fetch(topic).replace('no-push', 'omitted'));
  assert.equal(hidden.summary.accepted.candidate, 0);
  assert.ok(hidden.summary.failures.includes('coding-1 candidate missing: implementation cue /no-push/'));

  const padded = runGuideTrials(topic => fetch(topic) + (topic ? '🌍'.repeat(10000) : ''));
  assert.equal(padded.summary.accepted.candidate, 21);
  assert.equal(padded.summary.passed, false);
  assert.deepEqual(padded.summary.failures, ['Aggregate reduction including follow-ups below 20%']);
  assert.equal(padded.cases[1].candidate.bytes[1], Buffer.byteLength(fetch('implementation')) + 40000);

  const startup = runGuideTrials(topic => fetch(topic) + (topic ? '' : ' '.repeat(21000)));
  assert.equal(startup.summary.passed, false);
  assert.ok(startup.summary.failures.includes('Startup reduction below 50%'));
});
