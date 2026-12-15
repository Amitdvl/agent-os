import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';

// Hosted Windows runners have timed out while launching these fixtures.
// Bound the outer harness separately from the command deadlines under test.
const hostedWindows = process.platform === 'win32' && process.env.GITHUB_ACTIONS === 'true';
const script = resolve('bootstrap/context/evidence/index.mjs');
function call(args, env = process.env) {
  const cleanEnv = { ...env }; delete cleanEnv.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: cleanEnv, timeout: hostedWindows ? 60_000 : 15_000 });
  assert.ifError(result.error);
  return { status: result.status, data: JSON.parse(result.stdout) };
}
async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'context-adversarial-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = join(dir, 'private'), cwd = join(dir, 'project'), input = join(cwd, 'input');
  await mkdir(store, {mode:0o700}); await mkdir(cwd); await writeFile(input, 'fixture');
  return { dir, store, cwd, input };
}

test('a passing capture from a different scope cannot satisfy a required gate', async t => {
  const f = await setup(t);
  const capture = call(['capture', '--store', f.store, '--cwd', f.cwd, '--input', f.input, '--scope', 'unrelated', '--', process.execPath, '-e', '']);
  assert.equal(capture.status, 0);
  const manifest = join(f.dir, 'accept.json');
  await writeFile(manifest, JSON.stringify({ scope: 'required-task', gates: [{ id: 'test', kind: 'process', receipt: capture.data.id, expected: { cwd: f.cwd, argv: [process.execPath, '-e', ''], inputs: [f.input] } }], coverage: { required: ['contract'], covered: [{ id: 'contract', gate: 'test' }] } }));
  const accepted = call(['accept', '--store', f.store, '--manifest', manifest]);
  assert.notEqual(accepted.status, 0);
});


test('a passing capture for the wrong command cannot satisfy a required gate', async t => {
  const f = await setup(t);
  const capture = call(['capture', '--store', f.store, '--cwd', f.cwd, '--input', f.input, '--scope', 'task', '--', process.execPath, '-e', '']);
  assert.equal(capture.status, 0);
  const manifest = join(f.dir, 'wrong-command.json');
  await writeFile(manifest, JSON.stringify({ scope: 'task', gates: [{ id: 'test', kind: 'process', receipt: capture.data.id, expected: { cwd: f.cwd, argv: [process.execPath, '-e', 'process.exit(1)'], inputs: [f.input] } }], coverage: { required: ['contract'], covered: [{ id: 'contract', gate: 'test' }] } }));
  const accepted = call(['accept', '--store', f.store, '--manifest', manifest]);
  assert.notEqual(accepted.status, 0);
});

test('non-repository verification fails closed if Git cannot inspect the store', async t => {
  const f = await setup(t);
  const git = spawnSync('git', ['init', '-q', f.cwd], { encoding: 'utf8' });
  assert.equal(git.status, 0, git.stderr);
  const target = join(f.cwd, 'private');
  const result = call(['capture', '--store', target, '--cwd', f.cwd, '--input', f.input, '--', process.execPath, '-e', ''], { ...process.env, PATH: '' });
  assert.notEqual(result.status, 0);
});

test('a real failing test name survives noisy diagnostics in projected evidence', async t => {
  const f = await setup(t);
  const file = join(f.cwd, 'failure.test.mjs');
  await writeFile(file, "import test from 'node:test'; import assert from 'node:assert/strict'; test('distinguishable failed test', () => { console.error('error: unrelated diagnostic'); assert.equal(1, 2); });\n");
  const capture = call(['capture', '--store', f.store, '--cwd', f.cwd, '--input', file, '--scope', 'failure', '--', process.execPath, '--test', file]);
  assert.notEqual(capture.status, 0);
  assert.match(JSON.stringify(capture.data), /distinguishable failed test/);
});

test('an indirect missing dependency does not replace an explicit action precondition check', async t => {
  const f = await setup(t);
  const sandbox = join(f.store, 'sandbox'); await mkdir(sandbox);
  const target = join(sandbox, 'requested.txt');
  const capture = call(['capture', '--store', f.store, '--cwd', f.cwd, '--input', target, '--scope', 'task', '--', process.execPath, '-e', '']);
  assert.equal(capture.status, 0);
  const preflightPath = join(f.dir, 'preflight.json');
  await writeFile(preflightPath, JSON.stringify({ scope: 'task', checks: [{ id: 'previous', type: 'receipt', receipt: capture.data.id }] }));
  const preflight = call(['preflight', '--store', f.store, '--manifest', preflightPath]);
  assert.equal(preflight.status, 0);
  const content = 'synthetic', digest = createHash('sha256').update(content).digest('hex');
  const manifest = join(f.dir, 'action.json');
  await writeFile(manifest, JSON.stringify({ scope: 'task', operation: 'create-file', target, content, preflight: preflight.data.id, precondition: { exists: false }, readback: { sha256: digest }, approval: { by: 'fixture', reference: 'synthetic', target, operation: 'create-file', scope: 'task', contentSha256: digest } }));
  assert.notEqual(call(['action', '--store', f.store, '--manifest', manifest]).status, 0);
});

test('negative UTF-8 search refuses invalid input rather than claiming completeness', async t => {
  const f = await setup(t);
  const path = join(f.cwd, 'undecodable.txt');
  await writeFile(path, Buffer.from([0xff, 0xfe]));
  const result = call(['search', '--store', f.store, '--path', path, '--query', 'absent']);
  assert.notEqual(result.status, 0);
});
