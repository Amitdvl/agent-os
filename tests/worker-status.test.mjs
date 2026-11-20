import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { workerStatus } from '../skills/orchestration/scripts/worker-status.mjs';

const CLI = fileURLToPath(new URL('../skills/orchestration/scripts/worker-status.mjs', import.meta.url));
const size = value => JSON.stringify(value).length + 1;
function fixture(items = []) {
  return {
    schemaVersion: 1,
    thread: { id: 'thread-exact', hostId: 'host-exact', kind: 'codex', title: 'Worker', status: { type: 'active', activeFlags: [] } },
    page: { order: 'newest_first', nextCursor: '{"turn":"cursor-exact"}', hasMore: true },
    turns: [{ id: 'turn-exact', status: 'inProgress', error: null, items }],
  };
}

test('giant single turn counts history without echoing command arguments, outputs, or reasoning', t => {
  const marker = 'NEVER-ECHO-RAW-PAYLOAD';
  const items = [];
  for (let index = 0; index < 1500; index++) {
    items.push({ id: `cmd-${index}`, type: 'commandExecution', command: marker.repeat(30), status: 'completed', exitCode: 0 });
    items.push({ id: `tool-${index}`, type: 'mcpToolCall', arguments: { private: marker.repeat(30) }, status: 'completed' });
    items.push({ id: `reason-${index}`, type: 'reasoning', summary: [marker.repeat(30)] });
    items.push({ id: `msg-${index}`, type: 'agentMessage', text: `Progress ${index}`, phase: 'commentary' });
  }
  const raw = fixture(items); // Models includeOutputs:false: command/argument previews remain.
  const projected = workerStatus(raw);
  assert.equal(projected.counts.items, 6000);
  assert.equal(projected.counts.commands, 1500);
  assert.equal(projected.counts.tools, 1500);
  assert.equal(projected.counts.reasoning, 1500);
  assert.equal(projected.omitted.messages, 1497);
  assert.deepEqual(projected.latestMessages.map(message => message.text), ['Progress 1499', 'Progress 1498', 'Progress 1497']);
  assert.equal(JSON.stringify(projected).includes(marker), false);
  assert.ok(size(projected) <= 6000);
  t.diagnostic(`Giant fixture: ${size(raw)} -> ${size(projected)} UTF-16 code units including newline.`);
});

test('MCP wrapper preserves exact identity/cursor and reports failures from all blocks', () => {
  const raw = fixture([{ id: 'failed-command', type: 'commandExecution', status: 'failed', error: { message: 'Build failed', nested: { output: 'DO-NOT-ECHO' } } }]);
  raw.turns[0].status = 'failed';
  raw.turns[0].error = { message: 'Worker stopped' };
  const wrapped = { isError: true, content: [
    { type: 'text', text: JSON.stringify(raw) },
    { type: 'text', text: JSON.stringify({ status: 'failed', error: 'Remote failure' }) },
    { type: 'text', text: 'Non-JSON failure details deliberately omitted' },
    { type: 'image', data: 'DO-NOT-ECHO' },
  ] };
  const projected = workerStatus(wrapped);
  assert.deepEqual(projected.threads[0].identity, { id: 'thread-exact', hostId: 'host-exact', kind: 'codex', title: 'Worker' });
  assert.equal(projected.threads[0].page.nextCursor, raw.page.nextCursor);
  assert.equal(projected.threads[0].page.hasMore, true);
  assert.equal(projected.wrapper.isError, true);
  assert.equal(projected.wrapper.unparsedTextBlocks, 1);
  assert.equal(projected.wrapper.nonTextBlocks, 1);
  assert.equal(projected.counts.failedStatuses, 3);
  assert.equal(projected.counts.errors, 3);
  assert.ok(projected.diagnostics.some(diagnostic => diagnostic.error === 'Remote failure'));
  assert.equal(JSON.stringify(projected).includes('DO-NOT-ECHO'), false);
});

test('multiple JSON payloads retain every thread and cursor instead of selecting one block', () => {
  const first = fixture();
  const second = fixture();
  second.thread.id = 'second-thread';
  second.page.nextCursor = 'second-cursor';
  const result = workerStatus({ content: [first, second].map(value => ({ type: 'text', text: JSON.stringify(value) })) });
  assert.equal(result.threads.length, 2);
  assert.deepEqual(result.threads.map(entry => entry.page.nextCursor), [first.page.nextCursor, second.page.nextCursor]);
});

test('identity titles remain verbatim or are omitted whole, never rewritten', () => {
  const raw = fixture();
  raw.thread.title = '  Exact\nsource title  ';
  assert.equal(workerStatus(raw).threads[0].identity.title, raw.thread.title);
  raw.thread.title = 'Long title '.repeat(20);
  const result = workerStatus(raw);
  assert.equal(Object.hasOwn(result.threads[0].identity, 'title'), false);
  assert.equal(result.omitted.identityTitles, 1);
  assert.equal(result.threads[0].identity.id, raw.thread.id);
});

test('wrapper-only failure and non-failing metadata status stay visible without a history', () => {
  const result = workerStatus({ isError: true, content: [
    { type: 'text', text: JSON.stringify({ status: 'waiting', error: null }) },
    { type: 'text', text: 'opaque failure detail', error: { message: 'Transport failed' } },
  ] });
  assert.equal(result.wrapper.isError, true);
  assert.equal(result.threads.length, 0);
  assert.ok(result.diagnostics.some(item => item.status === 'waiting'));
  assert.ok(result.diagnostics.some(item => item.error === 'Transport failed'));
  assert.equal(result.wrapper.unparsedTextBlocks, 1);
});

test('total serialized budget includes escaped characters and newline; omission is explicit', () => {
  const items = Array.from({ length: 30 }, (_, index) => ({ id: `id-${index}`, type: 'agentMessage', text: '"\\\n'.repeat(1500), error: '"\\'.repeat(200), status: 'failed' }));
  for (const budget of [1300, 1800, 2400, 6000]) {
    const projected = workerStatus(fixture(items), { maxChars: budget, maxMessages: 20 });
    assert.ok(size(projected) <= budget, `${size(projected)} exceeds ${budget}`);
    assert.equal(projected.counts.failedStatuses, 30);
    assert.equal(projected.counts.errors, 30);
    assert.equal(projected.omitted.messages + projected.latestMessages.length, 30);
    assert.equal(projected.omitted.diagnostics + projected.diagnostics.length, 30);
    assert.ok(projected.omitted.truncatedTexts > 0);
    assert.equal(projected.threads[0].page.nextCursor, '{"turn":"cursor-exact"}');
  }
});

test('oversized identifiers and too-small budgets are rejected rather than clipped', () => {
  const raw = fixture();
  raw.page.nextCursor = 'cursor'.repeat(2000);
  assert.throws(() => workerStatus(raw), /Budget/);
  assert.throws(() => workerStatus(fixture(), { maxChars: 20 }), /Budget/);
  raw.page.nextCursor = 'exact';
  raw.thread.id = 'identity'.repeat(2000);
  assert.throws(() => workerStatus(raw), /Budget/);
});

test('statuses and claims never infer acceptance or completion', () => {
  const raw = fixture([{ id: 'claim', type: 'agentMessage', text: 'Done, all tests passed.' }, { id: 'activity', type: 'subAgentActivity', kind: 'completed', agentThreadId: 'other' }]);
  raw.turns[0].status = 'completed';
  const result = workerStatus(raw);
  assert.equal(result.threads[0].status.thread, 'active');
  assert.equal(result.threads[0].status.latestTurn, 'completed');
  assert.match(result.notice, /not acceptance evidence/);
  assert.equal(Object.hasOwn(result, 'accepted'), false);
  assert.equal(Object.hasOwn(result, 'done'), false);
  assert.equal(result.counts.other, 1);
});

test('nonzero command exits are visible even when execution status says completed', () => {
  const result = workerStatus(fixture([{ id: 'bad-exit', type: 'commandExecution', status: 'completed', exitCode: 2, aggregatedOutput: 'RAW-LOG' }]));
  assert.equal(result.counts.nonzeroExitCodes, 1);
  assert.equal(result.diagnostics[0].status, 'completed');
  assert.equal(result.diagnostics[0].exitCode, 2);
  assert.equal(JSON.stringify(result).includes('RAW-LOG'), false);
});

test('projection leaves frozen input unchanged and never traverses nested payloads', () => {
  const tool = Object.freeze({ type: 'mcpToolCall', get arguments() { throw new Error('arguments accessed'); }, get result() { throw new Error('result accessed'); } });
  const reasoning = Object.freeze({ type: 'reasoning', get summary() { throw new Error('reasoning accessed'); } });
  const raw = fixture(Object.freeze([tool, reasoning]));
  Object.freeze(raw.thread.status.activeFlags);
  Object.freeze(raw.thread.status);
  Object.freeze(raw.thread);
  Object.freeze(raw.page);
  Object.freeze(raw.turns[0]);
  Object.freeze(raw.turns);
  Object.freeze(raw);
  const result = workerStatus(raw);
  assert.equal(result.counts.tools, 1);
  assert.equal(result.counts.reasoning, 1);
});

test('malformed envelopes, turns, options, and pagination fail closed', () => {
  for (const raw of [null, [], {}, { content: [{ type: 'text', text: '{broken' }] }, { ...fixture(), turns: [null] }, { ...fixture(), turns: [{ items: [null] }] }]) {
    assert.throws(() => workerStatus(raw), TypeError);
  }
  const raw = fixture();
  raw.page.hasMore = 'yes';
  assert.throws(() => workerStatus(raw), /hasMore/);
  for (const options of [{ maxChars: Infinity }, { maxChars: 0 }, { maxMessages: -1 }, { maxMessages: 21 }]) assert.throws(() => workerStatus(fixture(), options), RangeError);
});

test('newest messages work for oldest-first pages, with explicitly counted omissions', () => {
  const raw = fixture();
  raw.page.order = 'oldest_first';
  raw.turns = ['old', 'new'].map(id => ({ id, status: 'completed', items: [{ type: 'agentMessage', text: id }] }));
  const result = workerStatus(raw, { maxMessages: 1 });
  assert.equal(result.latestMessages[0].text, 'new');
  assert.equal(result.omitted.messages, 1);
});

test('CLI accepts exact file/stdin, does not change file, and emits no raw malformed input', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'worker-status-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'input.json');
  const raw = JSON.stringify(fixture([{ type: 'agentMessage', text: 'Recent progress' }]));
  await writeFile(path, raw);
  const file = spawnSync(process.execPath, [CLI, '--max-chars', '1300', path], { encoding: 'utf8' });
  const stdin = spawnSync(process.execPath, [CLI, '--max-messages', '0', '-'], { input: raw, encoding: 'utf8' });
  assert.equal(file.status, 0, file.stderr);
  assert.equal(stdin.status, 0, stdin.stderr);
  assert.ok(file.stdout.length <= 1300);
  assert.equal(JSON.parse(file.stdout).latestMessages[0].text, 'Recent progress');
  assert.equal(JSON.parse(stdin.stdout).omitted.messages, 1);
  assert.equal(await readFile(path, 'utf8'), raw);
  const bad = spawnSync(process.execPath, [CLI, '-'], { input: 'PRIVATE-BROKEN-JSON', encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.equal(bad.stdout, '');
  assert.equal(bad.stderr.includes('PRIVATE-BROKEN-JSON'), false);
});

test('pure export imports in an execution layer without a process global', () => {
  const code = `globalThis.process = undefined; const {workerStatus} = await import(${JSON.stringify(new URL('../skills/orchestration/scripts/worker-status.mjs', import.meta.url).href)}); console.log(typeof workerStatus);`;
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout.trim(), 'function');
});
