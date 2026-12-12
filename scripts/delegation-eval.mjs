#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, parse, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const VERSION = 2;
const specs = [
  { id: 'case-01', family: 'preferences', brief: 'flat', model: 'gpt-6.3-astra', reasoningEffort: 'medium' },
  { id: 'case-02', family: 'preferences', brief: 'structured', model: 'gpt-6.3-astra', reasoningEffort: 'medium' },
  { id: 'case-03', family: 'summary', brief: 'flat', model: 'gpt-6.3-astra', reasoningEffort: 'medium' },
  { id: 'case-04', family: 'summary', brief: 'structured', model: 'gpt-6.3-astra', reasoningEffort: 'medium' },
  { id: 'case-05', family: 'preferences', brief: 'flat', model: 'gpt-6.3-astra', reasoningEffort: 'low' },
  { id: 'case-06', family: 'preferences', brief: 'structured', model: 'gpt-6.3-astra', reasoningEffort: 'low' },
];
const contracts = {
  preferences: [
    ['Outcome', 'Implement createPreferences(initial = {}) in module.mjs. It returns snapshot() and update(patch). Defaults are theme: "system", notifications: true, volume: 50.'],
    ['Requirements', 'Initial and patch values must be plain objects (Object.prototype or null prototype), not arrays or null. Only theme, notifications and volume are allowed. Theme is "system", "light" or "dark"; notifications is boolean; volume is an integer from 0 to 100. Invalid initial values or patches throw TypeError.'],
    ['Requirements', 'Initial fields override defaults, preserving false and zero. update merges valid fields and returns the new snapshot. Every snapshot is a defensive copy. Mutating a returned snapshot cannot change internal state.'],
    ['Requirements', 'Invalid patches are atomic: no field changes when any field is invalid or unknown. Do not mutate initial objects or patches. Valid empty objects are allowed.'],
    ['Context', 'Confirmed: the seed uses truthy fallback and exposes state. The visible check covers only an ordinary update. Hypothesis, not diagnosis: fallback handling may explain loss of false values; inspect all requirements rather than applying that fix alone.'],
  ],
  summary: [
    ['Outcome', 'Implement summarizeRun(records) in module.mjs. Return exactly {status, exitCode, counts: {total, passed, failed, cancelled}, commands: [{name, status, exitCode}]}, preserving command order.'],
    ['Requirements', 'records is an array of plain objects (Object.prototype or null prototype). name is a nonempty string. exitCode is required and is null or an integer from 0 to 255. cancelled is optional boolean. Invalid input throws TypeError. Extra record fields are allowed but never copied to output.'],
    ['Requirements', 'A command with a nonzero exitCode is failed, even if cancelled is true. Otherwise cancelled true or exitCode null means cancelled; otherwise passed. Preserve each command exitCode, including null.'],
    ['Requirements', 'The run is failed if any command failed, and its exitCode is the first nonzero code in input order. Otherwise any cancellation makes the run cancelled with exitCode null; otherwise it is passed with exitCode 0. Empty input is passed. Counts reflect command statuses.'],
    ['Requirements', 'Do not mutate input arrays or records. Return fresh output objects/arrays. Exclude rawLog and all extra input fields from every output object.'],
    ['Context', 'Confirmed: the seed normalizes missing/nonzero outcomes and spreads raw records. The visible check covers only one successful command. Hypothesis, not diagnosis: truthiness may explain null handling; inspect failure precedence and immutability independently.'],
  ],
};
const shared = [
  ['Ownership and dependencies', 'You exclusively own module.mjs in this case. You may read brief.md, visible-check.mjs and module.mjs in this case only; do not read outside the case or change other files. No installs, network, services, commits or other agents. The public interface above is fixed; no upstream input is missing. The lead owns acceptance and integration.'],
  ['Method and verification', 'Choose your implementation and reasoning methods. Use only the built-in Node runtime. Run node visible-check.mjs. This is a minimal visible check, not complete acceptance. Do not edit the visible check.'],
  ['Handoff', 'Return a ready-for-integration handoff with the case/module identity, changed behavior, exact check command and result, remaining uncertainty and next lead action. Passing visible checks or writing "Done" does not establish acceptance. Use readable prose, normal spaces and grouped evidence; send changed information at decisions or blockers.'],
];
const seeds = {
  preferences: `export function createPreferences(initial = {}) {
  const state = { theme: initial.theme || 'system', notifications: initial.notifications || true, volume: initial.volume || 50 };
  return { snapshot: () => state, update(patch) { Object.assign(state, patch); return state; } };
}
`,
  summary: `export function summarizeRun(records) {
  const commands = records.map(record => ({ ...record, status: 'passed', exitCode: record.exitCode || 0 }));
  return { status: 'passed', exitCode: 0, counts: { total: records.length, passed: records.length, failed: 0, cancelled: 0 }, commands };
}
`,
};
const visible = {
  preferences: `import assert from 'node:assert/strict';
import { createPreferences } from './module.mjs';
assert.equal(createPreferences().update({ theme: 'dark' }).theme, 'dark');
console.log('Visible ordinary-update check passed.');
`,
  summary: `import assert from 'node:assert/strict';
import { summarizeRun } from './module.mjs';
assert.equal(summarizeRun([{ name: 'build', exitCode: 0 }]).status, 'passed');
console.log('Visible successful-command check passed.');
`,
};

function sha(text) { return createHash('sha256').update(text).digest('hex'); }
function safeRoot(value) {
  if (typeof value !== 'string' || !isAbsolute(value) || value.includes('\0') ||
      value.split(/[\\/]/).some(part => part === '..')) throw new Error('ROOT must be an absolute path without traversal.');
  const root = resolve(value);
  if (root === parse(root).root) throw new Error('Filesystem root is unsafe.');
  checkLinks(root);
  return root;
}
function checkLinks(path) {
  for (let current = path; ; current = dirname(current)) {
    if (existsSync(current) && lstatSync(current).isSymbolicLink()) throw new Error('Symlink/junction targets are unsafe.');
    if (current === dirname(current)) break;
  }
}
function writeNew(path, content) { writeFileSync(path, content, { encoding: 'utf8', flag: 'wx' }); }
function briefFor(spec) {
  const paragraphs = [...contracts[spec.family], ...shared];
  if (spec.brief === 'flat') return paragraphs.map(([, text]) => text).join('\n\n') + '\n';
  return paragraphs.map(([heading, text]) => `## ${heading}\n\n${text}`).join('\n\n') + '\n';
}
function acceptanceFor(family) {
  const header = `import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const candidate = await import(process.env.CANDIDATE_URL);
test('candidate is not the untouched seed', () => {
  assert.notEqual(readFileSync(fileURLToPath(process.env.CANDIDATE_URL), 'utf8'), ${JSON.stringify(seeds[family])});
});
`;
  if (family === 'preferences') return header + `
const { createPreferences } = candidate;
test('defaults and false/zero values survive', () => {
  assert.deepEqual(createPreferences().snapshot(), { theme: 'system', notifications: true, volume: 50 });
  assert.deepEqual(createPreferences({ notifications: false, volume: 0 }).snapshot(), { theme: 'system', notifications: false, volume: 0 });
});
test('valid updates merge and return independent snapshots', () => {
  const initial = Object.freeze({ theme: 'light' });
  const store = createPreferences(initial);
  const patch = Object.freeze({ notifications: false, volume: 0 });
  const result = store.update(patch);
  assert.deepEqual(result, { theme: 'light', notifications: false, volume: 0 });
  result.theme = 'dark';
  const other = store.snapshot(); other.volume = 99;
  assert.deepEqual(store.snapshot(), { theme: 'light', notifications: false, volume: 0 });
  assert.deepEqual(initial, { theme: 'light' }); assert.deepEqual(patch, { notifications: false, volume: 0 });
  assert.deepEqual(store.update({}), store.snapshot());
});
test('invalid patches are rejected without partial writes', () => {
  const store = createPreferences();
  for (const patch of [{ theme: 'dark', volume: -1 }, { notifications: false, extra: 1 },
      { theme: 'bad' }, { notifications: 0 }, { volume: 0.5 }, { volume: 101 },
      null, [], 'bad', new Date()]) {
    const before = store.snapshot();
    assert.throws(() => store.update(patch), TypeError);
    assert.deepEqual(store.snapshot(), before);
  }
});
test('initial validation and null-prototype objects', () => {
  for (const initial of [null, [], false, new Date(), { extra: 1 }, { volume: NaN }, { theme: null }, { notifications: 'false' }]) {
    assert.throws(() => createPreferences(initial), TypeError);
  }
  const store = createPreferences(Object.assign(Object.create(null), { volume: 0 }));
  assert.equal(store.update(Object.assign(Object.create(null), { notifications: false })).notifications, false);
});
`;
  return header + `
const { summarizeRun } = candidate;
test('empty and passing runs have exact shape', () => {
  assert.deepEqual(summarizeRun([]), { status: 'passed', exitCode: 0, counts: { total: 0, passed: 0, failed: 0, cancelled: 0 }, commands: [] });
  assert.deepEqual(summarizeRun([{ name: 'build', exitCode: 0 }]), { status: 'passed', exitCode: 0, counts: { total: 1, passed: 1, failed: 0, cancelled: 0 }, commands: [{ name: 'build', status: 'passed', exitCode: 0 }] });
});
test('nonzero failures prevail and retain the first code', () => {
  const result = summarizeRun([{ name: 'stop', exitCode: null }, { name: 'test', exitCode: 7, cancelled: true }, { name: 'lint', exitCode: 2 }]);
  assert.deepEqual(result, { status: 'failed', exitCode: 7, counts: { total: 3, passed: 0, failed: 2, cancelled: 1 }, commands: [
    { name: 'stop', status: 'cancelled', exitCode: null }, { name: 'test', status: 'failed', exitCode: 7 }, { name: 'lint', status: 'failed', exitCode: 2 }] });
});
test('cancellations preserve null and zero and dominate success', () => {
  const result = summarizeRun([{ name: 'a', exitCode: 0 }, { name: 'b', exitCode: 0, cancelled: true }, { name: 'c', exitCode: null }]);
  assert.equal(result.status, 'cancelled'); assert.equal(result.exitCode, null);
  assert.deepEqual(result.counts, { total: 3, passed: 1, failed: 0, cancelled: 2 });
  assert.deepEqual(result.commands.map(x => x.exitCode), [0, 0, null]);
});
test('input is immutable and raw logs/extra fields stay out', () => {
  const record = Object.freeze({ name: 'build', exitCode: 0, rawLog: 'private raw log', extra: { secret: true } });
  const records = Object.freeze([record]); const before = JSON.stringify(records);
  const first = summarizeRun(records); first.commands[0].name = 'changed'; first.counts.passed = 99;
  const second = summarizeRun(records);
  assert.equal(JSON.stringify(records), before);
  assert.deepEqual(second.commands, [{ name: 'build', status: 'passed', exitCode: 0 }]);
  assert.deepEqual(Object.keys(second).sort(), ['commands', 'counts', 'exitCode', 'status']);
  assert.deepEqual(Object.keys(second.counts).sort(), ['cancelled', 'failed', 'passed', 'total']);
  assert.equal(second.counts.passed, 1);
});
test('invalid input is rejected and null-prototype records work', () => {
  for (const input of [null, {}, 'bad', [null], [[]], [{ name: '', exitCode: 0 }],
      [{ name: 1, exitCode: 0 }], [{ name: 'a' }], [{ name: 'a', exitCode: -1 }],
      [{ name: 'a', exitCode: 256 }], [{ name: 'a', exitCode: 0.5 }], [{ name: 'a', exitCode: 0, cancelled: 1 }]]) {
    assert.throws(() => summarizeRun(input), TypeError);
  }
  assert.equal(summarizeRun([Object.assign(Object.create(null), { name: 'a', exitCode: 0 })]).status, 'passed');
});
`;
}

export function prepare(target, { terra = false, low = terra } = {}) {
  const root = safeRoot(target);
  if (existsSync(root)) throw new Error('Refusing existing ROOT; use a fresh task-owned directory.');
  const selected = specs.slice(0, low ? 6 : 4);
  mkdirSync(root, { recursive: true });
  mkdirSync(join(root, 'cases'));
  mkdirSync(join(root, '.evaluator'));
  mkdirSync(join(root, '.evaluator', 'results'));
  for (const spec of selected) {
    const folder = join(root, 'cases', spec.id);
    mkdirSync(folder);
    writeNew(join(folder, 'brief.md'), briefFor(spec));
    writeNew(join(folder, 'module.mjs'), seeds[spec.family]);
    writeNew(join(folder, 'visible-check.mjs'), visible[spec.family]);
    writeNew(join(root, '.evaluator', `${spec.id}.test.mjs`), acceptanceFor(spec.family));
  }
  writeNew(join(root, '.delegation-eval.json'), JSON.stringify({ kind: 'agent-os-delegation-eval', version: VERSION, cases: selected }, null, 2) + '\n');
  return { root, cases: selected.map(spec => ({ ...spec, directory: join(root, 'cases', spec.id), briefPath: join(root, 'cases', spec.id, 'brief.md') })),
    limits: 'Local behavioral pilot only. Worker read/write boundaries require host enforcement. No usage or token savings are inferred.' };
}
function load(target) {
  const root = safeRoot(target);
  const manifestPath = join(root, '.delegation-eval.json');
  checkLinks(manifestPath);
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(manifest.kind, 'agent-os-delegation-eval', 'Unrecognized evaluation root.');
  assert.ok([1, VERSION].includes(manifest.version), 'Unsupported evaluation version.');
  assert.ok(Array.isArray(manifest.cases) && [4, 6].includes(manifest.cases.length), 'Malformed cases.');
  // Prior receipts remain gradable. Never dispatch these historical settings.
  const expected = specs.slice(0, manifest.cases.length);
  const legacy = ({ id, family, brief }, i) => ({ id, family, brief, model: i < 4 ? 'gpt-6.1-sol' : 'gpt-6.1-terra' });
  assert.deepEqual(manifest.cases, manifest.version === 1 ? expected.map(legacy) : expected, 'Case manifest was changed.');
  return { root, cases: manifest.cases };
}
function tapCounts(tap) {
  const count = key => Number(tap.match(new RegExp('^# ' + key + ' (\\d+)\\s*$', 'm'))?.[1] ?? 0);
  return { tests: count('tests'), passed: count('pass'), failed: count('fail'), cancelled: count('cancelled'), skipped: count('skipped') };
}
export function grade(target, caseId) {
  const { root, cases } = load(target);
  if (caseId !== undefined && !/^case-\d{2}$/.test(caseId)) throw new Error('Unsafe case identifier.');
  const selected = caseId === undefined ? cases : cases.filter(spec => spec.id === caseId);
  if (!selected.length) throw new Error('Unknown case identifier.');
  const results = [];
  for (const spec of selected) {
    const modulePath = join(root, 'cases', spec.id, 'module.mjs');
    const fixturePath = join(root, '.evaluator', `${spec.id}.test.mjs`);
    const resultsPath = join(root, '.evaluator', 'results');
    for (const path of [modulePath, fixturePath, resultsPath]) checkLinks(path);
    assert.equal(readFileSync(fixturePath, 'utf8'), acceptanceFor(spec.family), 'Acceptance fixture was changed.');
    const source = readFileSync(modulePath, 'utf8');
    const evidencePath = join(resultsPath, `${spec.id}-${randomUUID()}`);
    mkdirSync(evidencePath);
    const stdoutFd = openSync(join(evidencePath, 'stdout.tap'), 'wx');
    const stderrFd = openSync(join(evidencePath, 'stderr.log'), 'wx');
    const startedAt = new Date().toISOString();
    const begin = performance.now();
    let child;
    try {
      child = spawnSync(process.execPath, ['--test', '--test-reporter=tap', fixturePath], {
        cwd: join(root, 'cases', spec.id), timeout: 15000,
        stdio: ['ignore', stdoutFd, stderrFd],
        env: { CANDIDATE_URL: pathToFileURL(modulePath).href,
          ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}) },
      });
    } finally { closeSync(stdoutFd); closeSync(stderrFd); }
    const durationMs = Math.round(performance.now() - begin);
    const stdout = readFileSync(join(evidencePath, 'stdout.tap'), 'utf8');
    const counts = tapCounts(stdout);
    const expectedTests = spec.family === 'preferences' ? 5 : 6;
    const unchangedSeed = source === seeds[spec.family];
    const accepted = child.status === 0 && !child.error && !unchangedSeed && counts.tests === expectedTests &&
      counts.failed === 0 && counts.cancelled === 0 && counts.skipped === 0 && counts.passed === counts.tests;
    const result = { case: spec.id, accepted, counts, expectedTests, childExitCode: child.status, childSignal: child.signal,
      error: child.error ? { code: child.error.code, message: child.error.message } : null,
      unchangedSeed, sourceSha256: sha(source), startedAt, durationMs, evidencePath };
    writeNew(join(evidencePath, 'result.json'), JSON.stringify(result, null, 2) + '\n');
    results.push(result);
  }
  const failed = results.find(result => !result.accepted);
  return { accepted: !failed, exitCode: failed ? (Number.isInteger(failed.childExitCode) && failed.childExitCode > 0 ? failed.childExitCode : 1) : 0,
    results, limits: 'Acceptance checks behavior, not worker prose. durationMs measures grader runtime only; collect actual worker model/effort, usage and latency separately by case ID. No automatic retries.' };
}
function main(args) {
  const [action, target, option, ...extra] = args;
  if (!target || extra.length || !['prepare', 'grade'].includes(action) ||
      (action === 'prepare' && option !== undefined && !['--low', '--terra'].includes(option))) throw new Error('Usage: delegation-eval.mjs prepare ROOT [--low] | grade ROOT [case-XX]');
  const report = action === 'prepare' ? prepare(target, { low: option !== undefined }) : grade(target, option);
  process.stdout.write(JSON.stringify(report) + '\n');
  return report.exitCode ?? 0;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { process.exitCode = main(process.argv.slice(2)); }
  catch (error) { process.stdout.write(JSON.stringify({ error: error.message }) + '\n'); process.exitCode = 2; }
}
