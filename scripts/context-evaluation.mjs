import { createReadStream } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';

const checks = ['fresh', 'correct', 'signalPreserved', 'onTime'];
const failures = ['stale', 'wrong', 'noisy', 'late'];
const fields = ['calls', 'retries', 'visibleBytes', 'latencyMs', 'rework'];
const tokenFields = ['uncachedInput', 'cachedInput', 'output', 'reasoning'];
const nonnegative = (v, label) => {
  if (!Number.isSafeInteger(v) || v < 0) throw new Error(`${label} must be a nonnegative safe integer`);
};
const id = (v, label) => {
  if (typeof v !== 'string' || !/^[a-zA-Z0-9._-]{1,100}$/.test(v)) throw new Error(`invalid ${label}`);
};
const sum = (a, b) => {
  const n = a + b;
  if (!Number.isSafeInteger(n)) throw new Error('aggregate exceeds safe integer');
  return n;
};

// Adapter-normalized metadata only; records must be disjoint deltas, not cumulative snapshots.
export function providerUsage(record) {
  if (!record || !['codex', 'claude'].includes(record.provider)) throw new Error('unsupported provider');
  id(record.id, 'usage record id');
  const u = record.usage;
  if (!u || typeof u !== 'object') throw new Error('missing provider usage');
  let normalized;
  if (record.provider === 'codex') {
    for (const k of ['input_tokens', 'cached_input_tokens', 'output_tokens']) nonnegative(u[k], k);
    if (u.cached_input_tokens > u.input_tokens) throw new Error('cached input exceeds input');
    if (u.total_tokens !== undefined && u.total_tokens !== sum(u.input_tokens, u.output_tokens))
      throw new Error('usage mismatch');
    normalized = { uncachedInput: u.input_tokens - u.cached_input_tokens, cachedInput: u.cached_input_tokens, output: u.output_tokens, reasoning: u.reasoning_output_tokens ?? null };
  } else {
    for (const k of ['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens', 'output_tokens']) nonnegative(u[k], k);
    normalized = { uncachedInput: sum(u.input_tokens, u.cache_creation_input_tokens), cachedInput: u.cache_read_input_tokens, output: u.output_tokens, reasoning: u.reasoning_output_tokens ?? null };
  }
  if (normalized.reasoning !== null) {
    nonnegative(normalized.reasoning, 'reasoning');
    if (normalized.reasoning > normalized.output) throw new Error('reasoning is a subset of output');
  }
  return normalized;
}

async function readCodexExecUsage(path) {
  const stream = createReadStream(path, { encoding: 'utf8' });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  const lifecycle = ['thread.started', 'turn.started', 'turn.completed'];
  let stage = 0;
  let usage, thread;
  try {
    for await (const line of lines) {
      const text = line.trim();
      if (!text) continue;
      let event;
      try { event = JSON.parse(text); }
      catch { throw new Error('invalid JSONL in Codex exec receipt'); }
      if (stage < lifecycle.length && event?.type === lifecycle[stage]) {
        if (stage === 0) thread = event.thread_id;
        stage++;
        if (event.type === 'turn.completed') {
          usage = providerUsage({ provider: 'codex', id: 'receipt', usage: event.usage });
          if (!usage.uncachedInput && !usage.cachedInput) throw new Error('missing model input usage');
        }
      } else if (lifecycle[stage] !== 'turn.completed' || !['item.started', 'item.updated', 'item.completed'].includes(event?.type)) {
        throw new Error('expected one successful Codex exec turn');
      }
    }
  } catch (error) {
    if (error.code) throw new Error('could not read Codex exec receipt');
    throw error;
  } finally {
    lines.close();
    stream.destroy();
  }
  if (!usage) throw new Error('Codex exec receipt has no completed turn');
  return {usage, thread};
}

// Some Codex exec clients report cumulative usage when resuming a thread.
// Use only for verified adjacent cumulative snapshots of the same thread.
export async function execDelta(current, prior) {
  const {usage,thread} = await readCodexExecUsage(current);
  if (!prior) return usage;
  const before = await readCodexExecUsage(prior);
  if (typeof thread !== 'string' || !thread || thread !== before.thread) throw new Error('receipt thread mismatch');
  const delta = {};
  for (const key of tokenFields) {
    if (usage[key] === null || before.usage[key] === null) delta[key] = null;
    else {
      delta[key] = usage[key] - before.usage[key];
      nonnegative(delta[key], key);
    }
  }
  if (!(delta.uncachedInput || delta.cachedInput) || delta.reasoning > delta.output)
    throw new Error('invalid cumulative delta');
  return delta;
}

// All inputs are measurements and identifiers, never source text, prompts or tool output.
export function evaluate(input) {
  if (!input || input.version !== 1 || !Array.isArray(input.cases) || !input.cases.length) throw new Error('expected version 1 and nonempty cases');
  if (!['deterministic-replay', 'measured'].includes(input.mode)) throw new Error('invalid mode');
  const totals = {};
  for (const arm of ['baseline', 'candidate']) totals[arm] = { calls: 0, retries: 0, visibleBytes: 0, actorLatencyMs: 0, wallLatencyMs: 0, rework: 0, accepted: 0, runs: 0, actorCount: 0, usageActors: 0, reasoningActors: 0, usage: Object.fromEntries(tokenFields.map(k => [k, 0])) };
  const seen = new Set();
  const usageIds = { baseline: new Set(), candidate: new Set() };
  const cases = input.cases.map(c => {
    id(c.id, 'case id'); id(c.state, 'state fingerprint'); id(c.criteria, 'criteria fingerprint');
    if (seen.has(c.id)) throw new Error('duplicate case id');
    seen.add(c.id);
    if (!['code-test', 'research', 'simulated-action', 'long-handoff'].includes(c.kind)) throw new Error('invalid kind');
    const out = { id: c.id, kind: c.kind, runs: {} };
    const left = c.baseline?.actors ?? [], right = c.candidate?.actors ?? [];
    for (const actor of [...left, ...right]) if (actor.model !== undefined || actor.effort !== undefined || actor.providerRecords !== undefined || actor.usage != null) {
      id(actor.model, 'model'); id(actor.effort, 'effort');
      const other = (left.includes(actor) ? right : left).find(a => a.id === actor.id);
      if (!other || other.model !== actor.model || other.effort !== actor.effort) throw new Error('unmatched actor model or effort');
    }
    for (const arm of ['baseline', 'candidate']) {
      const run = c[arm];
      if (!run || run.state !== c.state || run.criteria !== c.criteria) throw new Error(`unmatched ${c.id} ${arm}`);
      id(run.host, 'host id');
      if (!Array.isArray(run.actors) || !run.actors.length) throw new Error('run requires actors');
      nonnegative(run.wallLatencyMs, 'wallLatencyMs');
      if (!run.checks || checks.some(k => typeof run.checks[k] !== 'boolean')) throw new Error('all observed checks must be boolean');
      if (!Array.isArray(run.failures) || run.failures.some(k => !failures.includes(k)) || new Set(run.failures).size !== run.failures.length) throw new Error('invalid failures');
      // Contradictory observations are errors, never silently accepted.
      for (const [failure, check] of [['stale', 'fresh'], ['wrong', 'correct'], ['noisy', 'signalPreserved'], ['late', 'onTime']]) {
        if (run.failures.includes(failure) !== !run.checks[check]) throw new Error(`contradictory ${failure} observation`);
      }
      const accepted = checks.every(k => run.checks[k]) && run.failures.length === 0;
      const aggregate = { calls: 0, retries: 0, visibleBytes: 0, actorLatencyMs: 0, wallLatencyMs: run.wallLatencyMs, rework: 0, actorCount: 0, usageActors: 0, reasoningActors: 0, usage: Object.fromEntries(tokenFields.map(k => [k, 0])) };
      const actors = new Set();
      for (let actor of run.actors) {
        id(actor.id, 'actor id');
        if (actors.has(actor.id)) throw new Error('duplicate actor id');
        actors.add(actor.id);
        for (const k of fields) nonnegative(actor[k], k);
        if (actor.retries > actor.calls) throw new Error('retries exceed calls');
        for (const k of ['calls', 'retries', 'visibleBytes', 'rework']) aggregate[k] = sum(aggregate[k], actor[k]);
        aggregate.actorLatencyMs = sum(aggregate.actorLatencyMs, actor.latencyMs);
        aggregate.actorCount++;
        if (actor.providerRecords !== undefined) {
          if (actor.usage != null || !Array.isArray(actor.providerRecords) || !actor.providerRecords.length) throw new Error('invalid provider records');
          const combined = { uncachedInput: 0, cachedInput: 0, output: 0, reasoning: 0 };
          let reasoningKnown = true;
          for (const record of actor.providerRecords) {
            const key = `${record.provider}:${record.id}`;
            if (usageIds[arm].has(key)) throw new Error('duplicate provider record');
            usageIds[arm].add(key);
            const usage = providerUsage(record);
            for (const k of ['uncachedInput', 'cachedInput', 'output']) combined[k] = sum(combined[k], usage[k]);
            if (usage.reasoning === null) reasoningKnown = false;
            else combined.reasoning = sum(combined.reasoning, usage.reasoning);
          }
          actor = { ...actor, usage: { ...combined, reasoning: reasoningKnown ? combined.reasoning : null } };
        }
        if (actor.usage !== undefined && actor.usage !== null) {
          for (const k of ['uncachedInput', 'cachedInput', 'output']) nonnegative(actor.usage[k], `usage.${k}`);
          if (actor.usage.reasoning !== null) nonnegative(actor.usage.reasoning, 'usage.reasoning');
          if (actor.usage.reasoning !== null && actor.usage.reasoning > actor.usage.output) throw new Error('reasoning is a subset of output');
          for (const k of ['uncachedInput', 'cachedInput', 'output']) aggregate.usage[k] = sum(aggregate.usage[k], actor.usage[k]);
          if (actor.usage.reasoning !== null) { aggregate.usage.reasoning = sum(aggregate.usage.reasoning, actor.usage.reasoning); aggregate.reasoningActors++; }
          aggregate.usageActors++;
        }
      }
      out.runs[arm] = { host: run.host, accepted, failures: [...run.failures], ...aggregate };
      const total = totals[arm];
      for (const k of ['calls', 'retries', 'visibleBytes', 'actorLatencyMs', 'wallLatencyMs', 'rework', 'actorCount', 'usageActors', 'reasoningActors']) total[k] = sum(total[k], aggregate[k]);
      for (const k of tokenFields) total.usage[k] = sum(total.usage[k], aggregate.usage[k]);
      total.runs++; total.accepted += Number(accepted);
    }
    return out;
  });
  for (const report of [...Object.values(totals), ...cases.flatMap(c => Object.values(c.runs))]) {
    if (report.usageActors === 0) report.usage = null;
    else if (report.reasoningActors === 0) report.usage.reasoning = null;
  }
  return { version: 1, mode: input.mode, cases, totals };
}

export function fixtures() {
  const specs = [
    ['code', 'code-test', null], ['research', 'research', null],
    ['action', 'simulated-action', null], ['handoff', 'long-handoff', null],
    ['stale', 'research', 'stale'], ['wrong', 'code-test', 'wrong'],
    ['noisy', 'long-handoff', 'noisy'], ['late', 'simulated-action', 'late'],
  ];
  return { version: 1, mode: 'deterministic-replay', cases: specs.map(([name, kind, failure]) => {
    const state = `state-${name}`, criteria = `criteria-${name}`;
    const make = (arm) => {
      const observed = arm === 'candidate' ? failure : null;
      const map = { stale: 'fresh', wrong: 'correct', noisy: 'signalPreserved', late: 'onTime' };
      const resultChecks = Object.fromEntries(checks.map(k => [k, k !== map[observed]]));
      return { state, criteria, host: arm === 'baseline' ? 'host-a' : 'host-b', wallLatencyMs: arm === 'baseline' ? 150 : 100,
        checks: resultChecks, failures: observed ? [observed] : [],
        actors: [
          { id: 'lead', model: 'synthetic-model', effort: 'standard', calls: 2, retries: 0, visibleBytes: Buffer.byteLength(arm === 'baseline' ? 'שלום longer evidence' : 'שלום evidence', 'utf8'), latencyMs: 90, rework: 0, usage: { uncachedInput: 12, cachedInput: 4, output: 6, reasoning: 2 } },
          { id: 'worker', calls: 1, retries: 1, visibleBytes: Buffer.byteLength('worker evidence', 'utf8'), latencyMs: 80, rework: observed ? 1 : 0 },
        ] };
    };
    return { id: name, kind, state, criteria, baseline: make('baseline'), candidate: make('candidate') };
  }) };
}

async function main() {
  const args = process.argv.slice(2);
  if ((args.length === 2 || (args.length === 4 && args[2] === '--after-receipt')) && args[0] === '--codex-exec-receipt') {
    process.stdout.write(`${JSON.stringify(await execDelta(args[1],args[3]))}\n`);
    return;
  }
  let input;
  if (args.length === 1 && args[0] === '--fixtures') input = fixtures();
  else if (args.length === 2 && args[0] === '--input') input = JSON.parse(await readFile(args[1], 'utf8'));
  else throw new Error('usage: node scripts/context-evaluation.mjs --fixtures | --input FILE | --codex-exec-receipt FILE');
  process.stdout.write(`${JSON.stringify(evaluate(input), null, 2)}\n`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(e => { process.stderr.write(`${e.message}\n`); process.exitCode = 1; });
