import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';

const runner = fileURLToPath(new URL('../scripts/run-tests.mjs', import.meta.url));

test('npm defaults to compact execution and hosted CI explicitly streams full diagnostics', async () => {
  const packageJson = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(packageJson.scripts.test, 'node scripts/run-tests.mjs');
  assert.equal(packageJson.scripts['test:full'], 'node scripts/run-tests.mjs --full');
  const workflow = await readFile(new URL('../.github/workflows/windows.yml', import.meta.url), 'utf8');
  assert.match(workflow, /name: Run full test suite, including Python hooks\s+run: npm run test:full/);
});

async function fixture(t, { nodeFails = false, pythonExit = 0 } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'agent-os-test-runner-fixture-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const files = {
    'package.json': '{"type":"module"}',
    'skills/skill-cleaner/scripts/skill-cleaner.test.ts': "import test from 'node:test'; test('typed fixture', () => {});\n",
    'tests/fixture.test.mjs': `import test from 'node:test'; import assert from 'node:assert/strict';
console.log('FULL-STDOUT-' + 'x'.repeat(24000));
console.error('FULL-STDERR-diagnostic');
test('fixture actual assertion', () => assert.equal(${nodeFails ? '1, 2' : '1, 1'}, 'decisive assertion detail'));\n`,
    'scripts/run-python-tests.mjs': `console.log('PYTHON-STAGE ' + JSON.stringify(process.argv.slice(2))); console.error('PYTHON-DIAGNOSTIC'); process.exitCode = ${pythonExit};\n`,
  };
  for (const [name, content] of Object.entries(files)) {
    await mkdir(dirname(join(root, name)), { recursive: true });
    await writeFile(join(root, name), content);
  }
  return root;
}

function invoke(root, args = [], nodeArgs = []) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [...nodeArgs, runner, ...args], {
    cwd: root, env, encoding: 'utf8', maxBuffer: 1024 * 1024, timeout: 30000,
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  return result;
}

async function evidence(t, result) {
  const receipt = JSON.parse(result.stdout);
  const store = dirname(receipt.evidence);
  t.after(() => rm(store, { recursive: true, force: true }));
  assert.equal(dirname(store), await realpath(tmpdir()));
  assert.match(basename(store), /^agent-os-tests-/);
  assert.ok(Buffer.byteLength(result.stdout) < 16384, 'bounded compact output');
  assert.equal(result.stderr, '');
  const record = JSON.parse(await readFile(receipt.evidence, 'utf8'));
  assert.equal(record.result.exitCode, result.status);
  return { receipt, stdout: await readFile(receipt.logs.stdout.path, 'utf8'), stderr: await readFile(receipt.logs.stderr.path, 'utf8') };
}

test('compact test entry captures all output and runs the Python stage after real Node success', async t => {
  const root = await fixture(t);
  const result = invoke(root, ['argument with spaces']);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const logs = await evidence(t, result);
  assert.equal(logs.receipt.success, true);
  assert.ok(logs.stdout.includes('FULL-STDOUT-' + 'x'.repeat(24000)));
  assert.match(logs.stdout, /PYTHON-STAGE \["argument with spaces"\]/);
  assert.match(logs.stderr, /PYTHON-DIAGNOSTIC/);
  assert.ok(logs.stdout.includes('FULL-STDERR-diagnostic') || logs.stderr.includes('FULL-STDERR-diagnostic'));
});

test('compact test entry preserves actual Node assertion failure and skips Python', async t => {
  const root = await fixture(t, { nodeFails: true });
  const result = invoke(root);
  assert.equal(result.status, 1);
  const logs = await evidence(t, result);
  assert.equal(logs.receipt.success, false);
  assert.match(logs.receipt.primaryFailure, /not ok|failed|✖/i);
  assert.match(logs.stdout, /decisive assertion detail/);
  assert.doesNotMatch(logs.stdout, /PYTHON-STAGE/);
});

test('compact test entry preserves the exact failing Python-stage exit code and diagnostics', async t => {
  const root = await fixture(t, { pythonExit: 7 });
  const result = invoke(root);
  assert.equal(result.status, 7);
  const logs = await evidence(t, result);
  assert.equal(logs.receipt.result.exitCode, 7);
  assert.match(logs.stderr, /PYTHON-DIAGNOSTIC/);
});

test('explicit full mode streams the same suite and failure status', async t => {
  const root = await fixture(t, { pythonExit: 7 });
  const result = invoke(root, ['--full', 'trailing argument']);
  assert.equal(result.status, 7);
  assert.ok(result.stdout.includes('FULL-STDOUT-' + 'x'.repeat(24000)));
  assert.match(result.stdout, /PYTHON-STAGE \["trailing argument"\]/);
  assert.match(result.stderr, /PYTHON-DIAGNOSTIC/);
  assert.doesNotMatch(result.stdout, /"evidence":/);
});

test('full runner caps wide hosts at four files and retains lower Node defaults', async t => {
  for (const cpus of [1, 3, 5, 16]) {
    const root = await fixture(t);
    const preload = join(root, 'observe-runner.mjs');
    // This fixture seam changes the wrapper's CPU observation and records its
    // child argv; the actual small Node suite and Python stage still execute.
    await writeFile(preload, `import os from 'node:os';
import childProcess from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
os.availableParallelism = () => ${cpus};
const originalSpawn = childProcess.spawn;
childProcess.spawn = (...args) => {
  console.log('RUNNER-ARGV ' + JSON.stringify(args[1]));
  return originalSpawn(...args);
};
syncBuiltinESMExports();\n`);
    const result = invoke(root, ['--full', 'python argument'], ['--import', pathToFileURL(preload).href]);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const calls = [...result.stdout.matchAll(/^RUNNER-ARGV (.+)$/gm)].map(match => JSON.parse(match[1]));
    assert.equal(calls.length, 2, 'Node suite and subsequent Python stage');
    const [node, python] = calls;
    const concurrency = node.filter(arg => arg.startsWith('--test-concurrency'));
    assert.deepEqual(concurrency, cpus === 16 ? ['--test-concurrency=4'] : [], `CPU count ${cpus}`);
    assert.deepEqual(node.filter(arg => !arg.startsWith('--test-concurrency')), [
      '--experimental-strip-types', '--test',
      'skills/skill-cleaner/scripts/skill-cleaner.test.ts', 'tests/fixture.test.mjs',
    ]);
    assert.deepEqual(python, ['scripts/run-python-tests.mjs', 'python argument']);
    assert.match(result.stdout, /fixture actual assertion/);
    assert.match(result.stdout, /typed fixture/);
  }
});
