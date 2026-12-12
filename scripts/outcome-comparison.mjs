import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { evaluate, providerUsage } from './context-evaluation.mjs';
import { rateDate, standardCredits } from './codex-pricing.mjs';

const arms = ['baseline', 'candidate'];
const phases = ['preparation', 'work', 'integration', 'review', 'rework'];
const statuses = ['completed', 'failed', 'rejected', 'abandoned'];
const safeguards = ['quality', 'coverage', 'autonomy', 'review', 'authorized', 'negativeControls'];
function requireThat(ok, message) {
  if (!ok) throw new Error(message);
}
function identifier(value) {
  requireThat(typeof value === 'string' && /^[a-zA-Z0-9._-]{1,100}$/.test(value), 'invalid identifier');
}
function unique(set, value) {
  identifier(value);
  requireThat(!set.has(value), 'duplicate evidence or usage identifier');
  set.add(value);
}
function add(total, field, value) {
  const next = (total[field] ?? 0) + value;
  requireThat(Number.isSafeInteger(next) && next >= 0, 'invalid or overflowing counter');
  total[field] = next;
}
const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};
const reduction = (a, b) => (a - b) / a;

// Keep both arms and all repetitions of a task together in each resample.
function interval(groups) {
  let seed = 78929;
  const sample = [];
  for (let i = 0; i < 10000; i++) {
    let baseline = 0, candidate = 0;
    for (let j = 0; j < groups.length; j++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const group = groups[Math.floor(groups.length * seed / 2 ** 32)];
      baseline += group.baseline;
      candidate += group.candidate;
    }
    sample.push(reduction(baseline, candidate));
  }
  sample.sort((a, b) => a - b);
  return [sample[249], sample[9750]];
}

function measure(run, total, seen) {
  requireThat(run?.complete === true && run.independent === true, 'missing complete independent evidence');
  unique(seen.evidence, run.evidence);
  requireThat(run.wallLatencyMs > 0 && Array.isArray(run.actors), 'missing timing or actors');
  requireThat(safeguards.every(k => typeof run.controls?.[k] === 'boolean'), 'missing acceptance controls');
  const roster = [];
  let cost = 0;
  let completed = false;
  const actors = run.actors.map(actor => {
    const { id, model, effort, speed, thread, calls, retries, visibleBytes, latencyMs, rework, providerRecords } = actor;
    identifier(model);
    requireThat(['low', 'medium', 'high', 'xhigh'].includes(effort), 'invalid effort');
    requireThat(['standard', 'fast', 'unknown'].includes(speed), 'invalid speed');
    requireThat(['persistent', 'disposable'].includes(thread), 'invalid thread strategy');
    roster.push({ id, model, effort, speed, thread });
    requireThat(actor.usage === undefined && Array.isArray(providerRecords) && calls > 0 && calls === providerRecords.length,
      'expected one provider delta per call');
    for (const record of providerRecords) {
      requireThat(record?.provider === 'codex' && phases.includes(record.phase) && statuses.includes(record.status),
        'invalid provider, phase or status');
      completed ||= record.status === 'completed';
      unique(seen.records, record.id);
      const usage = providerUsage(record);
      requireThat(usage.uncachedInput || usage.cachedInput, 'missing input usage');
      const credits = standardCredits(model, usage);
      requireThat(Number.isFinite(credits) && credits > 0, 'invalid price');
      cost += credits;
      total.phaseCredits[record.phase] = (total.phaseCredits[record.phase] ?? 0) + credits;
      total.statusCredits[record.status] = (total.statusCredits[record.status] ?? 0) + credits;
      for (const key of ['uncachedInput', 'cachedInput', 'output']) add(total.tokens, key, usage[key]);
      if (usage.reasoning !== null) {
        add(total.tokens, 'reasoning', usage.reasoning);
        add(total, 'callsWithReasoning', 1);
      }
    }
    // Only shared operational counters enter the fixed-model evaluator.
    return { id, calls, retries, visibleBytes, latencyMs, rework };
  });
  requireThat(completed || run.checks?.correct === false, 'missing completed work');
  roster.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  total.roster ??= roster;
  requireThat(JSON.stringify(total.roster) === JSON.stringify(roster), 'arm roster changed');
  total.standardCredits += cost;
  return { projected: { ...run, actors }, cost };
}

export function compare(input) {
  requireThat(input?.version === 1 && input.mode === 'measured' && Array.isArray(input.cases)
    && input.cases.length > 0 && input.cases.length <= 1000, 'expected 1–1000 measured pairs');
  identifier(input.plan);
  identifier(input.host);
  requireThat(['cold', 'warm'].includes(input.cache), 'invalid cache condition');
  const seen = { records: new Set(), evidence: new Set(), windows: new Set() };
  const groups = new Map();
  const definitions = new Set();
  const totals = Object.fromEntries(arms.map(arm => [arm, {
    standardCredits: 0, tokens: {}, callsWithReasoning: 0, phaseCredits: {}, statusCredits: {},
  }]));
  const pairs = [];
  const quota = { baseline: 0, candidate: 0 };
  let quotaKnown = true;
  const cases = input.cases.map(pair => {
    identifier(pair.task);
    requireThat(arms.includes(pair.first), 'missing run order');
    const signature = JSON.stringify([pair.state, pair.criteria, pair.kind]);
    if (!groups.has(pair.task)) {
      requireThat(!definitions.has(signature), 'same task definition under different identifiers');
      definitions.add(signature);
      groups.set(pair.task, { signature, baseline: 0, candidate: 0, balance: 0 });
    }
    const group = groups.get(pair.task);
    requireThat(group.signature === signature, 'task definition changed');
    group.balance += pair.first === 'baseline' ? 1 : -1;
    const projected = { ...pair };
    const result = { id: pair.id, task: pair.task, failedControls: [] };
    for (const arm of arms) {
      const run = pair[arm];
      requireThat(run?.host === input.host && run.cache === input.cache, 'unmatched host or cache');
      const { projected: metadata, cost } = measure(run, totals[arm], seen);
      projected[arm] = metadata;
      result[arm] = cost;
      group[arm] += cost;
      for (const k of safeguards) if (!run.controls[k]) result.failedControls.push(arm + '.' + k);
      const q = run.account;
      if (q?.isolated !== true || q.comparable !== true || q.resetFree !== true
        || !Number.isSafeInteger(q.debit) || q.debit < 0) quotaKnown = false;
      else {
        unique(seen.windows, q.window);
        add(quota, arm, q.debit);
      }
    }
    result.reduction = reduction(result.baseline, result.candidate);
    result.latencyChange = pair.candidate.wallLatencyMs / pair.baseline.wallLatencyMs - 1;
    pairs.push(result);
    return projected;
  });
  const report = evaluate({ version: 1, mode: 'measured', cases });
  for (const arm of arms) {
    const { usage, usageActors, reasoningActors, ...metrics } = report.totals[arm];
    const total = totals[arm];
    metrics.accepted = report.cases.filter((c, i) => c.runs[arm].accepted
      && !pairs[i].failedControls.some(k => k.startsWith(arm + '.'))).length;
    Object.assign(total, metrics);
    total.creditsPerAccepted = metrics.accepted ? total.standardCredits / metrics.accepted : null;
    total.outputPerAccepted = metrics.accepted ? total.tokens.output / metrics.accepted : null;
    if (metrics.accepted !== pairs.length) quotaKnown = false;
    for (const [i, c] of report.cases.entries()) {
      for (const k of c.runs[arm].failures) pairs[i].failedControls.push(arm + '.' + k);
    }
  }
  const { baseline: a, candidate: b } = totals;
  const accepted = pairs.every(p => !p.failedControls.length);
  const aggregateReduction = accepted ? reduction(a.creditsPerAccepted, b.creditsPerAccepted) : null;
  const medianReduction = median(pairs.map(p => p.reduction));
  const positiveFraction = pairs.filter(p => p.reduction > 1e-12).length / pairs.length;
  const medianLatencyChange = median(pairs.map(p => p.latencyChange));
  const paired95 = interval([...groups.values()]);
  const changed = a.roster.length !== b.roster.length || a.roster.some((left, i) => {
    const right = b.roster[i];
    return left.model !== right.model || left.effort !== right.effort || left.thread !== right.thread
      || (left.speed !== 'unknown' && right.speed !== 'unknown' && left.speed !== right.speed);
  });
  const gates = {
    accepted, changed,
    sample: pairs.length >= 10 && groups.size >= 5,
    balanced: [...groups.values()].every(g => Math.abs(g.balance) <= 1)
      && Math.abs([...groups.values()].reduce((n, g) => n + g.balance, 0)) <= 1,
    aggregate: accepted && aggregateReduction >= .20 - 1e-12,
    median: medianReduction >= .15 - 1e-12,
    positive: positiveFraction >= .8, interval: paired95[0] > 1e-12,
    latency: medianLatencyChange <= .05 + 1e-12,
    output: accepted && b.outputPerAccepted <= a.outputPerAccepted,
  };
  return { rateDate, host: input.host, cache: input.cache, pass: Object.values(gates).every(Boolean), gates, totals, pairs,
    aggregateReduction, medianReduction, positiveFraction, medianLatencyChange, paired95,
    accountDebits: quotaKnown && accepted ? quota : null };
}

async function main() {
  const args = process.argv.slice(2);
  requireThat(args.length === 2 && args[0] === '--input', 'usage: node scripts/outcome-comparison.mjs --input FILE');
  let input;
  try { input = JSON.parse(await readFile(args[1], 'utf8')); }
  catch { throw new Error('cannot read JSON input'); }
  const result = compare(input);
  console.log(JSON.stringify(result, null, 2));
  if (!result.pass) process.exitCode = 2;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
