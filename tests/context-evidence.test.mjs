import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { appendFile, chmod, copyFile, lstat, mkdtemp, mkdir, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { canonical, freshness } from '../bootstrap/context/evidence/common.mjs';
import { assessNodeTests } from '../bootstrap/context/evidence/node-tap.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// Hosted Windows runners have timed out while launching these fixtures.
// Bound the outer harness separately from the command deadlines under test.
const hostedWindows = process.platform === 'win32' && process.env.GITHUB_ACTIONS === 'true';
const script = join(root, 'bootstrap/context/evidence/index.mjs');
const sha256 = value => createHash('sha256').update(value).digest('hex');

function cli(args) {
  const env = { ...process.env };
  // These fixtures launch an independent test process; inheriting the current
  // runner's child marker would suppress the nested Node test invocation.
  delete env.NODE_TEST_CONTEXT;
  const processResult = spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: 'utf8', maxBuffer: 1024 * 1024, timeout: hostedWindows ? 60_000 : 15_000, env });
  assert.ifError(processResult.error);
  assert.equal(processResult.signal, null, processResult.stderr);
  let json;
  try { json = JSON.parse(processResult.stdout); } catch { assert.fail(`Invalid JSON: ${processResult.stdout}\n${processResult.stderr}`); }
  return { status: processResult.status, json };
}

function git(cwd, args) {
  const result = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
}

async function fixture(t) {
  const temporary = await mkdtemp(join(tmpdir(), 'agent-os-evidence-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cwd = join(temporary, 'repo'), store = join(temporary, 'private');
  await mkdir(cwd); await mkdir(store, { mode: 0o700 }); await mkdir(join(store, 'sandbox'));
  await writeFile(join(cwd, 'input.txt'), 'version one\n');
  await writeFile(join(cwd, 'unrelated.txt'), 'unrelated\n');
  git(cwd, ['init', '-q']); git(cwd, ['add', '.']);
  git(cwd, ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Fixture']);
  return { temporary, cwd, store, input: join(cwd, 'input.txt') };
}

async function manifest(f, name, content) {
  const path = join(f.temporary, `${name}.json`);
  await writeFile(path, JSON.stringify(content));
  return path;
}

function capture(f, source, additional = []) {
  return { ...cli(['capture', '--store', f.store, '--cwd', f.cwd, '--input', f.input, '--scope', 'fixture', ...additional, '--', process.execPath, '-e', source]), expected: { cwd: f.cwd, argv: [process.execPath, '-e', source], inputs: [f.input] } };
}

test('capture preserves real exit, full logs and invocation-start source identity', async t => {
  const f = await fixture(t);
  const result = capture(f, "console.log('stdout data'); console.error('warning: cleanup'); console.error('fatal: decisive failure'); process.exitCode=7");
  assert.equal(result.status, 7);
  assert.equal(result.json.success, false);
  assert.equal(result.json.primaryFailure, 'fatal: decisive failure');
  const record = JSON.parse(await readFile(result.json.evidence, 'utf8'));
  assert.equal(record.identity.source.tree.length, 40);
  assert.equal(record.identity.source.dirty, false);
  assert.equal(record.identity.runtime.node, process.version);
  assert.equal(record.identity.executable.available, true);
  assert.equal(record.identity.executable.resolved, process.execPath);
  assert.equal(record.identity.executable.sha256, sha256(await readFile(process.execPath)));
  assert.equal(record.identity.argv[0], process.execPath);
  assert.equal(record.dependencies.entries[0].sha256, sha256('version one\n'));
  assert.equal(await readFile(result.json.logs.stderr.path, 'utf8'), 'warning: cleanup\nfatal: decisive failure\n');
  assert.ok((await readdir(f.store)).includes(`${result.json.id}.start.json`));
  const drilldown = cli(['inspect', '--store', f.store, '--id', result.json.id, '--stream', 'stderr', '--lines', '1']);
  assert.equal(drilldown.status, 0);
  assert.equal(drilldown.json.detail.content, 'warning: cleanup\n');
  assert.equal(drilldown.json.detail.truncated, true);
});

test('capture reports spawn errors and timeout signals without claiming success', async t => {
  const f = await fixture(t);
  const missing = cli(['capture', '--store', f.store, '--cwd', f.cwd, '--input', f.input, '--', join(f.temporary, 'missing-executable')]);
  assert.equal(missing.status, 127);
  assert.equal(missing.json.result.spawnError.code, 'ENOENT');
  assert.notEqual(missing.json.result.exitCode, 0);
  const timed = capture(f, 'setInterval(() => {}, 1000)', ['--timeout-ms', '100']);
  assert.notEqual(timed.status, 0);
  assert.equal(timed.json.success, false);
  assert.equal(timed.json.result.timedOut, true);
  assert.ok(timed.json.result.signal || timed.json.result.exitCode !== 0);
});

test('reuse survives unrelated changes and invalidates relevant dependencies', async t => {
  const f = await fixture(t), result = capture(f, "console.log('ok')");
  assert.equal(result.status, 0);
  await writeFile(join(f.cwd, 'unrelated.txt'), 'changed\n');
  const reusable = cli(['reuse', '--store', f.store, '--id', result.json.id]);
  assert.equal(reusable.status, 0);
  assert.equal(reusable.json.state, 'reusable');
  await writeFile(f.input, 'version two\n');
  const historical = cli(['reconcile', '--store', f.store, '--id', result.json.id]);
  assert.equal(historical.status, 1);
  assert.equal(historical.json.state, 'historical');
  assert.match(historical.json.reconciliation, /^reconcile-/);
});

test('changing inputs during execution makes a successful capture ineligible for reuse', async t => {
  const f = await fixture(t);
  const result = capture(f, "require('node:fs').writeFileSync('input.txt', 'mutated by command')");
  assert.equal(result.status, 0);
  assert.equal(result.json.inputsStable, false);
  const reused = cli(['reuse', '--store', f.store, '--id', result.json.id]);
  assert.equal(reused.status, 1);
  assert.match(reused.json.reason, /during execution/);
});

test('capture logs and receipt tampering fail integrity checks', async t => {
  const f = await fixture(t), result = capture(f, "console.log('original')");
  await writeFile(result.json.logs.stdout.path, 'forged\n');
  const reuse = cli(['reuse', '--store', f.store, '--id', result.json.id]);
  assert.equal(reuse.status, 1);
  assert.equal(reuse.json.state, 'needs-reconciliation');
  assert.match(reuse.json.reason, /Log integrity/);
  const receipt = JSON.parse(await readFile(result.json.evidence, 'utf8'));
  receipt.success = false;
  await writeFile(result.json.evidence, JSON.stringify(receipt));
  const inspect = cli(['inspect', '--store', f.store, '--id', result.json.id]);
  assert.equal(inspect.status, 2);
  assert.match(inspect.json.error, /Receipt integrity/);
});

test('acceptance reports denominators, exact approved skips, and exercised coverage', async t => {
  const f = await fixture(t), passing = capture(f, "console.log('passed')");
  const value = { scope: 'fixture', gates: [{ id: 'unit', kind: 'process', receipt: passing.json.id, expected: passing.expected }, { id: 'remote', status: 'skip', approval: { by: 'owner', reference: 'request:17', reason: 'Local-only task', gate: 'remote', scope: 'fixture' } }], coverage: { required: ['ordinary-path'], covered: [{ id: 'ordinary-path', gate: 'unit' }] } };
  const path = await manifest(f, 'accept', value);
  const accepted = cli(['accept', '--store', f.store, '--manifest', path]);
  assert.equal(accepted.status, 0);
  assert.deepEqual(accepted.json.counts, { gates: 2, required: 2, passed: 1, approvedSkips: 1, failed: 0, requiredFailed: 0, coverageRequired: 1, covered: 1 });
  value.coverage.covered[0].gate = 'remote';
  await writeFile(path, JSON.stringify(value));
  const skippedCoverage = cli(['accept', '--store', f.store, '--manifest', path]);
  assert.equal(skippedCoverage.status, 1);
  assert.deepEqual(skippedCoverage.json.missingCoverage, ['ordinary-path']);
  value.coverage.covered[0].gate = 'unit'; delete value.gates[1].approval;
  await writeFile(path, JSON.stringify(value));
  const unapproved = cli(['accept', '--store', f.store, '--manifest', path]);
  assert.equal(unapproved.status, 1);
  assert.match(unapproved.json.primaryFailure, /Skip lacks/);
});

test('acceptance rejects empty gates, missing coverage and stale passing evidence', async t => {
  const f = await fixture(t), passing = capture(f, '');
  const value = { scope: 'fixture', gates: [], coverage: { required: ['contract'], covered: [] } };
  const path = await manifest(f, 'bad-accept', value);
  assert.equal(cli(['accept', '--store', f.store, '--manifest', path]).status, 2);
  value.gates = [{ id: 'gate', kind: 'process', receipt: passing.json.id, expected: passing.expected }]; value.coverage.covered = [{ id: 'contract', gate: 'gate' }];
  await writeFile(f.input, 'new source'); await writeFile(path, JSON.stringify(value));
  const stale = cli(['accept', '--store', f.store, '--manifest', path]);
  assert.equal(stale.status, 1);
  assert.equal(stale.json.counts.passed, 0);
});

test('negative searches cover the full declared scope and invalidate on added files', async t => {
  const f = await fixture(t), directory = join(f.cwd, 'corpus');
  await mkdir(directory); await writeFile(join(directory, 'one.txt'), 'no match here');
  const negative = cli(['search', '--store', f.store, '--path', directory, '--query', 'needle']);
  assert.equal(negative.status, 0);
  assert.equal(negative.json.search.negative, true);
  assert.equal(negative.json.search.complete, true);
  assert.equal(cli(['reuse', '--store', f.store, '--id', negative.json.id]).status, 0);
  await writeFile(join(directory, 'new.txt'), 'needle\nneedle\n');
  assert.equal(cli(['reuse', '--store', f.store, '--id', negative.json.id]).status, 1);
  const positive = cli(['search', '--store', f.store, '--path', directory, '--query', 'needle', '--max-matches', '1']);
  assert.equal(positive.json.search.matchingLines, 2);
  assert.equal(positive.json.search.matchesOmitted, 1);
  const bounded = cli(['search', '--store', f.store, '--path', directory, '--query', 'needle', '--max-files', '1']);
  assert.equal(bounded.status, 2);
  assert.match(bounded.json.error, /exceeds/);
  const missing = cli(['search', '--store', f.store, '--path', join(f.temporary, 'absent'), '--query', 'needle']);
  assert.equal(missing.status, 2);
});

test('failure preconditions remain scoped and lift only when declared dependencies change', async t => {
  const f = await fixture(t), failed = capture(f, "console.error('error: reproduce'); process.exitCode=4");
  const value = { scope: 'fixture', checks: [{ id: 'previous-failure', type: 'failure', receipt: failed.json.id }] };
  const path = await manifest(f, 'failure-preflight', value);
  const blocked = cli(['preflight', '--store', f.store, '--manifest', path]);
  assert.equal(blocked.status, 1);
  assert.match(blocked.json.primaryFailure, /Unchanged scoped failure/);
  await writeFile(f.input, 'changed');
  const changed = cli(['preflight', '--store', f.store, '--manifest', path]);
  assert.equal(changed.status, 0);
  assert.match(changed.json.checks[0].reason, /rerun/);
  value.scope = 'unrelated'; await writeFile(path, JSON.stringify(value));
  const wrongScope = cli(['preflight', '--store', f.store, '--manifest', path]);
  assert.equal(wrongScope.status, 2);
  assert.match(wrongScope.json.error, /exact same scope/);
});

test('actions require current preflight, exact approval and observed readback; simulation is explicit', async t => {
  const f = await fixture(t), target = join(f.store, 'sandbox', 'created.txt');
  const preflightPath = await manifest(f, 'action-preflight', { scope: 'fixture', checks: [{ id: 'absent', type: 'file', path: target, exists: false }] });
  const preflight = cli(['preflight', '--store', f.store, '--manifest', preflightPath]);
  assert.equal(preflight.status, 0);
  const value = { scope: 'fixture', operation: 'create-file', target, content: 'approved exact content\n', preflight: preflight.json.id, precondition: { exists: false }, readback: { sha256: sha256('approved exact content\n') }, approval: { by: 'owner', reference: 'request:exact', target, operation: 'create-file', scope: 'fixture', contentSha256: sha256('approved exact content\n') } };
  const path = await manifest(f, 'action', value);
  const simulated = cli(['action', '--store', f.store, '--manifest', path]);
  assert.equal(simulated.status, 0);
  assert.equal(simulated.json.action.readback.state, 'simulated');
  await assert.rejects(readFile(target), { code: 'ENOENT' });
  value.content = 'unapproved mutation'; await writeFile(path, JSON.stringify(value));
  const rejected = cli(['action', '--store', f.store, '--manifest', path, '--execute']);
  assert.equal(rejected.status, 2);
  assert.match(rejected.json.error, /approval/);
  value.content = 'approved exact content\n'; await writeFile(path, JSON.stringify(value));
  const executed = cli(['action', '--store', f.store, '--manifest', path, '--execute']);
  assert.equal(executed.status, 0);
  assert.equal(executed.json.action.readback.state, 'observed');
  assert.equal(await readFile(target, 'utf8'), value.content);
  const replay = cli(['action', '--store', f.store, '--manifest', path, '--execute']);
  assert.equal(replay.status, 2);
  assert.match(replay.json.error, /current successful preflight/);
});

async function exerciseActionAlias(f, aliasStore, label) {
  const physicalStore = await realpath(f.store);
  for (let i = 0; i < 2; i++) {
    const physicalTarget = join(physicalStore, 'sandbox', `${label}-${i}.txt`);
    const aliasTarget = join(aliasStore, 'sandbox', `${label}-${i}.txt`);
    const checkedTarget = i === 0 ? aliasTarget : physicalTarget;
    const requestedTarget = i === 0 ? physicalTarget : aliasTarget;
    const selectedStore = i === 0 ? aliasStore : physicalStore;
    assert.equal(await canonical(aliasTarget), physicalTarget);
    const preflightPath = await manifest(f, `${label}-preflight-${i}`, { scope: 'fixture', checks: [{ id: 'absent', type: 'file', path: checkedTarget, exists: false }] });
    const preflight = cli(['preflight', '--store', selectedStore, '--manifest', preflightPath]);
    assert.equal(preflight.status, 0, JSON.stringify(preflight.json));
    assert.equal(preflight.json.checks[0].path, physicalTarget);
    assert.equal(preflight.json.checks[0].requestedPath, checkedTarget);
    const content = `approved ${label} ${i}\n`, contentSha256 = sha256(content);
    const value = { scope: 'fixture', operation: 'create-file', target: requestedTarget, content, preflight: preflight.json.id, precondition: { exists: false }, readback: { sha256: contentSha256 }, approval: { by: 'owner', reference: 'request:exact-alias', target: requestedTarget, operation: 'create-file', scope: 'fixture', contentSha256 } };
    const actionPath = await manifest(f, `${label}-action-${i}`, value);
    const simulated = cli(['action', '--store', selectedStore, '--manifest', actionPath]);
    assert.equal(simulated.status, 0, JSON.stringify(simulated.json));
    assert.equal(simulated.json.action.target, physicalTarget);
    assert.equal(simulated.json.action.requestedTarget, requestedTarget);
    assert.equal(simulated.json.action.approval.target, requestedTarget);
    await assert.rejects(readFile(physicalTarget), { code: 'ENOENT' });

    const otherTarget = join(selectedStore, 'sandbox', `${label}-not-approved-${i}.txt`);
    await writeFile(actionPath, JSON.stringify({ ...value, target: otherTarget, approval: { ...value.approval, target: otherTarget } }));
    const differentTarget = cli(['action', '--store', selectedStore, '--manifest', actionPath]);
    assert.equal(differentTarget.status, 2);
    assert.match(differentTarget.json.error, /explicitly check the exact missing target/);

    // Physical equivalence does not substitute a different literal approval.
    await writeFile(actionPath, JSON.stringify({ ...value, approval: { ...value.approval, target: i === 0 ? aliasTarget : physicalTarget } }));
    const differentApproval = cli(['action', '--store', selectedStore, '--manifest', actionPath]);
    assert.equal(differentApproval.status, 2);
    assert.match(differentApproval.json.error, /attributed approval/);

    await writeFile(actionPath, JSON.stringify(value));
    const executed = cli(['action', '--store', selectedStore, '--manifest', actionPath, '--execute']);
    assert.equal(executed.status, 0, JSON.stringify(executed.json));
    assert.equal(await readFile(aliasTarget, 'utf8'), content);
    assert.equal(await canonical(aliasTarget), await canonical(physicalTarget));
    const existingPath = await manifest(f, `${label}-existing-${i}`, { scope: 'fixture', checks: [{ id: 'existing', type: 'file', path: aliasTarget, exists: true, sha256: contentSha256 }] });
    const existing = cli(['preflight', '--store', selectedStore, '--manifest', existingPath]);
    assert.equal(existing.status, 0, JSON.stringify(existing.json));
    assert.equal(existing.json.checks[0].path, physicalTarget);
    const replay = cli(['action', '--store', selectedStore, '--manifest', actionPath, '--execute']);
    assert.equal(replay.status, 2);
    assert.equal(await readFile(physicalTarget, 'utf8'), content);
  }
}

test('action aliases bind physical existing/absent targets without changing literal approval or scope', async t => {
  const f = await fixture(t), aliasStore = join(f.temporary, 'private-store-alias');
  await symlink(await realpath(f.store), aliasStore, process.platform === 'win32' ? 'junction' : 'dir');
  await exerciseActionAlias(f, aliasStore, 'junction');

  const outside = join(f.temporary, 'outside-sandbox'), escapedAlias = join(f.store, 'sandbox', 'escape');
  await mkdir(outside);
  await symlink(outside, escapedAlias, process.platform === 'win32' ? 'junction' : 'dir');
  const target = join(escapedAlias, 'denied.txt'), content = 'not authorized outside sandbox';
  const preflightPath = await manifest(f, 'escape-preflight', { scope: 'fixture', checks: [{ id: 'absent', type: 'file', path: target, exists: false }] });
  const preflight = cli(['preflight', '--store', f.store, '--manifest', preflightPath]);
  assert.equal(preflight.status, 0);
  const actionPath = await manifest(f, 'escape-action', { scope: 'fixture', operation: 'create-file', target, content, preflight: preflight.json.id, precondition: { exists: false }, readback: { sha256: sha256(content) }, approval: { by: 'owner', reference: 'request:contained', target, operation: 'create-file', scope: 'fixture', contentSha256: sha256(content) } });
  const escaped = cli(['action', '--store', f.store, '--manifest', actionPath, '--execute']);
  assert.equal(escaped.status, 2);
  assert.match(escaped.json.error, /inside the selected store\/sandbox/);
  await assert.rejects(readFile(join(outside, 'denied.txt')), { code: 'ENOENT' });
});

test('Windows 8.3 and long paths share exact physical action/preflight identity', async t => {
  if (process.platform !== 'win32') return;
  const f = await fixture(t);
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '(New-Object -ComObject Scripting.FileSystemObject).GetFolder($env:AGENT_OS_TEST_DIRECTORY).ShortPath'], { encoding: 'utf8', windowsHide: true, env: { ...process.env, AGENT_OS_TEST_DIRECTORY: f.store }, timeout: hostedWindows ? 60_000 : 10_000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  const shortStore = result.stdout.trim();
  assert.equal(await realpath(shortStore), await realpath(f.store));
  if (shortStore === await realpath(f.store)) {
    t.diagnostic('8.3 names are disabled on this volume; the independent junction-alias regression covers physical/lexical path differences.');
    return;
  }
  await exerciseActionAlias(f, shortStore, 'short');
});

test('stores inside Git are rejected even before nested directories exist', async t => {
  const f = await fixture(t);
  const result = cli(['capture', '--store', join(f.cwd, 'nested', 'private'), '--cwd', f.cwd, '--input', f.input, '--', process.execPath, '-e', '']);
  assert.equal(result.status, 2);
  assert.match(result.json.error, /outside a Git checkout/);
});

test('launched executable changes invalidate reuse independently of wrapper runtime', async t => {
  const f = await fixture(t), executable = join(f.temporary, process.platform === 'win32' ? 'node-copy.exe' : 'node-copy');
  await copyFile(process.execPath, executable);
  const result = cli(['capture', '--store', f.store, '--cwd', f.cwd, '--input', f.input, '--', executable, '-e', '']);
  assert.equal(result.status, 0);
  assert.equal(cli(['reuse', '--store', f.store, '--id', result.json.id]).status, 0);
  const path = await manifest(f, 'executable-parent', { scope: 'command', gates: [{ id: 'process', kind: 'process', receipt: result.json.id, expected: { cwd: f.cwd, argv: [executable, '-e', ''], inputs: [f.input] } }], coverage: { required: ['execution'], covered: [{ id: 'execution', gate: 'process' }] } });
  const parent = cli(['accept', '--store', f.store, '--manifest', path]);
  assert.equal(parent.status, 0);
  const preflightPath = await manifest(f, 'executable-preflight', { scope: 'command', checks: [{ id: 'current', type: 'receipt', receipt: parent.json.id }] });
  const preflight = cli(['preflight', '--store', f.store, '--manifest', preflightPath]);
  assert.equal(preflight.status, 0);
  await appendFile(executable, 'identity-change');
  const changed = cli(['reuse', '--store', f.store, '--id', result.json.id]);
  assert.equal(changed.status, 1);
  assert.match(changed.json.reason, /executable identity changed/);
  for (const id of [parent.json.id, preflight.json.id]) {
    const reused = cli(['reuse', '--store', f.store, '--id', id]);
    assert.equal(reused.status, 1);
    assert.equal(reused.json.state, 'historical');
    assert.match(reused.json.reason, /executable identity changed/);
  }
});

test('nested capture hashes untracked content throughout the Git worktree', async t => {
  const f = await fixture(t), nested = join(f.cwd, 'nested'), privateName = 'private-untracked-name.txt';
  await mkdir(nested); await writeFile(join(f.cwd, privateName), 'first');
  const args = ['capture', '--store', f.store, '--cwd', nested, '--input', f.input, '--', process.execPath, '-e', ''];
  const first = cli(args);
  assert.equal(first.status, 0);
  assert.ok(!JSON.stringify(first.json).includes(privateName));
  await writeFile(join(f.cwd, privateName), 'other');
  const second = cli(args);
  assert.equal(second.status, 0);
  const firstRecord = JSON.parse(await readFile(first.json.evidence, 'utf8'));
  const secondRecord = JSON.parse(await readFile(second.json.evidence, 'utf8'));
  assert.deepEqual(firstRecord.identity.source.status, secondRecord.identity.source.status);
  assert.notEqual(firstRecord.identity.source.dirtyDigest, secondRecord.identity.source.dirtyDigest);
});

test('capture works before the first commit and binds the staged content', async t => {
  const f = await fixture(t);
  f.cwd = join(f.temporary,'new-project');
  await mkdir(f.cwd);
  git(f.cwd,['init','-q']);
  f.input = join(f.cwd,'input.txt');
  await writeFile(f.input,'staged');
  git(f.cwd,['add','input.txt']);
  await writeFile(f.input,'working');
  const first = capture(f,'');
  assert.equal(first.status,0);
  const a = JSON.parse(await readFile(first.json.evidence,'utf8')).identity.source;
  assert.equal(a.unborn,true);
  assert.equal(a.head,null);
  await writeFile(f.input,'different stage'); git(f.cwd,['add','input.txt']);
  await writeFile(f.input,'working');
  const second = capture(f,'');
  assert.equal(second.status,0);
  const b = JSON.parse(await readFile(second.json.evidence,'utf8')).identity.source;
  assert.notEqual(a.dirtyDigest,b.dirtyDigest);
});

test('explicit timeout stops waiting for inherited descendant pipes without claiming tree containment', async t => {
  const f = await fixture(t), started = performance.now();
  const result = capture(f, "require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 700)'], {stdio:'inherit'}); setInterval(() => {}, 1000)", ['--timeout-ms', '200']);
  assert.notEqual(result.status, 0);
  assert.equal(result.json.result.timedOut, true);
  assert.match(result.json.result.containment, /direct-child-only/);
  assert.ok(performance.now() - started < 5000);
});

async function nodeTestGate(f, source, expectedTests, coverage = false, dependencies = []) {
  const file = join(f.cwd, 'actual.test.mjs');
  await writeFile(file, source);
  const argv = [process.execPath, '--test', '--test-reporter=tap', ...(coverage ? ['--experimental-test-coverage'] : []), file];
  const inputs = [file, ...dependencies];
  const result = cli(['capture', '--store', f.store, '--cwd', f.cwd, '--scope', 'fixture', ...inputs.flatMap(path => ['--input', path]), '--', ...argv]);
  return { result, gate: { id: 'tests', kind: 'node-tests', receipt: result.json.id, expected: { cwd: f.cwd, argv, inputs }, expectedTests } };
}

function testAcceptance(gate, testName) {
  return { scope: 'fixture', gates: [gate], coverage: { required: ['contract'], covered: [{ id: 'contract', gate: gate.id, test: testName }] } };
}

test('real all-skipped Node suite cannot pass acceptance despite process exit zero', async t => {
  const f = await fixture(t);
  const { result, gate } = await nodeTestGate(f, "import {test} from 'node:test'; test.skip('skipped case', () => {});", ['skipped case']);
  assert.equal(result.status, 0);
  gate.approvedSkips = [{ test: 'skipped case', gate: 'tests', scope: 'fixture', by: 'owner', reference: 'request:skip', reason: 'Approved boundary' }];
  const path = await manifest(f, 'all-skipped', testAcceptance(gate, 'skipped case'));
  const assessment = cli(['accept', '--store', f.store, '--manifest', path]);
  assert.equal(assessment.status, 1);
  assert.match(assessment.json.primaryFailure, /no executed passing cases/);
  assert.equal(assessment.json.counts.covered, 0);
});

test('Node adapter reconciles nested named cases, approved skips, partial suites and measured thresholds', async t => {
  const f = await fixture(t);
  const subject = join(f.cwd, 'coverage-subject.mjs');
  await writeFile(subject, [
    'export function exercised(value) {',
    '  if (value > 0) {',
    '    return value + 1;',
    '  }',
    '  return value - 1;',
    '}',
    'export function unexercised() {',
    "  return 'unreached';",
    '}',
    '',
  ].join('\n'));
  const { result, gate } = await nodeTestGate(f, [
    "import {describe,it} from 'node:test';",
    "import assert from 'node:assert/strict';",
    "import {exercised} from './coverage-subject.mjs';",
    "describe('suite', () => {",
    "  it('pass', () => { assert.equal(exercised(1), 2); });",
    "  it.skip('skip', () => {});",
    '});',
  ].join('\n'), ['suite > pass', 'suite > skip'], true, [subject]);
  assert.equal(result.status, 0);
  gate.approvedSkips = [{ test: 'suite > skip', gate: 'tests', scope: 'fixture', by: 'owner', reference: 'request:skip', reason: 'Approved boundary' }];
  gate.coverage = { lines: 1, branches: 1, functions: 1 };
  const value = testAcceptance(gate, 'suite > pass'), path = await manifest(f, 'node-accept', value);
  const passed = cli(['accept', '--store', f.store, '--manifest', path]);
  assert.equal(passed.status, 0, JSON.stringify(passed.json));
  assert.deepEqual(passed.json.gates[0].assessment.counters, { tests: 2, suites: 1, pass: 1, fail: 0, cancelled: 0, skipped: 1, todo: 0 });
  const measured = passed.json.gates[0].assessment.coverage;
  assert.ok(measured.functions > 0 && measured.functions < 100, `Expected measured unexercised function: ${JSON.stringify(measured)}`);
  assert.ok(measured.lines > 0 && measured.lines < 100, `Expected measured unexecuted lines: ${JSON.stringify(measured)}`);
  gate.coverage.functions = 100; await writeFile(path, JSON.stringify(value));
  const threshold = cli(['accept', '--store', f.store, '--manifest', path]);
  assert.equal(threshold.status, 1);
  assert.match(threshold.json.primaryFailure, /functions coverage .* below/);
  gate.coverage.functions = 1; gate.expectedTests.push('missing required case'); await writeFile(path, JSON.stringify(value));
  const partial = cli(['accept', '--store', f.store, '--manifest', path]);
  assert.equal(partial.status, 1);
  assert.match(partial.json.primaryFailure, /missing\/partial/);
  gate.expectedTests.pop(); gate.approvedSkips = []; await writeFile(path, JSON.stringify(value));
  const unapproved = cli(['accept', '--store', f.store, '--manifest', path]);
  assert.equal(unapproved.status, 1);
  assert.match(unapproved.json.primaryFailure, /exact attributed approval/);
});

test('Node TAP adapter rejects inconsistent summary totals and placeholder TODO cases', async t => {
  const f = await fixture(t), id = 'synthetic-node';
  const log = join(f.store, `${id}.stdout.log`);
  const lines = ['TAP version 13', '# Subtest: pass', 'ok 1 - pass', '1..1', '# tests 2', '# suites 0', '# pass 1', '# fail 0', '# cancelled 0', '# skipped 0', '# todo 0'];
  await writeFile(log, lines.join('\n'));
  const mismatch = await assessNodeTests(f.store, { id, scope: 'fixture' }, { id: 'test', expectedTests: ['pass'] });
  assert.equal(mismatch.success, false);
  assert.ok(mismatch.errors.some(message => /tests mismatch/.test(message)));
  await writeFile(log, lines.join('\n').replace('# tests 2', '# tests 1').replace('ok 1 - pass', 'ok 1 - pass # TODO').replace('# pass 1', '# pass 0').replace('# todo 0', '# todo 1'));
  const placeholder = await assessNodeTests(f.store, { id, scope: 'fixture' }, { id: 'test', expectedTests: ['pass'] });
  assert.equal(placeholder.success, false);
  assert.ok(placeholder.errors.some(message => /placeholder\/TODO/.test(message)));
  const valid = lines.join('\n').replace('# tests 2', '# tests 1');
  await writeFile(log, `${valid}\n# all files | 101 | 100 | 100 |\n`);
  const outOfRange = await assessNodeTests(f.store, { id, scope: 'fixture' }, { id: 'test', expectedTests: ['pass'] });
  assert.equal(outOfRange.success, false);
  assert.ok(outOfRange.errors.some(message => /outside 0\.\.100/.test(message)));
  await writeFile(log, `${valid}\n# all files | 100 | 100 | 100 |\n# all files | 100 | 100 | 100 |\n`);
  const duplicated = await assessNodeTests(f.store, { id, scope: 'fixture' }, { id: 'test', expectedTests: ['pass'] });
  assert.equal(duplicated.success, false);
  assert.ok(duplicated.errors.some(message => /Duplicate aggregate/.test(message)));
});

test('acceptance requires explicit gate kind and exact expected cwd', async t => {
  const f = await fixture(t), passing = capture(f, '');
  const value = testAcceptance({ id: 'process', receipt: passing.json.id, expected: passing.expected }, 'unused');
  const path = await manifest(f, 'cwd-binding', value);
  const untyped = cli(['accept', '--store', f.store, '--manifest', path]);
  assert.equal(untyped.status, 1);
  assert.match(untyped.json.primaryFailure, /explicitly declare kind/);
  value.gates[0].kind = 'process'; value.gates[0].expected.cwd = f.temporary;
  await writeFile(path, JSON.stringify(value));
  const wrongCwd = cli(['accept', '--store', f.store, '--manifest', path]);
  assert.equal(wrongCwd.status, 1);
  assert.match(wrongCwd.json.primaryFailure, /cwd does not match/);
});

test('applicability preserves reusable, historical and ambiguous needs-reconciliation states', async t => {
  const f = await fixture(t), result = capture(f, '');
  assert.equal(cli(['reuse', '--store', f.store, '--id', result.json.id]).json.state, 'reusable');
  await writeFile(f.input, 'different');
  assert.equal(cli(['reuse', '--store', f.store, '--id', result.json.id]).json.state, 'historical');
  await rm(f.input);
  const directory = join(f.temporary, 'ambiguous'); await mkdir(directory); await symlink(directory, f.input, process.platform === 'win32' ? 'junction' : 'dir');
  const ambiguous = cli(['reconcile', '--store', f.store, '--id', result.json.id]);
  assert.equal(ambiguous.status, 1);
  assert.equal(ambiguous.json.state, 'needs-reconciliation');
  assert.match(ambiguous.json.reason, /Symlink/);
  assert.equal((await freshness({})).state, 'needs-reconciliation');
  const missing = cli(['reuse', '--store', f.store, '--id', 'capture-00000000-0000-4000-8000-000000000000']);
  assert.equal(missing.status, 1);
  assert.equal(missing.json.state, 'needs-reconciliation');
});

test('late primary failure drilldown opens at recorded physical line', async t => {
  const f = await fixture(t), result = capture(f, "console.log(Array.from({length:120},(_,i)=>'noise '+i).join('\\n')); console.log('not ok 1 - late decisive test'); process.exitCode=1");
  assert.equal(result.status, 1);
  assert.deepEqual(result.json.primaryFailureLocation, { stream: 'stdout', line: 121 });
  const automatic = cli(['inspect', '--store', f.store, '--id', result.json.id, '--stream', 'primary']);
  assert.equal(automatic.status, 0);
  assert.equal(automatic.json.detail.fromLine, 118);
  assert.match(automatic.json.detail.content, /not ok 1 - late decisive test/);
  const exact = cli(['inspect', '--store', f.store, '--id', result.json.id, '--stream', 'stdout', '--from-line', '121', '--lines', '1']);
  assert.equal(exact.json.detail.content, 'not ok 1 - late decisive test\n');
});

test('store selection rejects broad roots and never changes existing directory permissions', async t => {
  const f = await fixture(t), before = (await lstat(f.store)).mode;
  assert.equal(capture(f, '').status, 0);
  assert.equal((await lstat(f.store)).mode, before);
  for (const store of [homedir(), tmpdir(), resolve(f.store, '/')]) {
    const result = cli(['capture', '--store', store, '--cwd', f.cwd, '--input', f.input, '--', process.execPath, '-e', '']);
    assert.equal(result.status, 2);
    assert.match(result.json.error, /dedicated private store/);
  }
  if (process.platform !== 'win32') {
    await chmod(f.store, 0o755);
    const result = capture(f, '');
    assert.equal(result.status, 2);
    assert.match(result.json.error, /not private/);
    assert.equal((await lstat(f.store)).mode & 0o777, 0o755);
  }
});

test('thousand-case acceptance stays bounded and supports exact gate/case drilldown', async t => {
  const f = await fixture(t), names = Array.from({ length: 1000 }, (_, i) => `case ${i}`);
  const { result, gate } = await nodeTestGate(f, "import {test} from 'node:test'; for(let i=0;i<1000;i++) test('case '+i,()=>{});", names);
  assert.equal(result.status, 0);
  const path = await manifest(f, 'large-acceptance', testAcceptance(gate, 'case 999'));
  const accepted = cli(['accept', '--store', f.store, '--manifest', path]);
  assert.equal(accepted.status, 0, JSON.stringify(accepted.json));
  assert.equal(accepted.json.gates[0].assessment.casesTotal, 1000);
  assert.equal(accepted.json.gates[0].assessment.cases.length, 3);
  assert.equal(accepted.json.gates[0].assessment.casesOmitted, 997);
  assert.ok(JSON.stringify(accepted.json).length < 8000);
  const inspected = cli(['inspect', '--store', f.store, '--id', accepted.json.id]);
  assert.ok(JSON.stringify(inspected.json).length < 8000);
  const selected = cli(['inspect', '--store', f.store, '--id', accepted.json.id, '--gate', 'tests', '--case', 'case 999']);
  assert.equal(selected.status, 0);
  assert.deepEqual(selected.json.detail.gates[0].assessment.cases.map(item => item.name), ['case 999']);
  assert.equal(selected.json.detail.gates[0].assessment.casesOmitted, 999);
  const full = JSON.parse(await readFile(accepted.json.evidence, 'utf8'));
  assert.equal(full.gates[0].assessment.cases.length, 1000);
});

test('project-owned JSON test reporter reconciles actual stdout and rejects partial/collision/failed reports', async t => {
  const f = await fixture(t);
  const reporter = join(f.cwd, 'project-reporter.cjs');
  const source = "const cases=[]; try{require('node:assert/strict').equal(2+2,4);cases.push({name:'addition',outcome:'passed'});}catch{cases.push({name:'addition',outcome:'failed'});} console.log(JSON.stringify({schemaVersion:1,kind:'test-results',complete:true,cases,counts:{tests:1,pass:cases[0].outcome==='passed'?1:0,fail:cases[0].outcome==='failed'?1:0,cancelled:0,skipped:0,todo:0}}));";
  await writeFile(reporter, source);
  const argv = [process.execPath, reporter];
  const captured = cli(['capture', '--store', f.store, '--cwd', f.cwd, '--scope', 'fixture', '--input', reporter, '--', ...argv]);
  assert.equal(captured.status, 0);
  const gate = { id: 'json', kind: 'json-tests', receipt: captured.json.id, expected: { cwd: f.cwd, argv, inputs: [reporter] }, expectedTests: ['addition'] };
  const value = testAcceptance(gate, 'addition'), path = await manifest(f, 'json-acceptance', value);
  const accepted = cli(['accept', '--store', f.store, '--manifest', path]);
  assert.equal(accepted.status, 0, JSON.stringify(accepted.json));
  assert.equal(accepted.json.gates[0].assessment.format, 'test-results-v1');
  const reports = [
    { schemaVersion: 1, kind: 'test-results', complete: false, cases: [{ name: 'addition', outcome: 'passed' }], counts: { tests: 1, pass: 1, fail: 0, cancelled: 0, skipped: 0, todo: 0 } },
    { schemaVersion: 1, kind: 'test-results', complete: true, cases: [{ name: 'addition', outcome: 'passed' }, { name: 'addition', outcome: 'passed' }], counts: { tests: 2, pass: 2, fail: 0, cancelled: 0, skipped: 0, todo: 0 } },
    { schemaVersion: 1, kind: 'test-results', complete: true, cases: [{ name: 'addition', outcome: 'failed' }], counts: { tests: 1, pass: 0, fail: 1, cancelled: 0, skipped: 0, todo: 0 } },
    { schemaVersion: 1, kind: 'test-results', complete: true, cases: [{ name: 'addition', outcome: 'passed' }], counts: { tests: 3, pass: 1, fail: 0, cancelled: 0, skipped: 0, todo: 0 } },
  ];
  for (let i = 0; i < reports.length; i++) {
    await writeFile(reporter, `console.log(${JSON.stringify(JSON.stringify(reports[i]))});`);
    const next = cli(['capture', '--store', f.store, '--cwd', f.cwd, '--scope', 'fixture', '--input', reporter, '--', ...argv]);
    assert.equal(next.status, 0);
    gate.receipt = next.json.id; await writeFile(path, JSON.stringify(value));
    const rejected = cli(['accept', '--store', f.store, '--manifest', path]);
    assert.equal(rejected.status, 1, `report ${i} unexpectedly passed`);
  }
});

test('a nonzero test capture retains exact failed-case drilldown and a bounded default result', async t => {
  const f = await fixture(t);
  const name = 'named failure ' + 'x'.repeat(18000);
  const report = { schemaVersion:1, kind:'test-results', complete:true,
    cases:[{name,outcome:'failed'}], counts:{tests:1,pass:0,fail:1,skipped:0,todo:0,cancelled:0} };
  const reporter = join(f.cwd,'report.cjs');
  await writeFile(reporter, 'console.log('+JSON.stringify(JSON.stringify(report))+'); process.exitCode=3;');
  const argv = [process.execPath, reporter];
  const run = cli(['capture','--store',f.store,'--cwd',f.cwd,'--input',reporter,'--scope','fixture','--',...argv]);
  assert.equal(run.status,3);
  const gate = {id:'report',kind:'json-tests',expectedTests:[name],receipt:run.json.id,expected:{argv,cwd:f.cwd,inputs:[reporter]}};
  const path = await manifest(f,'failed-report',testAcceptance(gate,name));
  const result = cli(['accept','--store',f.store,'--manifest',path]);
  assert.equal(result.status,1);
  assert.ok(Buffer.byteLength(JSON.stringify(result.json)) < 16384);
  assert.equal(result.json.gates[0].assessment.cases[0].outcome,'failed');
  assert.equal(result.json.gates[0].assessment.cases[0].name.utf8Bytes,Buffer.byteLength(name));
  const stored = JSON.parse(await readFile(result.json.evidence,'utf8'));
  assert.equal(stored.gates[0].assessment.cases[0].name,name);
});
