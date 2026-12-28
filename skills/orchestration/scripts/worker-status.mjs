#!/usr/bin/env node
/**
 * Read-only read_thread projection. The compact JSON plus one newline is at most
 * maxChars UTF-16 code units (default 6000); this is not a byte/token guarantee.
 * Exact thread/host IDs and paging cursors are never shortened. Insufficient
 * budgets throw. Optional messages/diagnostics are omitted whole to fit.
 * Only the documented envelope, turn, and item fields are inspected. Nested tool
 * data, arguments, outputs, reasoning, file changes, and histories are not read.
 * CLI: node worker-status.mjs [--max-chars N] [--max-messages N] [--thread-id ID] [--turn-id ID] [--failure-offset N] FILE|-
 */
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (value, key) => Object.hasOwn(value, key);
const failing = value => /^(failed|failure|error|cancelled|canceled|interrupted|aborted)$/i.test(value ?? '');
const statusText = value => typeof value === 'string' ? value : object(value) && typeof value.type === 'string' ? value.type : undefined;
const length = value => JSON.stringify(value).length + 1;
const hasError = value => value.error !== undefined && value.error !== null && value.error !== false;
const badExit = value => value.type === 'commandExecution' && Number.isInteger(value.exitCode) && value.exitCode !== 0;
const signaled = value => value.type === 'commandExecution' && typeof value.signal === 'string' && /^SIG[A-Z0-9_]{1,30}$/.test(value.signal);

function boundedText(value, limit) {
  if (typeof value !== 'string') return undefined;
  // Bound before normalizing, including single-line messages with huge tails.
  const prefix = value.slice(0, limit);
  const text = prefix.replace(/\s+/g, ' ').trim();
  return { text, truncated: value.length > limit };
}

function identifier(target, key, value) {
  if (value === undefined || value === null) return;
  if (typeof value !== 'string') throw new TypeError(`Invalid ${key}: expected a string.`);
  target[key] = value;
}

/** Return bounded triage data, never an acceptance or completion decision. */
export function workerStatus(result, options = {}) {
  const { maxChars = 6000, maxMessages = 3, expectedThreadId, expectedTurnId, failureOffset = 0 } = options;
  if (!Number.isSafeInteger(failureOffset) || failureOffset < 0) throw new RangeError('Invalid failure offset.');
  let failures = 0;
  if (!Number.isSafeInteger(maxChars) || maxChars < 1) throw new RangeError('maxChars must be a positive safe integer.');
  if (!Number.isSafeInteger(maxMessages) || maxMessages < 0 || maxMessages > 20) throw new RangeError('maxMessages must be an integer from 0 to 20.');
  if (!object(result)) throw new TypeError('Expected a read_thread object or MCP response.');
  for (const value of [expectedThreadId, expectedTurnId]) {
    if (value !== undefined && (typeof value !== 'string' || !value.length)) throw new TypeError('Expected identity must be a nonempty string.');
  }

  const summary = {
    kind: 'worker-status',
    notice: 'Triage only, not acceptance evidence. Statuses and messages are reported, not verified. Inspect original evidence before accepting work.',
    threads: [],
    wrapper: { isError: false, textBlocks: 0, unparsedTextBlocks: 0, nonTextBlocks: 0 },
    counts: { turns: 0, items: 0, messages: 0, commands: 0, tools: 0, reasoning: 0, other: 0, failedStatuses: 0, errors: 0, nonzeroExitCodes: 0 },
    coverage: { countsScope: 'provided-items', uninspectedHistory: false, historyUnknown: false },
    latestMessages: [],
    diagnostics: [],
    omitted: { itemPayloads: true, unknownFields: true, messages: 0, diagnostics: 0, truncatedTexts: 0, statusValues: 0, activeFlags: 0, identityTitles: 0 },
  };
  let candidateMessages = 0;
  let candidateDiagnostics = 0;
  const seenPages = new Set();
  const seenItems = new Set();
  let matchedThread = false;
  let matchedTurn = false;

  function itemCursor(value) {
    if (value !== null && (typeof value !== 'string' || !value.length)) throw new TypeError('Invalid nextItemCursor: expected a nonempty string or null.');
    return value;
  }

  function addDiagnostic(scope, value, ids = {}, includeStatus = false) {
    const status = statusText(value.status);
    const errorPresent = hasError(value);
    const isFailure = failing(status);
    const nonzero = badExit(value);
    if (isFailure) summary.counts.failedStatuses++;
    if (errorPresent) summary.counts.errors++;
    if (nonzero) summary.counts.nonzeroExitCodes++;
    if (!isFailure && !errorPresent && !nonzero && !signaled(value) && value.isError !== true && !(includeStatus && status)) return;
    candidateDiagnostics++;
    if (summary.diagnostics.length >= 6) return;
    const diagnostic = { scope, ...ids };
    if (status) diagnostic.status = projectStatus(status);
    if (errorPresent || value.isError === true) diagnostic.errorPresent = true;
    if (nonzero) diagnostic.exitCode = value.exitCode;
    if (signaled(value)) diagnostic.signal = value.signal;
    // Deliberately do not stringify arbitrary error objects or nested causes.
    const error = typeof value.error === 'string' ? value.error : object(value.error) ? value.error.message : undefined;
    const excerpt = boundedText(error, 200);
    if (excerpt) {
      diagnostic.error = excerpt.text;
      diagnostic.truncated = excerpt.truncated;
      if (excerpt.truncated) summary.omitted.truncatedTexts++;
    }
    summary.diagnostics.push(diagnostic);
  }

  function projectStatus(value) {
    if (value.length <= 100) return value;
    summary.omitted.statusValues++;
    return '[status omitted: too long]';
  }

  function readPayload(payload, blockIndex) {
    if (!object(payload)) throw new TypeError('Expected a read_thread object.');
    const continuation = own(payload, 'items') || own(payload, 'threadId') || own(payload, 'turnId');
    if (continuation && (own(payload, 'thread') || own(payload, 'turns')
      || typeof payload.threadId !== 'string' || !payload.threadId.length
      || typeof payload.turnId !== 'string' || !payload.turnId.length
      || !Array.isArray(payload.items) || !own(payload, 'nextItemCursor'))) {
      throw new TypeError('Expected item continuation threadId, turnId, items and nextItemCursor without a turn envelope.');
    }
    const thread = continuation ? { id: payload.threadId } : object(payload.thread) ? payload.thread : payload;
    const turns = continuation ? [{ id: payload.turnId, items: payload.items, nextItemCursor: itemCursor(payload.nextItemCursor) }] : payload.turns;
    if (!Array.isArray(turns) || typeof thread.id !== 'string' || !thread.id.length) {
      throw new TypeError('Expected read_thread thread.id and turns array.');
    }
    if (expectedThreadId !== undefined && thread.id !== expectedThreadId) throw new TypeError('Thread identity does not match the requested target.');
    matchedThread = true;
    const entry = { identity: {}, status: {}, page: {} };
    identifier(entry.identity, 'id', thread.id);
    identifier(entry.identity, 'hostId', thread.hostId);
    if (typeof thread.kind === 'string') entry.identity.kind = boundedText(thread.kind, 40).text;
    // Source titles must remain verbatim when used to identify a thread.
    if (typeof thread.title === 'string') {
      if (thread.title.length <= 120) entry.identity.title = thread.title;
      else summary.omitted.identityTitles++;
    }
    const threadStatus = statusText(thread.status);
    if (threadStatus !== undefined) entry.status.thread = projectStatus(threadStatus);
    if (object(thread.status) && Array.isArray(thread.status.activeFlags)) {
      entry.status.activeFlags = [];
      for (const flag of thread.status.activeFlags) {
        if (typeof flag === 'string' && flag.length <= 100 && entry.status.activeFlags.length < 4) entry.status.activeFlags.push(flag);
        else summary.omitted.activeFlags++;
      }
    }
    const page = continuation ? {} : object(payload.page) ? payload.page : payload;
    identifier(entry.page, 'nextCursor', page.nextCursor ?? page.cursor);
    if (own(page, 'hasMore')) {
      if (typeof page.hasMore !== 'boolean') throw new TypeError('Invalid hasMore: expected boolean.');
      entry.page.hasMore = page.hasMore;
    }
    if (page.order === 'newest_first' || page.order === 'oldest_first') entry.page.order = page.order;
    if (entry.page.hasMore === true || entry.page.nextCursor) summary.coverage.uninspectedHistory = true;
    if (entry.page.hasMore === true && !entry.page.nextCursor) summary.coverage.historyUnknown = true;
    if (!continuation && !own(page, 'hasMore') && !own(page, 'nextCursor') && !own(page, 'cursor')) summary.coverage.historyUnknown = true;
    if (continuation) summary.coverage.uninspectedHistory = true; // Newer items are outside this older page.
    summary.threads.push(entry);
    addDiagnostic('thread', thread, { threadId: thread.id });
    if (payload !== thread) addDiagnostic('response', payload, { threadId: thread.id });

    const oldestFirst = page.order === 'oldest_first';
    for (let index = 0; index < turns.length; index++) {
      const turnIndex = oldestFirst ? turns.length - 1 - index : index;
      const turn = turns[turnIndex];
      if (!object(turn) || !Array.isArray(turn.items)) throw new TypeError('Invalid turn: expected an object with items array.');
      if (expectedTurnId !== undefined && turn.id !== expectedTurnId) throw new TypeError('Turn identity does not match the requested target.');
      matchedTurn = true;
      const ids = { threadId: thread.id };
      identifier(ids, 'turnId', turn.id);
      const hasItemCursor = own(turn, 'nextItemCursor');
      if (hasItemCursor) {
        if (typeof turn.id !== 'string' || !turn.id.length) throw new TypeError('Item pagination requires an exact turn id.');
        const nextItemCursor = itemCursor(turn.nextItemCursor);
        (entry.itemPages ??= []).push({ turnId: turn.id, continuation, items: turn.items.length, nextItemCursor });
        if (nextItemCursor !== null) summary.coverage.uninspectedHistory = true;
      } else summary.coverage.historyUnknown = true;
      const pageKey = JSON.stringify([thread.id, turn.id, continuation, hasItemCursor ? turn.nextItemCursor : null,
        turn.items.map(item => object(item) && typeof item.id === 'string' ? item.id : null)]);
      if (seenPages.has(pageKey)) throw new TypeError('Duplicate item page; counts are not an accumulated history.');
      seenPages.add(pageKey);
      summary.counts.turns++;
      if (index === 0 && !continuation) {
        identifier(entry.status, 'latestTurnId', turn.id);
        const turnStatus = statusText(turn.status);
        if (turnStatus !== undefined) entry.status.latestTurn = projectStatus(turnStatus);
      }
      addDiagnostic('turn', turn, ids);
      // Select in execution order within each turn before the newest-first
      // diagnostic cap. Only retain the requested item's evidence coordinates.
      for (const [itemIndex, item] of turn.items.entries()) {
        if (!object(item)) throw new TypeError('Invalid turn item: expected an object.');
        const status = statusText(item.status);
        if (!failing(status) && !hasError(item) && !badExit(item) && !signaled(item) && item.isError !== true) continue;
        if (failures++ !== failureOffset) continue;
        const failure = { ...ids, itemIndex };
        if (blockIndex !== undefined) failure.blockIndex = blockIndex;
        if (!continuation) failure.turnIndex = turnIndex;
        identifier(failure, 'itemId', item.id);
        if (failing(status)) failure.status = status;
        if (hasError(item) || item.isError === true) failure.errorPresent = true;
        if (item.type === 'commandExecution') {
          failure.exitCode = Number.isSafeInteger(item.exitCode) ? item.exitCode : null;
          if (signaled(item)) failure.signal = item.signal;
        }
        summary.firstFailure = failure;
      }
      for (let itemIndex = turn.items.length - 1; itemIndex >= 0; itemIndex--) {
        const item = turn.items[itemIndex];
        if (!object(item)) throw new TypeError('Invalid turn item: expected an object.');
        if (typeof item.id === 'string') {
          const itemKey = JSON.stringify([thread.id, turn.id, item.id]);
          if (seenItems.has(itemKey)) throw new TypeError('Overlapping item pages; inspect disjoint pages before adding counts.');
          seenItems.add(itemKey);
        }
        summary.counts.items++;
        const type = item.type;
        const isMessage = type === 'agentMessage' || type === 'userMessage';
        if (isMessage) summary.counts.messages++;
        else if (type === 'commandExecution') summary.counts.commands++;
        else if (type === 'mcpToolCall' || type === 'functionCallOutput') summary.counts.tools++;
        else if (type === 'reasoning') summary.counts.reasoning++;
        else summary.counts.other++;
        const itemIds = { ...ids };
        identifier(itemIds, 'itemId', item.id);
        addDiagnostic('item', item, itemIds);
        if (isMessage) {
          candidateMessages++;
          if (summary.latestMessages.length < maxMessages && typeof item.text === 'string') {
            const excerpt = boundedText(item.text, 600);
            summary.latestMessages.push({ ...itemIds, role: type === 'agentMessage' ? 'assistant' : 'user', ...excerpt });
            if (excerpt.truncated) summary.omitted.truncatedTexts++;
          }
        }
      }
    }
  }

  if (Array.isArray(result.content)) {
    summary.wrapper.isError = result.isError === true;
    addDiagnostic('wrapper', result, {}, true);
    let payloads = 0;
    for (const [blockIndex, block] of result.content.entries()) {
      if (object(block)) addDiagnostic('block', block, {}, true);
      if (!object(block) || block.type !== 'text' || typeof block.text !== 'string') {
        summary.wrapper.nonTextBlocks++;
        summary.coverage.historyUnknown = true;
        continue;
      }
      summary.wrapper.textBlocks++;
      let payload;
      try { payload = JSON.parse(block.text); }
      catch { summary.wrapper.unparsedTextBlocks++; summary.coverage.historyUnknown = true; continue; }
      if (object(payload) && ['turns', 'thread', 'threadId', 'turnId', 'items'].some(key => own(payload, key))) {
        readPayload(payload, blockIndex);
        payloads++;
      } else if (object(payload) && (own(payload, 'error') || own(payload, 'status') || payload.isError === true)) {
        addDiagnostic('content', payload, {}, true);
        summary.coverage.historyUnknown = true;
      } else { summary.wrapper.unparsedTextBlocks++; summary.coverage.historyUnknown = true; }
    }
    if (!payloads && !summary.wrapper.isError && !candidateDiagnostics) throw new TypeError('MCP response contains no read_thread payload or explicit failure.');
  } else readPayload(result);
  if ((expectedThreadId !== undefined && !matchedThread) || (expectedTurnId !== undefined && !matchedTurn)) {
    throw new TypeError('Requested identity is unavailable in this response.');
  }
  if (!summary.threads.length) summary.coverage.historyUnknown = true;
  if (failureOffset && !summary.firstFailure) throw new RangeError('Failure offset exceeds supplied evidence.');
  if (summary.firstFailure) summary.nextFailureOffset = failures > failureOffset + 1 ? failureOffset + 1 : null;

  function omissions() {
    summary.omitted.messages = candidateMessages - summary.latestMessages.length;
    summary.omitted.diagnostics = candidateDiagnostics - summary.diagnostics.length;
  }
  omissions();
  // Exact identities/cursors/status summary and omission counters always survive.
  // Fail closed rather than recursively serializing or clipping the final JSON.
  while (length(summary) > maxChars && summary.latestMessages.length) {
    summary.latestMessages.pop();
    omissions();
  }
  while (length(summary) > maxChars && summary.diagnostics.length) {
    summary.diagnostics.pop();
    omissions();
  }
  if (length(summary) > maxChars) throw new RangeError('Budget cannot preserve identity, cursor, statuses, counts, and omission markers. Increase maxChars.');
  return summary;
}

// Bound the whole observation, including provider latency and handoff to the CLI.
const MAX_OBSERVATION_AGE_MS = 30_000;

export async function acquireOwnerRoute(readThread, options) {
  // Construct a minimal initial request here so no caller cursor reaches the reader.
  const request = Object.freeze({ threadId: options.expectedThreadId, includeTurns: true,
    turnLimit: 1, itemLimit: 1, maxOutputCharsPerItem: 0 });
  const startedAtMs = Date.now();
  const response = await readThread(request);
  return ownerRoute({ request, startedAtMs, receivedAtMs: Date.now(), response }, options);
}

function initialObservation(observation, expectedThreadId) {
  // Pagination flags describe the result, not the request. Check both independently.
  const { request, startedAtMs, receivedAtMs, response } = observation ?? {};
  const now = Date.now();
  if (!object(request) || request.threadId !== expectedThreadId ||
      request.includeTurns !== true || request.turnLimit !== 1 ||
      request.itemLimit !== 1 || request.maxOutputCharsPerItem !== 0 ||
      Object.keys(request).some(key => !['threadId', 'includeTurns', 'turnLimit',
        'itemLimit', 'maxOutputCharsPerItem'].includes(key)) ||
      !Number.isSafeInteger(startedAtMs) || !Number.isSafeInteger(receivedAtMs) ||
      startedAtMs > receivedAtMs || receivedAtMs > now || now - startedAtMs > MAX_OBSERVATION_AGE_MS ||
      !object(response) || !object(response.page) || own(response.page, 'cursor') ||
      own(response.page, 'itemCursor') || own(response, 'cursor') || own(response, 'itemCursor')) {
    throw new TypeError('Require a recent initial read_thread request and its corresponding result.');
  }
  return response;
}

function consistentTiming(turn, receivedAtMs) {
  // Native endpoints use whole Unix seconds. Elapsed milliseconds may differ by under a second.
  const { startedAt, completedAt, durationMs } = turn;
  const latest = Math.floor(receivedAtMs / 1000);
  if (!Number.isSafeInteger(startedAt) || startedAt <= 0 || startedAt > latest) return false;
  if (turn.status === 'inProgress') return completedAt === null && durationMs === null;
  return turn.status === 'completed' && Number.isSafeInteger(completedAt) &&
    completedAt >= startedAt && completedAt <= latest &&
    Number.isSafeInteger(durationMs) && durationMs >= 0 &&
    Math.abs((completedAt - startedAt) * 1000 - durationMs) < 1000;
}

export function ownerRoute(observation, { route, expectedThreadId, expectedTurnId, effort }) {
  // Compare reported acquisition and turn identity. Only the caller can verify the native tool call.
  const payload = initialObservation(observation, expectedThreadId);
  const thread = payload?.thread;
  const turn = payload?.turns?.[0];
  if (!['system-author', 'game-return'].includes(route) ||
      !['low', 'medium', 'high'].includes(effort) ||
      (route === 'game-return' && effort !== 'high') ||
      typeof expectedThreadId !== 'string' || !expectedThreadId.trim() ||
      typeof expectedTurnId !== 'string' || !expectedTurnId.trim() ||
      thread?.id !== expectedThreadId || turn?.id !== expectedTurnId ||
      payload.page?.order !== 'newest_first' || payload.page.limit !== 1 ||
      !Array.isArray(payload.turns) || payload.turns.length !== 1 ||
      payload.isError || hasError(payload) || hasError(thread) || hasError(turn)) {
    throw new TypeError('Require a single current thread and turn with the assigned effort.');
  }
  const author = route === 'system-author';
  const model = author ? 'gpt-6.3-astra' : 'gpt-6.1-sol';
  const result = { route, threadId: thread.id, turnId: turn.id, expectedModel: model,
    expectedEffort: effort, authorizesDispatch: false, independentlyAttestsFreshness: false };
  if (thread.model !== model || thread.reasoningEffort !== effort) {
    return { ...result, action: 'hold-settings' };
  }
  // A completed producer needs existing admission. Never treat an active turn as a vacancy.
  if (!consistentTiming(turn, observation.receivedAtMs)) return { ...result, action: 'hold-lifecycle' };
  const active = turn.status === 'inProgress' && thread.status?.type === 'active' &&
    Array.isArray(thread.status.activeFlags) && thread.status.activeFlags.length === 0;
  if (active) return { ...result, action: author ? 'settings-match' : 'queue-for-active-owner' };
  if (!author && turn.status === 'completed' && thread.status?.type === 'idle') {
    return { ...result, action: 'check-conditional-grant' };
  }
  return { ...result, action: 'hold-lifecycle' };
}

async function main(args) {
  // Keep exact owner routing separate from the general bounded summary.
  const options = {};
  let input;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--route' || arg === '--effort') {
      const key = arg.slice(2);
      if (own(options, key) || !args[index + 1] || args[index + 1].startsWith('--')) {
        throw new TypeError('Expected one routing mode and one effort.');
      }
      options[key] = args[++index];
    } else if (arg === '--max-chars' || arg === '--max-messages' || arg === '--failure-offset') {
      const value = args[++index];
      if (!/^\d+$/.test(value ?? '')) throw new TypeError('Expected an integer option value.');
      options[arg === '--max-chars' ? 'maxChars' : arg === '--failure-offset' ? 'failureOffset' : 'maxMessages'] = Number(value);
    } else if (arg === '--thread-id' || arg === '--turn-id') {
      const key = arg === '--thread-id' ? 'expectedThreadId' : 'expectedTurnId';
      if (options[key] !== undefined || !args[index + 1] || args[index + 1].startsWith('--')) throw new TypeError('Specify one exact identity per option.');
      options[key] = args[++index];
    } else if (arg.startsWith('--') || input !== undefined) throw new TypeError('Usage: worker-status.mjs [--max-chars N] [--max-messages N] [--thread-id ID] [--turn-id ID] FILE|-');
    else input = arg;
  }
  if (input === undefined) throw new TypeError('Specify an exact JSON file or - for stdin.');
  let raw;
  if (input === '-') {
    process.stdin.setEncoding('utf8');
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    raw = chunks.join('');
  } else raw = await readFile(input, 'utf8');
  const parsed = JSON.parse(raw.replace(/^\uFEFF/, ''));
  if (own(options, 'route') || own(options, 'effort')) {
    if (input !== '-' || Object.keys(options).length !== 4) throw new TypeError('Routing requires stdin and four exact options.');
    const decision = ownerRoute(parsed, options);
    process.stdout.write(JSON.stringify(decision) + '\n');
    if (decision.action.startsWith('hold-')) process.exitCode = 2;
    return;
  }
  process.stdout.write(`${JSON.stringify(workerStatus(parsed, options))}\n`);
}

if (typeof process !== 'undefined' && process.argv?.[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(() => {
    // Do not leak paths, input snippets, raw payloads, or parser excerpts.
    process.stderr.write('worker-status: invalid input or insufficient budget; check the input shape and options.\n');
    process.exitCode = 1;
  });
}
