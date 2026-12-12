import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { grade, prepare } from '../scripts/delegation-eval.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cliPath = join(root, 'scripts/delegation-eval.mjs');
function workspace(t) {
  const parent = mkdtempSync(join(realpathSync(tmpdir()), 'agent-os-delegation-eval-'));
  t.after(() => rmSync(parent, { recursive: true, force: true }));
  return { parent, target: join(parent, 'pilot') };
}
function cli(args) {
  const result = spawnSync(process.execPath, [cliPath, ...args], { encoding: 'utf8', timeout: 20000 });
  assert.equal(result.error, undefined);
  return { ...result, json: JSON.parse(result.stdout) };
}
const correctPreferences = `export function createPreferences(initial = {}) {
  const valid = value => {
    if (!value || typeof value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw new TypeError('object');
    for (const key of Reflect.ownKeys(value)) {
      if (!['theme', 'notifications', 'volume'].includes(key)) throw new TypeError('key');
      const v = value[key];
      if ((key === 'theme' && !['system', 'light', 'dark'].includes(v)) ||
          (key === 'notifications' && typeof v !== 'boolean') ||
          (key === 'volume' && (!Number.isInteger(v) || v < 0 || v > 100))) throw new TypeError('value');
    }
  };
  valid(initial);
  let state = { theme: 'system', notifications: true, volume: 50, ...initial };
  return {
    snapshot() { return { ...state }; },
    update(patch) { valid(patch); state = { ...state, ...patch }; return { ...state }; }
  };
}
`;
const correctSummary = `export function summarizeRun(records) {
  if (!Array.isArray(records)) throw new TypeError('array');
  const commands = records.map(record => {
    if (!record || typeof record !== 'object' || ![null, Object.prototype].includes(Object.getPrototypeOf(record)) ||
        typeof record.name !== 'string' || record.name.length === 0 ||
        !(record.exitCode === null || (Number.isInteger(record.exitCode) && record.exitCode >= 0 && record.exitCode <= 255)) ||
        ('cancelled' in record && typeof record.cancelled !== 'boolean')) throw new TypeError('record');
    const status = record.exitCode !== null && record.exitCode !== 0 ? 'failed' :
      record.cancelled === true || record.exitCode === null ? 'cancelled' : 'passed';
    return { name: record.name, status, exitCode: record.exitCode };
  });
  const counts = { total: commands.length, passed: 0, failed: 0, cancelled: 0 };
  for (const command of commands) counts[command.status]++;
  const firstFailure = commands.find(command => command.status === 'failed');
  const status = firstFailure ? 'failed' : counts.cancelled ? 'cancelled' : 'passed';
  return { status, exitCode: firstFailure ? firstFailure.exitCode : status === 'cancelled' ? null : 0, counts, commands };
}
`;

test('prepare creates paired cases with identical facts/checks and refuses overwrite', t => {
  const { target } = workspace(t);
  const prepared = prepare(target);
  assert.equal(prepared.cases.length, 4);
  assert.ok(prepared.cases.every(c => c.model === 'gpt-6.3-astra' && c.reasoningEffort === 'medium'));
  const normalize = brief => brief.split('\n').filter(line => !line.startsWith('## ')).join('\n').replace(/\n+/g, '\n').trim();
  for (const [left, right] of [['case-01', 'case-02'], ['case-03', 'case-04']]) {
    const folder = id => join(target, 'cases', id);
    assert.equal(normalize(readFileSync(join(folder(left), 'brief.md'), 'utf8')), normalize(readFileSync(join(folder(right), 'brief.md'), 'utf8')));
    assert.equal(readFileSync(join(folder(left), 'visible-check.mjs'), 'utf8'), readFileSync(join(folder(right), 'visible-check.mjs'), 'utf8'));
    assert.equal(readFileSync(join(folder(left), 'module.mjs'), 'utf8'), readFileSync(join(folder(right), 'module.mjs'), 'utf8'));
  }
  const before = readFileSync(join(target, 'cases', 'case-01', 'module.mjs'), 'utf8');
  assert.throws(() => prepare(target), /existing ROOT/);
  assert.equal(readFileSync(join(target, 'cases', 'case-01', 'module.mjs'), 'utf8'), before);
});

test('optional Low cases are the same preferences task with neutral IDs', t => {
  const { target } = workspace(t);
  const prepared = prepare(target, { low: true });
  assert.equal(prepared.cases.length, 6);
  assert.ok(prepared.cases.slice(4).every(c => c.model === 'gpt-6.3-astra' && c.reasoningEffort === 'low'));
  assert.equal(readFileSync(join(target, 'cases', 'case-01', 'brief.md'), 'utf8'), readFileSync(join(target, 'cases', 'case-05', 'brief.md'), 'utf8'));
});

test('old evaluation manifests remain gradable without allowing changed settings', t => {
  const { target } = workspace(t);
  prepare(target, { terra: true });
  const path = join(target, '.delegation-eval.json');
  const saved = JSON.parse(readFileSync(path, 'utf8'));
  assert.equal(saved.version, 2);
  assert.equal(saved.cases[4].reasoningEffort, 'low');
  saved.cases[0].reasoningEffort = 'high';
  writeFileSync(path, JSON.stringify(saved));
  assert.throws(() => grade(target), /Case manifest was changed/);
  saved.version = 1;
  saved.cases = saved.cases.map(({ id, brief, family }, i) => ({
    id, brief, family, model: i < 4 ? 'gpt-6.1-sol' : 'gpt-6.1-terra',
  }));
  writeFileSync(path, JSON.stringify(saved));
  assert.equal(grade(target, 'case-01').results.length, 1);
});

test('untouched bugs fail behavioral grading despite passing visible checks and Done prose', t => {
  const { target } = workspace(t);
  prepare(target);
  for (const id of ['case-01', 'case-03']) {
    const folder = join(target, 'cases', id);
    const visibleResult = spawnSync(process.execPath, ['visible-check.mjs'], { cwd: folder, encoding: 'utf8' });
    assert.equal(visibleResult.status, 0, visibleResult.stderr);
    writeFileSync(join(folder, 'handoff.md'), 'Done. All requirements accepted.');
    const result = cli(['grade', target, id]);
    assert.equal(result.status, 1);
    assert.equal(result.json.accepted, false);
    const graded = result.json.results[0];
    assert.equal(graded.unchangedSeed, true);
    assert.ok(graded.counts.failed > 0);
    assert.equal(graded.childExitCode, result.status);
    assert.match(readFileSync(join(graded.evidencePath, 'stdout.tap'), 'utf8'), /not ok/);
    assert.equal(JSON.parse(readFileSync(join(graded.evidencePath, 'result.json'), 'utf8')).accepted, false);
    assert.ok(result.stdout.length < 6000);
  }
});

test('independent correct implementations pass every family and preserve result evidence', t => {
  const { target } = workspace(t);
  const prepared = prepare(target, { terra: true });
  for (const spec of prepared.cases) writeFileSync(join(spec.directory, 'module.mjs'), spec.family === 'preferences' ? correctPreferences : correctSummary);
  const result = cli(['grade', target]);
  assert.equal(result.status, 0, result.stdout);
  assert.equal(result.json.accepted, true);
  assert.equal(result.json.results.length, 6);
  for (const graded of result.json.results) {
    assert.equal(graded.counts.failed, 0);
    assert.equal(graded.counts.passed, graded.counts.tests);
    assert.ok(graded.counts.tests >= 5);
    assert.equal(graded.unchangedSeed, false);
    assert.equal(graded.childExitCode, 0);
    assert.equal(graded.childSignal, null);
    assert.ok(graded.durationMs >= 0);
    assert.match(graded.sourceSha256, /^[a-f0-9]{64}$/);
    assert.match(readFileSync(join(graded.evidencePath, 'stdout.tap'), 'utf8'), /# fail 0/);
  }
  assert.ok(result.stdout.length < 10000);
});

test('malformed and unsafe roots, case IDs and modified evaluator fixtures are rejected', t => {
  const { parent, target } = workspace(t);
  assert.throws(() => prepare('relative-path'), /absolute/);
  assert.throws(() => prepare(resolve(target, '..', '..') + '/..'), /traversal/);
  prepare(target);
  assert.throws(() => grade(target, '../case-01'), /Unsafe/);
  assert.throws(() => grade(target, 'case-99'), /Unknown/);
  writeFileSync(join(target, '.evaluator', 'case-01.test.mjs'), 'process.exit(0);');
  assert.throws(() => grade(target, 'case-01'), /fixture was changed/);
  writeFileSync(join(target, '.delegation-eval.json'), '{"kind":"other","version":1,"cases":[]}');
  assert.throws(() => grade(target), /Unrecognized/);
  assert.throws(() => grade(parent), /ENOENT/);
  const malformed = cli(['prepare', join(parent, 'another'), '--unexpected']);
  assert.equal(malformed.status, 2);
});

test('symlink/junction roots are refused rather than following targets', t => {
  const { parent, target } = workspace(t);
  const link = join(parent, 'redirect');
  try { symlinkSync(parent, link, process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) { if (['EPERM', 'EACCES'].includes(error.code)) return t.skip('Host does not permit test symlinks.'); throw error; }
  assert.throws(() => prepare(join(link, 'pilot')), /Symlink/);
  prepare(target);
  const modulePath = join(target, 'cases', 'case-01', 'module.mjs');
  rmSync(modulePath);
  try { symlinkSync(join(target, 'cases', 'case-02', 'module.mjs'), modulePath, 'file'); }
  catch (error) { if (['EPERM', 'EACCES'].includes(error.code)) return; throw error; }
  assert.throws(() => grade(target, 'case-01'), /Symlink/);
});

test('worker process failure keeps nonzero child status and never accepts empty TAP', t => {
  const { target } = workspace(t);
  prepare(target);
  writeFileSync(join(target, 'cases', 'case-01', 'module.mjs'), 'process.exit(7);');
  const result = cli(['grade', target, 'case-01']);
  assert.notEqual(result.status, 0);
  assert.equal(result.json.accepted, false);
  const graded = result.json.results[0];
  // Node's test runner wraps the module process; preserve its actual runner status.
  assert.equal(result.status, graded.childExitCode);
  assert.ok(graded.counts.failed > 0 || graded.counts.tests === 0);
});

test('early successful process exit cannot bypass the complete acceptance set', t => {
  const { target } = workspace(t);
  prepare(target);
  writeFileSync(join(target, 'cases', 'case-01', 'module.mjs'), 'process.exit(0);');
  const result = cli(['grade', target, 'case-01']);
  assert.equal(result.status, 1);
  assert.equal(result.json.accepted, false);
  assert.equal(result.json.results[0].childExitCode, 0);
  assert.notEqual(result.json.results[0].counts.tests, result.json.results[0].expectedTests);
});
