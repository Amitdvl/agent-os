#!/usr/bin/env node
/**
 * Read-only read_thread projection. The compact JSON plus one newline is at most
 * maxChars UTF-16 code units (default 6000); this is not a byte/token guarantee.
 * Exact thread/host IDs and paging cursors are never shortened. Insufficient
 * budgets throw. Optional messages/diagnostics are omitted whole to fit.
 * Only the documented envelope, turn, and item fields are inspected. Nested tool
 * data, arguments, outputs, reasoning, file changes, and histories are not read.
 * CLI: node worker-status.mjs [--max-chars N] [--max-messages N] FILE|-
 */
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (value, key) => Object.hasOwn(value, key);
const failing = value => /^(failed|failure|error|cancelled|canceled|interrupted|aborted)$/i.test(value ?? '');
const statusText = value => typeof value === 'string' ? value : object(value) && typeof value.type === 'string' ? value.type : undefined;
const length = value => JSON.stringify(value).length + 1;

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
  const { maxChars = 6000, maxMessages = 3 } = options;
  if (!Number.isSafeInteger(maxChars) || maxChars < 1) throw new RangeError('maxChars must be a positive safe integer.');
  if (!Number.isSafeInteger(maxMessages) || maxMessages < 0 || maxMessages > 20) throw new RangeError('maxMessages must be an integer from 0 to 20.');
  if (!object(result)) throw new TypeError('Expected a read_thread object or MCP response.');

  const summary = {
    kind: 'worker-status',
    notice: 'Triage only, not acceptance evidence. Statuses and messages are reported, not verified. Inspect original evidence before accepting work.',
    threads: [],
    wrapper: { isError: false, textBlocks: 0, unparsedTextBlocks: 0, nonTextBlocks: 0 },
    counts: { turns: 0, items: 0, messages: 0, commands: 0, tools: 0, reasoning: 0, other: 0, failedStatuses: 0, errors: 0, nonzeroExitCodes: 0 },
    latestMessages: [],
    diagnostics: [],
    omitted: { itemPayloads: true, unknownFields: true, messages: 0, diagnostics: 0, truncatedTexts: 0, statusValues: 0, activeFlags: 0, identityTitles: 0 },
  };
  let candidateMessages = 0;
  let candidateDiagnostics = 0;

  function addDiagnostic(scope, value, ids = {}, includeStatus = false) {
    const status = statusText(value.status);
    const hasError = value.error !== undefined && value.error !== null && value.error !== false;
    const isFailure = failing(status);
    const badExit = value.type === 'commandExecution' && Number.isInteger(value.exitCode) && value.exitCode !== 0;
    if (isFailure) summary.counts.failedStatuses++;
    if (hasError) summary.counts.errors++;
    if (badExit) summary.counts.nonzeroExitCodes++;
    if (!isFailure && !hasError && !badExit && value.isError !== true && !(includeStatus && status)) return;
    candidateDiagnostics++;
    if (summary.diagnostics.length >= 6) return;
    const diagnostic = { scope, ...ids };
    if (status) diagnostic.status = projectStatus(status);
    if (hasError || value.isError === true) diagnostic.errorPresent = true;
    if (badExit) diagnostic.exitCode = value.exitCode;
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

  function readPayload(payload) {
    if (!object(payload)) throw new TypeError('Expected a read_thread object.');
    const thread = object(payload.thread) ? payload.thread : payload;
    if (!Array.isArray(payload.turns) || typeof thread.id !== 'string') {
      throw new TypeError('Expected read_thread thread.id and turns array.');
    }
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
    const page = object(payload.page) ? payload.page : payload;
    identifier(entry.page, 'nextCursor', page.nextCursor ?? page.cursor);
    if (own(page, 'hasMore')) {
      if (typeof page.hasMore !== 'boolean') throw new TypeError('Invalid hasMore: expected boolean.');
      entry.page.hasMore = page.hasMore;
    }
    if (page.order === 'newest_first' || page.order === 'oldest_first') entry.page.order = page.order;
    summary.threads.push(entry);
    addDiagnostic('thread', thread, { threadId: thread.id });
    if (payload !== thread) addDiagnostic('response', payload, { threadId: thread.id });

    const turns = payload.turns;
    const oldestFirst = page.order === 'oldest_first';
    for (let index = 0; index < turns.length; index++) {
      const turn = turns[oldestFirst ? turns.length - 1 - index : index];
      if (!object(turn) || !Array.isArray(turn.items)) throw new TypeError('Invalid turn: expected an object with items array.');
      const ids = { threadId: thread.id };
      identifier(ids, 'turnId', turn.id);
      summary.counts.turns++;
      if (index === 0) {
        identifier(entry.status, 'latestTurnId', turn.id);
        const turnStatus = statusText(turn.status);
        if (turnStatus !== undefined) entry.status.latestTurn = projectStatus(turnStatus);
      }
      addDiagnostic('turn', turn, ids);
      for (let itemIndex = turn.items.length - 1; itemIndex >= 0; itemIndex--) {
        const item = turn.items[itemIndex];
        if (!object(item)) throw new TypeError('Invalid turn item: expected an object.');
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
    for (const block of result.content) {
      if (object(block)) addDiagnostic('block', block, {}, true);
      if (!object(block) || block.type !== 'text' || typeof block.text !== 'string') {
        summary.wrapper.nonTextBlocks++;
        continue;
      }
      summary.wrapper.textBlocks++;
      let payload;
      try { payload = JSON.parse(block.text); }
      catch { summary.wrapper.unparsedTextBlocks++; continue; }
      if (object(payload) && (own(payload, 'turns') || own(payload, 'thread'))) {
        readPayload(payload);
        payloads++;
      } else if (object(payload) && (own(payload, 'error') || own(payload, 'status') || payload.isError === true)) {
        addDiagnostic('content', payload, {}, true);
      } else summary.wrapper.unparsedTextBlocks++;
    }
    if (!payloads && !summary.wrapper.isError && !candidateDiagnostics) throw new TypeError('MCP response contains no read_thread payload or explicit failure.');
  } else readPayload(result);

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

async function main(args) {
  const options = {};
  let input;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--max-chars' || arg === '--max-messages') {
      const value = args[++index];
      if (!/^\d+$/.test(value ?? '')) throw new TypeError('Expected an integer option value.');
      options[arg === '--max-chars' ? 'maxChars' : 'maxMessages'] = Number(value);
    } else if (arg.startsWith('--') || input !== undefined) throw new TypeError('Usage: worker-status.mjs [--max-chars N] [--max-messages N] FILE|-');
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
  process.stdout.write(`${JSON.stringify(workerStatus(parsed, options))}\n`);
}

if (typeof process !== 'undefined' && process.argv?.[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch(() => {
    // Do not leak paths, input snippets, raw payloads, or parser excerpts.
    process.stderr.write('worker-status: invalid input or insufficient budget; check the input shape and options.\n');
    process.exitCode = 1;
  });
}
