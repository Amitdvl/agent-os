import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const root = fileURLToPath(new URL('../', import.meta.url));
const catalog = JSON.parse(await readFile(join(root, 'manifest/workflow-templates.json'), 'utf8'));
const template = catalog.templates.find(row => row.id === 'autonomous-delivery');
const runtime = version => join(root, template.versions.find(row => row.version === version).root, 'worker_slots.py');

function run(scenario, version = template.latest) {
  // Exercise the complete controller function through a no-launch Python fixture.
  const child = spawnSync(process.platform === 'win32' ? 'python' : 'python3',
    ['-I', '-B', join(root, 'tests/fixtures/worker-postflight.py'), runtime(version), scenario],
    { encoding: 'utf8', timeout: 15000, windowsHide: true });
  assert.equal(child.error, undefined, child.error?.message);
  assert.equal(child.status, 0, child.stderr);
  return JSON.parse(child.stdout);
}

function protectedEvents(result) {
  // Select every stream/source/controller/runtime body observation from the trace.
  return result.events.filter(value => !['tracking', 'witness'].includes(value));
}

for (const scenario of ['survivor', 'survivor-child7', 'query-error', 'query-error-child7',
  'missing-controller', 'malformed-count']) {
  test(`postflight refuses ${scenario} before all body observations`, () => {
    const result = run(scenario);
    assert.deepEqual(protectedEvents(result), []);
    assert.equal(result.receipt.state, 'inspect');
    assert.equal(result.queued, 'inspect');
    assert.equal(result.launches, 1, 'A consumed caller stays consumed after refusal');
    assert.equal(result.code, scenario.endsWith('child7') ? 7 : 2);
    assert.equal(result.receipt.childExit, scenario.endsWith('child7') ? 7 : 0);
    assert.equal(Object.hasOwn(result.receipt, 'streams'), false);
    assert.equal(result.raw['stdout.log'], 'complete original stdout\n');
    assert.equal(result.raw['stderr.log'], 'complete original stderr\n');
    assert.equal(result.public.state, 'inspect');
  });
}

for (const scenario of ['success', 'failed-child7']) {
  test(`known retirement preserves ${scenario} source, runtime and stream checks`, () => {
    const result = run(scenario);
    assert.deepEqual(result.events, ['tracking', 'witness', 'stream:stdout.log',
      'stream:stderr.log', 'source', 'controller', 'runtime', 'tracking', 'witness']);
    assert.equal(result.receipt.state, scenario === 'success' ? 'finished' : 'failed');
    assert.equal(result.code, scenario === 'success' ? 0 : 7);
    assert.equal(result.receipt.remainingChildren, 0);
    assert.deepEqual(Object.keys(result.receipt.streams), ['stdout.log', 'stderr.log']);
  });
}

test('dead witness prevents postflight body observations', () => {
  const result = run('witness-failed');
  assert.deepEqual(protectedEvents(result), []);
  assert.equal(result.queued, 'inspect');
});

test('a later survivor preserves the original final tracking refusal', () => {
  const result = run('late-survivor');
  assert.equal(result.receipt.remainingChildren, 1);
  assert.equal(result.queued, 'inspect');
  assert.equal(result.events.filter(value => value === 'tracking').length, 2);
});

test('a failed final query removes the earlier zero rather than reporting it as current', () => {
  const result = run('late-query-error');
  assert.equal(result.queued, 'inspect');
  assert.equal(Object.hasOwn(result.receipt, 'remainingChildren'), false);
  assert.match(result.receipt.error, /Later tracking query/);
});

test('a stream failure keeps the consumed occurrence and skips postflight reads', () => {
  const result = run('stream-failed');
  assert.equal(result.queued, 'inspect');
  assert.equal(result.launches, 1);
  assert.deepEqual(protectedEvents(result), []);
  assert.equal(Object.hasOwn(result.receipt, 'childExit'), false);
  assert.match(result.receipt.error, /Output stream failure/);
});

test('source drift and child timeout still retain inspection custody', () => {
  const drift = run('source-drift');
  assert.equal(drift.queued, 'inspect');
  assert.match(drift.receipt.error, /Checkout changed/);
  assert.equal(protectedEvents(drift).includes('controller'), false);
  const timeout = run('timeout');
  assert.equal(timeout.queued, 'inspect');
  assert.deepEqual(protectedEvents(timeout), []);
  assert.equal(Object.hasOwn(timeout.receipt, 'childExit'), false);
});

test('the retained original version demonstrates premature body observations', () => {
  const original = run('query-error', '2.3.0');
  assert.deepEqual(protectedEvents(original), ['stream:stdout.log', 'stream:stderr.log',
    'source', 'controller', 'runtime']);
  assert.equal(original.queued, 'inspect');
});
