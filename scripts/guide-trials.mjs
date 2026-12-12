// Measure delivered instruction text only. These are local retrieval tasks with
// predetermined routes, not model decisions or estimates of provider usage.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { evaluate } from './context-evaluation.mjs';

const root = new URL('../', import.meta.url);
const digest = text => createHash('sha256').update(text).digest('hex');
const read = path => readFileSync(new URL(path, root), 'utf8').replaceAll('\r\n', '\n');
const manifest = key => JSON.parse(read(`manifest/${key}.json`))[key];

function source() {
  const profile = manifest('profiles').find(row => row.id === 'strict-portable');
  const paths = new Map(manifest('policies').map(row => [row.id, row.path]));
  return profile.policies.map(id => read(paths.get(id)).trim()).join('\n\n');
}

// Select whole source clauses independently of the guide's routing table.
// Missing/ambiguous anchors are errors, never silently dropped requirements.
function scenarios(full) {
  const clauses = full.split(/\n(?=- |# |## )/).map(s => s.trim());
  function clause(anchor) {
    const matches = clauses.filter(s => s.includes(anchor));
    if (matches.length !== 1) throw new Error(`Expected one source clause for "${anchor}", found ${matches.length}`);
    return [anchor, matches[0]];
  }
  const always = Object.fromEntries(['Memory is disabled', 'Prefer registered CLIs',
    'Proceed autonomously when', 'does not by itself require orchestration',
    'Keep the run off until'].map(clause));
  for (const name of ['External Actions', 'Secrets', 'Freshness', 'Focus Protection']) {
    const section = full.split(/(?=^# )/m).find(s => s.startsWith(`# ${name}\n`));
    if (!section) throw new Error(`Missing source policy: ${name}`);
    always[name] = section.trim();
  }
  const topics = {
    implementation: ['choose test ownership', '**Require independent review**', 'When reporting verification',
      'For every new implementation project', 'Apply `trunk-finish`'],
    projects: ['Codex owns project organization', 'Use only supported installed capabilities'],
    coordination: ['eight Codex App chats', 'When delegated work requires', 'Never select Ultra'],
    maintenance: ['Mandatory command-registry step', 'read `tool-routing`', 'configured twin audit'],
  };
  return [
    ['routine', []],
    ['coding', ['implementation']],
    ['multi-agent', ['implementation', 'projects', 'coordination']],
    ['cli-maintenance', ['implementation', 'maintenance']],
    ['security-actions', []],
    ['archive', []],
    ['release', ['implementation', 'coordination']],
  ].map(([name, routes]) => ({
    name, routes, always,
    required: Object.fromEntries(routes.flatMap(route => topics[route].map(clause))),
  }));
}

// Both views must carry these cues before any route is chosen. Use independent
// expectations, not the same manifest that produced the candidate brief.
const cues = {
  implementation: [/choose test ownership/i, /require independent review/i, /persisted-data/i,
    /trunk-finish/, /no-push/, /never (?:bypass protections or )?force-push/i],
  maintenance: [/Awareness HUD/, /refresh and verify|refresh the page and verify/i, /configured (?:owner )?twin audit/i,
    /every configured Agent OS environment/i, /without (?:asking for )?routine human/i, /daily drift check/i, /fortnightly skill audit/i],
  coordination: [/eight (?:active )?Codex App chats/i, /gpt-6.1-sol/, /gpt-6.3-astra/, /Mikmak/, /never (?:select|use) Ultra/i],
  projects: [/verify (?:actual project )?membership/i, /supported (?:installed capabilities|controls)/i],
  supervision: [/fresh independent final auditor/i, /explicit (?:human approval|approval of the concrete target)/i,
    /before dispatch and execution/i],
  automation: [/Codex App automations/, /thread heartbeat/, /stop condition/, /verify (?:the stopped state|when done)/],
  resources: [/\.noindex/, /trashness/, /(?:approval|authorization).{0,100}closing user apps|close a user application.{0,140}authorization/i],
  evidence: [/repeated (?:representative )?matched/, /account.{0,35}evidence/, /explicit opt-in/],
  ui: [/Browser Use or Computer Use/, /peekaboo/],
  research: [/credible alternatives/, /current installed interface/, /authoritative documentation/],
};
const cueCriteria = Object.values(cues).flat().map(String);

function startupGaps(startup) {
  const plain = startup.replace(/[*`]/g, "").replace(/\s+/g, " ");
  return Object.entries(cues).flatMap(([topic, required]) =>
    required.filter(pattern => !pattern.test(plain)).map(pattern => `${topic} cue ${pattern}`));
}

function guide(topic) {
  const args = topic ? ['--topic', topic] : ['--brief'];
  const run = spawnSync(process.execPath, ['bootstrap/cli.mjs', 'guide', ...args], {
    cwd: fileURLToPath(root), encoding: 'utf8', windowsHide: true, timeout: 30000,
  });
  if (run.status !== 0 || !run.stdout.trim() || run.stderr)
    throw new Error(`Check guide ${args.join(' ')}: ${run.error?.code ?? run.signal ?? `exit ${run.status}, expected clean stdout`}`);
  return run.stdout;
}

function reduction(baseline, candidate, minimumPercent) {
  return { baseline, candidate, minimumPercent, reductionPercent: +(100 * (1 - candidate / baseline)).toFixed(2),
    passed: candidate * 100 <= baseline * (100 - minimumPercent) };
}

export function runGuideTrials(fetch = guide) {
  const full = source();
  const tasks = scenarios(full);
  const state = digest(full);
  const cases = [];
  const failures = [];
  const repetitions = 3;
  let maxStartup = 0;
  for (let pass = 1; pass <= repetitions; pass++) {
    for (const { name, routes, always, required } of tasks) {
      const id = `${name}-${pass}`;
      const criteria = digest(JSON.stringify({ name, always, required, cueCriteria }));
      const order = cases.length % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate'];
      const row = { id, state, criteria, kind: 'research', order, routes };
      for (const arm of order) {
        const begin = performance.now();
        const parts = arm === 'baseline' ? [source()] : [fetch(), ...routes.map(topic => fetch(topic))];
        const bytes = parts.map(part => Buffer.byteLength(part));
        if (arm === 'candidate') maxStartup = Math.max(maxStartup, bytes[0]);
        const startup = parts[0].replaceAll('\r\n', '\n');
        const delivered = parts.join('\n').replaceAll('\r\n', '\n');
        const missing = (rules, text) => Object.keys(rules).filter(key => !text.includes(rules[key]));
        const lost = [...startupGaps(startup), ...missing(always, startup), ...missing(required, delivered)];
        if (lost.length) failures.push(`${id} ${arm} missing: ${lost.join(', ')}`);
        if (source() !== full || (arm === 'baseline' && startup !== full))
          throw new Error(`${id} ${arm}: policy changed during measurement`);
        const latencyMs = Math.ceil(performance.now() - begin);
        row[arm] = {
          state, criteria, host: 'local-node', wallLatencyMs: latencyMs, bytes, hashes: parts.map(digest),
          // Synchronous retrieval. A timeout or error aborts the entire trial.
          checks: { fresh: true, correct: !lost.length, signalPreserved: !lost.length, onTime: true },
          failures: lost.length ? ['wrong', 'noisy'] : [],
          actors: [{ id: 'executor', calls: parts.length, visibleBytes: bytes.reduce((a, b) => a + b),
            retries: 0, rework: 0, latencyMs }],
        };
      }
      cases.push(row);
    }
  }
  const evidence = { version: 1, mode: 'measured', cases };
  const { baseline, candidate } = evaluate(evidence).totals;
  const startup = reduction(Buffer.byteLength(full), maxStartup, 50);
  const aggregate = reduction(baseline.visibleBytes, candidate.visibleBytes, 20);
  if (!startup.passed) failures.push('Startup reduction below 50%');
  if (!aggregate.passed) failures.push('Aggregate reduction including follow-ups below 20%');
  const summary = { passed: failures.length === 0, metric: 'instruction-utf8-bytes', repetitions,
    pairs: cases.length, accepted: { baseline: baseline.accepted, candidate: candidate.accepted },
    startup, aggregate, failures };
  return { ...evidence, summary };
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    const args = process.argv.slice(2);
    if (args.length && (args.length !== 1 || args[0] !== '--evidence'))
      throw new Error('Usage: node scripts/guide-trials.mjs [--evidence]');
    const result = runGuideTrials();
    console.log(JSON.stringify(args.length ? result : result.summary));
    if (!result.summary.passed) process.exitCode = 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
