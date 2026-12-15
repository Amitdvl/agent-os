import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { query } from '../bootstrap/context/query.mjs';
import { workerStatus } from '../skills/orchestration/scripts/worker-status.mjs';

const command = { type: 'commandExecution', status: 'completed', exitCode: 7, output: 'PRIVATE' };
const snapshot = items => ({ thread: { id: 'worker', status: 'completed' }, turns: [{ id: 'turn', items, nextItemCursor: 'older' }] });

test('sparse command failure is located exactly and a changed snapshot restarts selection', async t => {
  const root = await mkdtemp(join(tmpdir(), 'worker-failure-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = 'worker.json';
  const save = items => writeFile(join(root, path), JSON.stringify(snapshot(items)));
  await save([{ ...command, id: 'late' }]);
  const initial = await query(root, 'worker', { path });
  assert.deepEqual(initial.status.firstFailure, { threadId: 'worker', turnId: 'turn', itemId: 'late', turnIndex: 0, itemIndex: 0, exitCode: 7 });
  assert.equal(initial.status.nextFailureOffset, null);
  assert.equal((await query(root, 'worker', { path, after: initial.cursor })).changed, false);
  await save([{ ...command, exitCode: 9 }, command]);
  const changed = await query(root, 'worker', { path, after: initial.cursor });
  assert.notEqual(changed.cursor, initial.cursor);
  assert.equal(changed.status.firstFailure.exitCode, 9);
  assert.equal(changed.status.nextFailureOffset, 1);
});

test('all late failures survive diagnostic and text limits with unambiguous wrapper coordinates', () => {
  const items = Array.from({ length: 300 }, () => ({ type: 'reasoning' }));
  for (let i = 0; i < 10; i++) items.push({ ...command, exitCode: i + 7, error: 'x'.repeat(20000) });
  const raw = { content: [{ type: 'image' }, { type: 'text', text: JSON.stringify(snapshot(items)) }] };
  let failureOffset = 0;
  for (let i = 0; i < 10; i++) {
    const result = workerStatus(raw, { failureOffset, maxChars: 1400 });
    assert.deepEqual(result.firstFailure, { threadId: 'worker', turnId: 'turn', blockIndex: 1, turnIndex: 0, itemIndex: 300 + i, exitCode: 7 + i, errorPresent: true });
    assert.equal(result.threads[0].itemPages[0].nextItemCursor, 'older');
    assert.ok(result.omitted.diagnostics > 0);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
    failureOffset = result.nextFailureOffset;
  }
  assert.equal(failureOffset, null);
  assert.throws(() => workerStatus(raw, { failureOffset: 10 }), RangeError);
});

test('missing exits stay unknown, signals remain distinct and oversized identities fail closed', () => {
  const page = { threadId: 'worker', turnId: 'turn', nextItemCursor: null, items: [
    { type: 'commandExecution', status: 'failed' }, { type: 'commandExecution', signal: 'SIGTERM' },
  ] };
  assert.equal(workerStatus(page).firstFailure.exitCode, null);
  assert.deepEqual(workerStatus(page, { failureOffset: 1 }).firstFailure,
    { threadId: 'worker', turnId: 'turn', itemIndex: 1, exitCode: null, signal: 'SIGTERM' });
  page.items[0].id = 'x'.repeat(6000);
  assert.throws(() => workerStatus(page), /Budget/);
});
