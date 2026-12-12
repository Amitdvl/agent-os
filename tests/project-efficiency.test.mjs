import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { inspectProject, matchesEngine } from '../scripts/project-efficiency.mjs';

const script = resolve(dirname(fileURLToPath(import.meta.url)), '../scripts/project-efficiency.mjs');
const git = (root, ...args) => {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr); return result.stdout.trim();
};
async function fixture(t) {
  const base = await mkdtemp(join(tmpdir(), 'agent-os-project-efficiency-'));
  t.after(() => rm(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
  const root = join(base, 'project'); await mkdir(root);
  git(root, 'init', '-b', 'main');
  git(root, 'config', 'user.name', 'Fixture'); git(root, 'config', 'user.email', 'fixture@example.invalid');
  await writeFile(join(root, 'README.md'), 'fixture\n');
  git(root, 'add', '.'); git(root, 'commit', '-m', 'fixture');
  return { base, root };
}
function cli(root, args = []) {
  return spawnSync(process.execPath, [script, '--root', root, ...args], { encoding: 'utf8', windowsHide: true, timeout: 30_000 });
}

test('runtime launch failures retain attributed status', async t => {
  const {root} = await fixture(t);
  const result = cli(root,['--node',join(root,'missing-node')]);
  assert.equal(result.status,1);
  assert.equal(JSON.parse(result.stderr).runtimeProbe.exitCode,1);
});
test('conservative engine checks accept the MikMak range and refuse incompatible/unknown versions', () => {
  assert.equal(matchesEngine('v26.12.0', '>=26.12.0 <27'), true);
  assert.equal(matchesEngine('v26.11.9', '>=26.12.0 <27'), false);
  assert.equal(matchesEngine('v27.0.0', '>=26.12.0 <27'), false);
  assert.equal(matchesEngine('v22.18.0', '>=20'), true);
  assert.equal(matchesEngine('v22.18.0', '^22.0.0 || >=26.12.0 <27'), true);
  assert.equal(matchesEngine('v22.18.0', '~22.17.0'), false);
  assert.equal(matchesEngine('v0.2.4', '^0.2.3'), true);
  assert.equal(matchesEngine('v0.3.0', '^0.2.3'), false);
  assert.equal(matchesEngine('v26.12.0-rc.1', '>=26.12.0 <27'), null);
  assert.equal(matchesEngine('v26.12.0', '20 - 27'), null);
});

test('disposable worktree finds main checkout, preserves its dirty state and pages current deltas', async t => {
  const { root, base } = await fixture(t);
  const work = join(base, 'thread');
  git(root, 'worktree', 'add', '--detach', work);
  await writeFile(join(root, 'README.md'), 'main dirty\n');
  await writeFile(join(work, 'README.md'), 'thread dirty\nanother line\n');
  await writeFile(join(work, 'one.txt'), 'private contents must not appear\n');
  await writeFile(join(work, 'two.txt'), 'another private value\n');
  const first = await inspectProject({ root: work, limit: 1 });
  assert.equal(first.main.branch, 'main');
  assert.equal(await readFile(join(root, 'README.md'), 'utf8'), 'main dirty\n');
  assert.equal(first.main.state.dirty.total, 1);
  assert.equal(first.current.branch, null);
  assert.equal(first.current.dirty.total, 3);
  assert.equal(first.current.dirty.rows.length, 1);
  assert.equal(first.current.delta.total, 1);
  assert.ok(first.current.delta.rows[0].includes('README.md'));
  assert.equal(JSON.stringify(first).includes('private contents'), false);
  const second = await inspectProject({ root: work, limit: 1, offset: 1, at: first.snapshot });
  assert.equal(second.snapshot, first.snapshot);
  assert.notDeepEqual(second.current.dirty.rows, first.current.dirty.rows);
  await writeFile(join(work, 'third.txt'), 'new\n');
  await assert.rejects(inspectProject({ root: work, at: first.snapshot }), /changed since/u);
});

test('generic Studio-like package exposes instructions and checks without executing them', async t => {
  const { root } = await fixture(t);
  await writeFile(join(root, 'AGENTS.md'), 'Read the project policy\n');
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'studio', engines: { node: '>=20' }, scripts: { check: 'node do-not-run.mjs', build: 'node do-not-run.mjs', deploy: 'node do-not-run.mjs' } }));
  const route = { instructions: ['AGENTS.md'], commands: ['npm run check', 'npm run build'], rules: ['Read CI'], inputs: ['package.json'] };
  await writeFile(join(root, '.agent-context.json'), JSON.stringify({ version: 1, routes: { verification: route } }));
  const result = cli(root);
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.verification.workflow, route);
  assert.deepEqual(Object.keys(report.package.scripts), ['check', 'build']);
  assert.equal(report.runtime.compatible, true);
  assert.ok(report.discovery.routes.includes('AGENTS.md'));
  const blocked = cli(root, ['--preflight']);
  assert.equal(blocked.status, 2);
  assert.match(blocked.stderr, /No supported portable preflight/u);
});

test('Gradle robot discovery offers checks and simulation for instruction review, with no execution', async t => {
  const { root } = await fixture(t);
  await writeFile(join(root, 'build.gradle'), '// fixture\n');
  await writeFile(join(root, 'gradlew'), 'must not execute\n');
  const report = await inspectProject({ root });
  assert.deepEqual(report.manifests, ['build.gradle', 'gradlew']);
  assert.ok(report.verification.candidates.some(command => command.includes('simulateJava')));
});

test('nearest nested route and non-Git projects remain discoverable', async t => {
  const base = await mkdtemp(join(tmpdir(), 'agent-os-project-nongit-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  await writeFile(join(base, 'package.json'), JSON.stringify({ name: 'local-only' }));
  const report = await inspectProject({ root: base });
  assert.equal(report.current, null); assert.equal(report.main, null);
  const { root } = await fixture(t);
  const nested = join(root, 'app'); await mkdir(nested);
  await writeFile(join(root, 'AGENTS.md'), 'root policy\n');
  await writeFile(join(nested, 'AGENTS.md'), 'nested policy\n');
  await writeFile(join(nested, '.agent-context.json'), JSON.stringify({ version: 1, routes: { verification: { commands: ['nested-check'] } } }));
  const found = await inspectProject({ root: nested });
  assert.equal(found.verification.source, 'app/.agent-context.json');
  assert.ok(found.discovery.routes.includes('AGENTS.md'));
  assert.ok(found.discovery.routes.includes('app/AGENTS.md'));
});

test('wrong runtime is refused before invoking the project preflight', async t => {
  const { root } = await fixture(t);
  const major = Number(process.versions.node.split('.')[0]);
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'mikmak-preservation-boundary', engines: { node: `>=${major + 1}.0.0 <${major + 2}` }, scripts: { verify: 'node tools/verification-run.mjs' } }));
  await writeFile(join(root, '.agent-context.json'), JSON.stringify({ version: 1, routes: { verification: { commands: ['npm run verify -- --preflight --profile portable'] } } }));
  await mkdir(join(root, 'tools'));
  await writeFile(join(root, 'tools/verification-run.mjs'), 'throw new Error("must never execute");\n');
  const result = cli(root, ['--preflight', '--node', process.execPath]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /does not establish the required engine/u);
  assert.doesNotMatch(result.stderr, /must never execute/u);
});

test('explicit preflight uses fixed argv and selected npm, and preserves child failure status/output', async t => {
  const { root } = await fixture(t);
  await writeFile(join(root, 'package.json'), JSON.stringify({ name: 'mikmak-preservation-boundary', engines: { node: `>=${process.versions.node}` }, scripts: { verify: 'node tools/verification-run.mjs', preverify: 'must-not-run' } }));
  await writeFile(join(root, '.agent-context.json'), JSON.stringify({ version: 1, routes: { verification: { commands: ['npm run verify -- --preflight --profile portable'] } } }));
  await mkdir(join(root, 'tools'));
  const runner = join(root, 'tools/verification-run.mjs');
  const npm = join(root, 'explicit-npm-cli.js'); await writeFile(npm, '// selection fixture\n');
  await writeFile(runner, 'console.log(JSON.stringify({args:process.argv.slice(2),npm:process.env.npm_execpath,cwd:process.cwd()}));\n');
  const result = spawnSync(process.execPath, [script, '--root', root, '--node', process.execPath, '--npm', npm, '--preflight'], { encoding: 'utf8', windowsHide: true, env: { ...process.env, npm_execpath: 'untrusted-inherited-cli.js' } });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.preflight.output.args, ['--preflight', '--profile', 'portable']);
  // macOS resolves the temporary directory through /private/var.
  assert.equal(report.preflight.output.npm, await realpath(npm));
  assert.equal(report.preflight.output.cwd, await realpath(root));
  await writeFile(runner, 'console.log("complete stdout"); console.error("complete stderr"); process.exitCode=7;\n');
  const failed = cli(root, ['--preflight', '--npm', npm]);
  assert.equal(failed.status, 7);
  const error = JSON.parse(failed.stderr);
  assert.equal(error.preflight.exitCode, 7);
  assert.equal(error.preflight.stdout.trim(), 'complete stdout');
  assert.equal(error.preflight.stderr.trim(), 'complete stderr');
});

test('unsupported engine and invalid CLI inputs fail closed', async t => {
  const { root } = await fixture(t);
  for (const args of [['--limit', '0'], ['--base', 'main'], ['--unknown'], ['--npm', 'unused']]) {
    const result = cli(root, args); assert.equal(result.status, 2, result.stdout);
    assert.equal(JSON.parse(result.stderr).kind, 'project-efficiency-error');
  }
});
