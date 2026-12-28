import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireOwnerRoute, workerStatus } from '../skills/orchestration/scripts/worker-status.mjs';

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

function itemPages() {
  return {
    recent: { thread: { id: 'fixture', status: 'idle' }, page: { hasMore: false }, turns: [
      { id: 't', status: 'completed', items: [{ id: 'new', type: 'agentMessage', text: 'ready' }], nextItemCursor: 'OLDER_ITEMS_PENDING' },
    ] },
    older: { threadId: 'fixture', turnId: 't', items: [{ id: 'old', type: 'commandExecution', status: 'failed', exitCode: 17 }], nextItemCursor: null },
  };
}

test('current item pages preserve exact cursors and distinguish older-page failures from the recent status', () => {
  const { recent, older } = itemPages();
  const initial = workerStatus(recent);
  assert.deepEqual(initial.threads[0].itemPages, [{ turnId: 't', continuation: false, items: 1, nextItemCursor: 'OLDER_ITEMS_PENDING' }]);
  assert.equal(initial.threads[0].page.hasMore, false, 'turn pagination and item pagination remain independent');
  assert.equal(initial.coverage.uninspectedHistory, true);
  assert.equal(initial.coverage.countsScope, 'provided-items');
  assert.equal(initial.counts.failedStatuses, 0);
  const direct = workerStatus(older, { expectedThreadId: 'fixture', expectedTurnId: 't' });
  const wrapped = workerStatus({ content: [{ type: 'text', text: JSON.stringify(older) }] });
  for (const result of [direct, wrapped]) {
    assert.equal(result.counts.items, 1);
    assert.equal(result.counts.failedStatuses, 1);
    assert.equal(result.counts.nonzeroExitCodes, 1);
    assert.equal(result.threads[0].itemPages[0].nextItemCursor, null);
    assert.equal(result.coverage.uninspectedHistory, true, 'a terminal older page still excludes the newer page');
    assert.equal(result.threads[0].status.latestTurn, undefined, 'a historical item page must not report latest-turn status');
  }
  const both = workerStatus({ content: [recent, older].map(value => ({ type: 'text', text: JSON.stringify(value) })) });
  assert.equal(both.counts.items, 2);
  assert.equal(both.counts.nonzeroExitCodes, 1);
});

test('multiple turn item cursors never replace the turn cursor, and legacy coverage remains unknown', () => {
  const { recent } = itemPages();
  recent.page = { hasMore: true, nextCursor: 'OLDER_TURNS' };
  recent.turns.push({ id: 'second', items: [], nextItemCursor: 'SECOND_TURN_ITEMS' });
  const result = workerStatus(recent);
  assert.equal(result.threads[0].page.nextCursor, 'OLDER_TURNS');
  assert.deepEqual(result.threads[0].itemPages.map(page => [page.turnId, page.nextItemCursor]), [['t', 'OLDER_ITEMS_PENDING'], ['second', 'SECOND_TURN_ITEMS']]);
  assert.equal(workerStatus(fixture()).coverage.historyUnknown, true);
  const completePage = itemPages().recent;
  completePage.turns[0].nextItemCursor = null;
  assert.equal(workerStatus(completePage).coverage.uninspectedHistory, false);
});

test('malformed, overlapping, duplicate and wrong-target item pages fail closed without clipping cursors', () => {
  const { recent, older } = itemPages();
  for (const change of [value => delete value.threadId, value => value.turnId = '', value => delete value.nextItemCursor,
    value => value.nextItemCursor = '', value => value.nextItemCursor = 7, value => value.turns = []]) {
    const bad = structuredClone(older); change(bad);
    assert.throws(() => workerStatus(bad), TypeError);
  }
  assert.throws(() => workerStatus(older, { expectedThreadId: 'wrong' }), /identity/);
  assert.throws(() => workerStatus(older, { expectedTurnId: 'wrong' }), /identity/);
  const wrap = values => ({ content: values.map(value => ({ type: 'text', text: JSON.stringify(value) })) });
  assert.throws(() => workerStatus(wrap([older, older])), /Duplicate/);
  const overlap = structuredClone(older); overlap.items[0].id = 'new';
  assert.throws(() => workerStatus(wrap([recent, overlap])), /Overlapping/);
  recent.turns[0].nextItemCursor = 'EXACT'.repeat(2000);
  assert.throws(() => workerStatus(recent), /Budget/);
  assert.throws(() => workerStatus(older, { maxChars: 20 }), /Budget/);
});

test('ordinary worker CLI accepts the older failed command and verifies its requested identity', () => {
  const { older } = itemPages();
  const input = JSON.stringify(older);
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args, '-'], { input, encoding: 'utf8' });
  const result = run('--thread-id', 'fixture', '--turn-id', 't');
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).counts.nonzeroExitCodes, 1);
  assert.equal(run('--thread-id', 'other').status, 1);
  assert.equal(run('--turn-id', 'other').status, 1);
  assert.equal(run('--turn-id', 't', '--turn-id', 'other').status, 1);
});

test('an absent requested turn and unknown mixed wrapper blocks cannot establish inspected history', () => {
  const empty = { thread: { id: 'fixture' }, page: { hasMore: false }, turns: [] };
  assert.throws(() => workerStatus(empty, { expectedTurnId: 't' }), /unavailable/);
  assert.throws(() => workerStatus({ content: [{ type: 'text', text: JSON.stringify(empty) }] }, { expectedThreadId: 'fixture', expectedTurnId: 't' }), /unavailable/);
  const recent = itemPages().recent;
  recent.turns[0].nextItemCursor = null;
  for (const block of [{ type: 'text', text: 'unparsed' }, { type: 'image', data: 'DO-NOT-READ' }, { type: 'text', text: JSON.stringify({ unrelated: true }) }]) {
    const wrapped = { content: [{ type: 'text', text: JSON.stringify(recent) }, block] };
    const result = workerStatus(wrapped, { expectedThreadId: 'fixture', expectedTurnId: 't' });
    assert.equal(result.coverage.historyUnknown, true);
    assert.equal(result.counts.items, 1);
    assert.equal(JSON.stringify(result).includes('DO-NOT-READ'), false);
  }
  const other = structuredClone(recent); other.thread.id = 'other';
  assert.throws(() => workerStatus({ content: [recent, other].map(value => ({ type: 'text', text: JSON.stringify(value) })) }, { expectedThreadId: 'fixture' }), /identity/);
});

test('important system authorship stays Astra-only on every instruction route', async () => {
  // Compare portable rules, launch templates and both goal skill variants.
  const paths = ['docs/host-contracts.md', 'policies/orchestration.md', 'templates/instructions/compact-coordination.md',
    'templates/instructions/windows-suite.md', 'templates/instructions/cloud-start.md',
    'skills/orchestration/SKILL.md', 'skills/orchestration/references/coordination.md',
    'skills/goal-prompt/SKILL.md', 'templates/host-contracts/windows/skills/goal-prompt/SKILL.md',
    'skills/goal-supervisor/SKILL.md', 'manifest/policies.json'];
  for (const path of paths) {
    const body = await readFile(new URL('../' + path, import.meta.url), 'utf8');
    assert.match(body, /Only GPT-6\.3 Astra \(`?gpt-6\.3-astra`?\) may design or code important systems/, path);
    assert.match(body, /Recheck pending and active assignments/, path);
    assert.doesNotMatch(body, /all Mikmak work (?:uses|use)|for all Mikmak work, use/i, path);
  }
  const coordination = await readFile(new URL('../skills/orchestration/references/communication.md', import.meta.url), 'utf8');
  for (const contract of ['single-use producer grant', 'On a genuine independent RETURN',
    'On PASS', 'Never retry an uncertain send', 'automatic continuation', 'no useful-time credit']) {
    assert.ok(coordination.includes(contract), contract);
  }
});

test('routing acquires the initial turn directly even when an older page has the same page flags', async () => {
  // Bind an old assignment and prove the reader sees no continuation argument.
  const options = { route: 'game-return', expectedThreadId: 'producer', expectedTurnId: 'older', effort: 'high' };
  const calls = [];
  async function readThread(request) {
    // Model a provider returning an older matching turn only for a cursor request.
    calls.push(request);
    const id = request.cursor ? 'older' : 'latest';
    return { page: { order: 'newest_first', limit: 1, hasMore: true, nextCursor: 'more' },
      thread: { id: 'producer', status: { type: 'idle' }, model: 'gpt-6.1-sol', reasoningEffort: 'high' },
      turns: [{ id, status: 'completed', startedAt: 100, completedAt: 102, durationMs: 1465 }] };
  }
  await assert.rejects(acquireOwnerRoute(readThread, options), /single current/);
  assert.deepEqual(calls, [{ threadId: 'producer', includeTurns: true, turnLimit: 1,
    itemLimit: 1, maxOutputCharsPerItem: 0 }]);
  const result = await acquireOwnerRoute(readThread, { ...options, expectedTurnId: 'latest' });
  assert.equal(result.action, 'check-conditional-grant');
  assert.equal(result.independentlyAttestsFreshness, false);
  assert.equal(result.authorizesDispatch, false);
});

test('owner routing binds the current turn, preserves the game assignment and never grants dispatch', () => {
  // Exercise the public stdin contract without passing a task transcript back to the caller.
  function check(route, model, state, expected, changes = {}) {
    // Vary one observed fact or option and require the original exit status.
    const args = [CLI, '--route', route, '--thread-id', 'producer', '--turn-id', 'current',
      '--effort', 'high', '-'];
    const now = Date.now();
    const response = {
      page: { order: 'newest_first', limit: 1 },
      thread: { id: 'producer', model, reasoningEffort: 'high',
        status: state === 'inProgress' ? { type: 'active', activeFlags: [] } : { type: 'idle' },
        ...changes.thread },
      turns: [{ id: 'current', status: state, startedAt: 200,
        completedAt: state === 'inProgress' ? null : 205, durationMs: state === 'inProgress' ? null : 5000,
        items: [{ text: 'PRIVATE_SENTINEL' }], ...changes.turn }],
      ...changes.page
    };
    const input = JSON.stringify(changes.bare ? response : {
      request: { threadId: 'producer', includeTurns: true, turnLimit: 1,
        itemLimit: 1, maxOutputCharsPerItem: 0, ...changes.request },
      startedAtMs: now, receivedAtMs: now, response, ...changes.timing });
    const result = spawnSync(process.execPath, args, { input, encoding: 'utf8', timeout: 10000 });
    assert.doesNotMatch(result.stdout + result.stderr, /PRIVATE_SENTINEL/);
    if (expected === 'invalid') {
      assert.equal(result.status, 1);
      assert.equal(result.stdout, '');
      return;
    }
    assert.equal(result.status, expected.startsWith('hold-') ? 2 : 0, result.stderr);
    const decision = JSON.parse(result.stdout);
    assert.equal(decision.action, expected);
    assert.equal(decision.authorizesDispatch, false);
    assert.equal(decision.independentlyAttestsFreshness, false);
  }
  const astra = 'gpt-6.3-astra', sol = 'gpt-6.1-sol';
  check('system-author', astra, 'inProgress', 'settings-match');
  check('system-author', astra, 'inProgress', 'hold-lifecycle', { turn: { completedAt: 205, durationMs: 5000 } });
  check('system-author', astra, 'inProgress', 'hold-lifecycle', { turn: { durationMs: 0 } });
  check('system-author', astra, 'inProgress', 'hold-lifecycle', { turn: { startedAt: null } });
  check('system-author', sol, 'inProgress', 'hold-settings');
  check('system-author', astra, 'inProgress', 'hold-settings', { thread: { reasoningEffort: 'medium' } });
  check('system-author', undefined, 'inProgress', 'hold-settings');
  check('system-author', astra, 'completed', 'hold-lifecycle');
  check('game-return', astra, 'inProgress', 'hold-settings');
  check('game-return', sol, 'inProgress', 'queue-for-active-owner');
  check('game-return', sol, 'completed', 'check-conditional-grant');
  check('game-return', sol, 'completed', 'hold-lifecycle', { turn: { completedAt: 198 } });
  check('game-return', sol, 'completed', 'hold-lifecycle', { turn: { durationMs: 6000 } });
  check('game-return', sol, 'completed', 'hold-lifecycle', { turn: { durationMs: -1 } });
  check('game-return', sol, 'completed', 'hold-lifecycle', { turn: { completedAt: null } });
  check('game-return', sol, 'completed', 'hold-lifecycle', { turn: { startedAt: true } });
  check('game-return', sol, 'completed', 'invalid', { bare: true });
  check('game-return', sol, 'completed', 'invalid', { request: { cursor: 'previous' },
    page: { page: { order: 'newest_first', limit: 1, hasMore: true } } });
  check('game-return', sol, 'completed', 'invalid', { request: { itemCursor: 'older' } });
  check('game-return', sol, 'completed', 'invalid', { request: { threadId: 'other' } });
  check('game-return', sol, 'completed', 'invalid', { timing: { startedAtMs: Date.now() - 31000 } });
  check('game-return', sol, 'completed', 'invalid', { timing: { receivedAtMs: 1 } });
  check('game-return', sol, 'completed', 'invalid', { timing: { receivedAtMs: Date.now() + 60000 } });
  check('game-return', sol, 'failed', 'hold-lifecycle');
  check('game-return', sol, 'completed', 'hold-lifecycle', { thread: { status: { type: 'active' } } });
  check('game-return', sol, 'inProgress', 'hold-lifecycle', { thread: { status: { type: 'active', activeFlags: ['waiting'] } } });
  check('game-return', sol, 'completed', 'invalid', { turn: { id: 'superseded' } });
  check('game-return', sol, 'completed', 'invalid', { thread: { id: 'other' } });
  check('game-return', sol, 'completed', 'invalid', { turn: { error: { message: 'failed' } } });
  check('game-return', sol, 'completed', 'invalid', { page: { page: { order: 'oldest_first', limit: 2 } } });
});
