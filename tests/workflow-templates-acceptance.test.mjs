import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, cp, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { lifecycle } from '../scripts/workflow-templates/lifecycle.mjs';
import { improvements } from '../scripts/workflow-templates/improvements.mjs';
import { enroll, syncEnrolled } from '../scripts/workflow-templates/enrolled.mjs';

const id = 'autonomous-delivery';
const baseline = "process.stdout.write('blocked\\n');\n";
const corrected = "process.stdout.write('ready\\n');\n";

async function put(path, body) {
  await mkdir(join(path, '..'), { recursive: true });
  await writeFile(path, typeof body === 'string' ? body : JSON.stringify(body, null, 2) + '\n');
}

function git(root, ...args) {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return result.stdout.trim();
}

async function fixture(t) {
  const area = await mkdtemp(join(tmpdir(), 'workflow-acceptance-'));
  t.after(() => rm(area, { recursive: true, force: true }));
  const root = join(area, 'distribution');
  const project = join(area, 'first-adopter');
  const second = join(area, 'second-adopter');
  const packageRoot = 'templates/workflows/autonomous-delivery/1.0.0';
  for (const path of [root, project, second]) {
    await mkdir(path, { recursive: true });
    git(path, 'init', '-q');
    git(path, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid',
      'commit', '-qm', 'baseline', '--allow-empty');
  }
  const entry = { id, name: 'Autonomous Delivery', description: 'Independent verification fixture', latest: '1.0.0',
    versions: [{ version: '1.0.0', root: packageRoot,
      files: [{ source: 'guide.md', target: 'docs/guide.md', component: 'core' },
        { source: 'runner.mjs', target: '.agents/workflows/autonomous-delivery/runner.mjs', component: 'core' }],
      defaults: {}, parameters: {}, components: ['core'], platforms: ['win32', 'darwin', 'linux'], node: '>=20' }] };
  await put(join(root, 'manifest/workflow-templates.json'), { version: 1, templates: [entry] });
  await put(join(root, packageRoot, 'guide.md'), '# Shared verification\n');
  await put(join(root, packageRoot, 'runner.mjs'), baseline);
  git(root, 'add', '.');
  git(root, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'template');
  const args = path => ['--project', path, '--template', id];
  const run = (verb, path = project, rest = []) => lifecycle(root, [verb, ...args(path), ...rest]);
  const apply = async (verb, path = project, rest = []) => {
    const preview = await run(verb, path, rest);
    assert.equal(preview.conflicts?.length ?? 0, 0, JSON.stringify(preview));
    assert.match(preview.planDigest, /^[a-f0-9]{64}$/);
    return run(verb, path, [...rest, '--apply', '--plan-digest', preview.planDigest]);
  };
  return { area, root, project, second, entry, packageRoot, args, run, apply };
}

test('adoption preview is read-only and a changed target invalidates its digest', async t => {
  const f = await fixture(t);
  const preview = await f.run('adopt');
  await assert.rejects(readFile(join(f.project, 'docs/guide.md')), /ENOENT/);
  await put(join(f.project, 'docs/guide.md'), 'Existing author-owned guide\n');
  await assert.rejects(f.run('adopt', f.project, ['--apply', '--plan-digest', preview.planDigest]),
    /digest|changed|conflict|owned/i);
  assert.equal(await readFile(join(f.project, 'docs/guide.md'), 'utf8'), 'Existing author-owned guide\n');
});

test('update preserves a local customization where the upstream file is unchanged', async t => {
  const f = await fixture(t);
  await f.apply('adopt', f.project, ['--channel', 'compatible']);
  await put(join(f.project, 'docs/guide.md'), '# Project-specific verification\n');
  const next = { ...f.entry.versions[0], version: '1.0.1', root: 'templates/workflows/autonomous-delivery/1.0.1' };
  await put(join(f.root, next.root, 'guide.md'), '# Shared verification\n');
  await put(join(f.root, next.root, 'runner.mjs'), corrected);
  f.entry.versions.push(next);
  f.entry.latest = next.version;
  await put(join(f.root, 'manifest/workflow-templates.json'), { version: 1, templates: [f.entry] });
  await f.apply('update');
  assert.equal(await readFile(join(f.project, 'docs/guide.md'), 'utf8'), '# Project-specific verification\n');
  assert.equal(await readFile(join(f.project, '.agents/workflows/autonomous-delivery/runner.mjs'), 'utf8'), corrected);
  await f.apply('rollback');
  assert.equal(await readFile(join(f.project, '.agents/workflows/autonomous-delivery/runner.mjs'), 'utf8'), baseline);
  assert.equal(await readFile(join(f.project, 'docs/guide.md'), 'utf8'), '# Project-specific verification\n');
});

test('an upstream and project edit to the same file is a visible conflict', async t => {
  const f = await fixture(t);
  await f.apply('adopt');
  await put(join(f.project, 'docs/guide.md'), 'A deliberate local rule\n');
  const next = { ...f.entry.versions[0], version: '1.0.1', root: 'templates/workflows/autonomous-delivery/1.0.1' };
  await put(join(f.root, next.root, 'guide.md'), 'A different upstream rule\n');
  await put(join(f.root, next.root, 'runner.mjs'), corrected);
  f.entry.versions.push(next);
  f.entry.latest = next.version;
  await put(join(f.root, 'manifest/workflow-templates.json'), { version: 1, templates: [f.entry] });
  const preview = await f.run('update');
  assert.ok(preview.conflicts.length, JSON.stringify(preview));
  const refused = await f.run('update', f.project, ['--apply', '--plan-digest', preview.planDigest]);
  assert.equal(refused.applied, false);
  assert.ok(refused.conflicts.length);
  assert.equal(await readFile(join(f.project, 'docs/guide.md'), 'utf8'), 'A deliberate local rule\n');
  assert.equal(await readFile(join(f.project, '.agents/workflows/autonomous-delivery/runner.mjs'), 'utf8'), baseline);
});

test('a catalog target outside the project is rejected before any output is written', async t => {
  const f = await fixture(t);
  f.entry.versions[0].files[0].target = '../outside.md';
  await put(join(f.root, 'manifest/workflow-templates.json'), { version: 1, templates: [f.entry] });
  await assert.rejects(f.run('adopt'), /relative|unsafe|escape|path/i);
  await assert.rejects(readFile(join(f.area, 'outside.md')), /ENOENT/);
  await assert.rejects(readFile(join(f.project, '.agents/workflows/autonomous-delivery/runner.mjs')), /ENOENT/);
});

test('existing project instructions are never silently replaced by adoption', async t => {
  const f = await fixture(t);
  const instructions = 'Human-owned scope and permissions\n';
  await put(join(f.project, 'AGENTS.md'), instructions);
  await f.apply('adopt');
  assert.equal(await readFile(join(f.project, 'AGENTS.md'), 'utf8'), instructions);
});

test('a redirected project output directory cannot write into a neighboring tree', async t => {
  const f = await fixture(t);
  const outside = join(f.area, 'neighboring-project');
  await mkdir(outside);
  try {
    await symlink(outside, join(f.project, 'docs'), process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (['EPERM', 'EACCES', 'ENOSYS'].includes(error.code)) return t.skip('Host cannot create the symlink control');
    throw error;
  }
  await assert.rejects(f.run('adopt'), /link|redirect|escape|path/i);
  await assert.rejects(readFile(join(outside, 'guide.md')), /ENOENT/);
});

test('a redirected package source is rejected before adopting external content', async t => {
  const f = await fixture(t);
  const outside = join(f.area, 'external-source');
  await mkdir(outside);
  await put(join(outside, 'guide.md'), 'private neighboring source\n');
  await put(join(outside, 'runner.mjs'), corrected);
  await rm(join(f.root, f.packageRoot), { recursive: true });
  try {
    await symlink(outside, join(f.root, f.packageRoot), process.platform === 'win32' ? 'junction' : 'dir');
  } catch (error) {
    if (['EPERM', 'EACCES', 'ENOSYS'].includes(error.code)) return t.skip('Host cannot create the symlink control');
    throw error;
  }
  await assert.rejects(f.run('adopt'), /link|redirect|escape|path/i);
  await assert.rejects(readFile(join(f.project, 'docs/guide.md')), /ENOENT/);
});

test('pinned enrollment does not silently move when a compatible release appears', async t => {
  const f = await fixture(t);
  await f.apply('adopt', f.project, ['--channel', 'pinned']);
  const next = { ...f.entry.versions[0], version: '1.0.1', root: 'templates/workflows/autonomous-delivery/1.0.1' };
  await put(join(f.root, next.root, 'guide.md'), '# Shared verification\n');
  await put(join(f.root, next.root, 'runner.mjs'), corrected);
  f.entry.versions.push(next);
  f.entry.latest = next.version;
  await put(join(f.root, 'manifest/workflow-templates.json'), { version: 1, templates: [f.entry] });
  await f.run('sync');
  assert.equal(await readFile(join(f.project, '.agents/workflows/autonomous-delivery/runner.mjs'), 'utf8'), baseline);
});

test('composition cannot claim a second source at an already selected target', async t => {
  const f = await fixture(t);
  f.entry.versions[0].files.push({ source: 'runner.mjs', target: 'docs/guide.md', component: 'core' });
  await put(join(f.root, 'manifest/workflow-templates.json'), { version: 1, templates: [f.entry] });
  await assert.rejects(f.run('adopt'), /duplicate|collision|target|conflict/i);
  await assert.rejects(readFile(join(f.project, 'docs/guide.md')), /ENOENT/);
});

test('unsupported platform reports incompatibility and cannot apply adoption', async t => {
  const f = await fixture(t);
  f.entry.versions[0].platforms = ['unsupported-platform'];
  await put(join(f.root, 'manifest/workflow-templates.json'), { version: 1, templates: [f.entry] });
  const preview = await f.run('adopt');
  assert.match(JSON.stringify(preview.conflicts), /platform|compatib|supported/i);
  await assert.rejects(f.run('adopt', f.project, ['--apply', '--plan-digest', preview.planDigest]), /platform|compatib|supported/i);
  await assert.rejects(readFile(join(f.project, 'docs/guide.md')), /ENOENT/);
});

function execute(path, args = []) {
  const result = spawnSync(process.execPath, [...args, path], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return { command: [process.execPath, ...args, path], exitCode: result.status,
    stdout: result.stdout, stderr: result.stderr };
}

async function currentRuntime() {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const catalog = JSON.parse(await readFile(join(root, 'manifest/workflow-templates.json'), 'utf8'));
  const template = catalog.templates.find(item => item.id === id);
  return join(root, template.versions.find(version => version.version === template.latest).root);
}

async function candidate(f) {
  const runner = join(f.project, '.agents/workflows/autonomous-delivery/runner.mjs');
  const before = execute(runner);
  assert.equal(before.stdout, 'blocked\n');
  await put(runner, corrected);
  const after = execute(runner);
  assert.equal(after.stdout, 'ready\n');
  const assessment = await improvements(f.root, ['assess', ...f.args(f.project), '--by', 'producer',
    '--classification', 'general', '--reason', 'The workflow reports blocked after successful verification']);
  assert.ok(assessment.changed.length, JSON.stringify(assessment));
  assert.doesNotMatch(JSON.stringify(assessment), /process\.stdout|ready\\n|blocked\\n/,
    'Assessment must describe changed identities without copying private working file contents');
  const payload = join(f.area, 'sanitized-proposal.json');
  await put(payload, { schemaVersion: 1, author: 'producer', classification: 'general',
    reason: 'Successful verification should produce the ready disposition', sanitized: true,
    releaseNotes: 'Correct the successful disposition', migration: 'No project configuration changes',
    version: '1.0.1', files: [{ source: 'runner.mjs', content: corrected }] });
  const proposal = await improvements(f.root, ['propose', ...f.args(f.project),
    '--assessment', assessment.id, '--input', payload]);
  const regression = join(f.area, 'regression.json');
  const compatibility = join(f.area, 'compatibility.json');
  const evidence = { schemaVersion: 1, candidate: proposal.id, payloadHash: proposal.payloadHash,
    exitCode: 0, scope: 'Successful disposition without a change to command syntax', checks: ['passed'] };
  await put(regression, { ...evidence, kind: 'regression', command: after.command,
    checks: [{ name: 'reproduced-old-disposition', before: before.stdout, after: after.stdout, passed: true }] });
  const parsed = execute(runner, ['--check']);
  await put(compatibility, { ...evidence, kind: 'compatibility', command: parsed.command,
    checks: [{ name: 'same supported Node syntax', passed: true }] });
  return { proposal, assessment, regression, compatibility, payload };
}

test('a general improvement reaches a second adopter with customization and rollback intact', async t => {
  const f = await fixture(t);
  await f.apply('adopt', f.project, ['--channel', 'compatible']);
  await f.apply('adopt', f.second, ['--channel', 'compatible']);
  await put(join(f.second, 'docs/guide.md'), '# Second project owns this local rule\n');
  const c = await candidate(f);
  await assert.rejects(improvements(f.root, ['review', ...f.args(f.project), '--id', c.proposal.id,
    '--by', 'producer', '--decision', 'approve', '--note', 'Cannot approve own work',
    '--regression', c.regression, '--compatibility', c.compatibility]), /independent/i);
  await assert.rejects(improvements(f.root, ['promote', ...f.args(f.project), '--id', c.proposal.id]), /review/i);
  await improvements(f.root, ['review', ...f.args(f.project), '--id', c.proposal.id,
    '--by', 'independent-reviewer', '--decision', 'approve', '--note', 'Verified actual regression and compatibility controls',
    '--regression', c.regression, '--compatibility', c.compatibility]);
  const preview = await improvements(f.root, ['promote', ...f.args(f.project), '--id', c.proposal.id]);
  assert.match(preview.planDigest, /^[a-f0-9]{64}$/);
  await assert.rejects(readFile(join(f.root, 'templates/workflows/autonomous-delivery/1.0.1/runner.mjs')), /ENOENT/);
  const promoted = await improvements(f.root, ['promote', ...f.args(f.project), '--id', c.proposal.id,
    '--apply', '--plan-digest', preview.planDigest]);
  assert.equal(promoted.version, '1.0.1');
  assert.equal(await readFile(join(f.root, f.packageRoot, 'runner.mjs'), 'utf8'), baseline,
    'Promotion may not rewrite the already adopted release');
  await f.apply('sync', f.second);
  const adoptedRunner = join(f.second, '.agents/workflows/autonomous-delivery/runner.mjs');
  assert.equal(execute(adoptedRunner).stdout, 'ready\n');
  assert.equal(await readFile(join(f.second, 'docs/guide.md'), 'utf8'), '# Second project owns this local rule\n');
  await f.apply('rollback', f.second);
  assert.equal(execute(adoptedRunner).stdout, 'blocked\n');
  assert.equal(await readFile(join(f.second, 'docs/guide.md'), 'utf8'), '# Second project owns this local rule\n');
});

test('changing reviewed evidence prevents portable promotion', async t => {
  const f = await fixture(t);
  await f.apply('adopt');
  const c = await candidate(f);
  await improvements(f.root, ['review', ...f.args(f.project), '--id', c.proposal.id,
    '--by', 'independent-reviewer', '--decision', 'approve', '--note', 'Both actual controls inspected',
    '--regression', c.regression, '--compatibility', c.compatibility]);
  await put(c.regression, { kind: 'regression', exitCode: 0, content: 'changed after approval' });
  await assert.rejects(improvements(f.root, ['promote', ...f.args(f.project), '--id', c.proposal.id]), /evidence|changed/i);
  assert.equal(JSON.parse(await readFile(join(f.root, 'manifest/workflow-templates.json'), 'utf8')).templates[0].latest, '1.0.0');
});

test('a proposal with a private machine path is rejected without changing portable source', async t => {
  const f = await fixture(t);
  await f.apply('adopt');
  const c = await candidate(f);
  const input = JSON.parse(await readFile(c.payload, 'utf8'));
  input.files[0].content = 'const privateState = "C:/Users/private/session";\n';
  await put(c.payload, input);
  await assert.rejects(improvements(f.root, ['propose', ...f.args(f.project),
    '--assessment', c.assessment.id, '--input', c.payload]), /private|absolute/i);
  assert.equal(await readFile(join(f.root, f.packageRoot, 'runner.mjs'), 'utf8'), baseline);
  assert.equal(JSON.parse(await readFile(join(f.root, 'manifest/workflow-templates.json'), 'utf8')).templates[0].latest, '1.0.0');
});

test('a failed regression cannot earn approved promotion', async t => {
  const f = await fixture(t);
  await f.apply('adopt');
  const c = await candidate(f);
  const proof = JSON.parse(await readFile(c.regression, 'utf8'));
  proof.exitCode = 17;
  await put(c.regression, proof);
  await assert.rejects(improvements(f.root, ['review', ...f.args(f.project), '--id', c.proposal.id,
    '--by', 'independent-reviewer', '--decision', 'approve', '--note', 'Cannot approve a failing regression',
    '--regression', c.regression, '--compatibility', c.compatibility]), /evidence|successful|exit|bound/i);
  await assert.rejects(improvements(f.root, ['promote', ...f.args(f.project), '--id', c.proposal.id]), /review/i);
});

test('portable release metadata receives the same private-path screening as file content', async t => {
  const f = await fixture(t);
  await f.apply('adopt');
  const c = await candidate(f);
  const input = JSON.parse(await readFile(c.payload, 'utf8'));
  input.releaseNotes = 'Recovered private source at C:/Users/private/session';
  await put(c.payload, input);
  await assert.rejects(improvements(f.root, ['propose', ...f.args(f.project),
    '--assessment', c.assessment.id, '--input', c.payload]), /private|absolute/i);
  assert.equal(JSON.parse(await readFile(join(f.root, 'manifest/workflow-templates.json'), 'utf8')).templates[0].latest, '1.0.0');
});

test('project drift after independent approval prevents promotion of stale evidence', async t => {
  const f = await fixture(t);
  await f.apply('adopt');
  const c = await candidate(f);
  await improvements(f.root, ['review', ...f.args(f.project), '--id', c.proposal.id,
    '--by', 'independent-reviewer', '--decision', 'approve', '--note', 'Current source controls passed',
    '--regression', c.regression, '--compatibility', c.compatibility]);
  await put(join(f.project, '.agents/workflows/autonomous-delivery/runner.mjs'), "process.stdout.write('later change\\n');\n");
  await assert.rejects(improvements(f.root, ['promote', ...f.args(f.project), '--id', c.proposal.id]), /changed|assessment/i);
});

test('the adopted adapter preserves a real guarded failure and refuses replay', async t => {
  const f = await fixture(t);
  const files = join(f.project, '.agents/workflows/autonomous-delivery');
  const source = await currentRuntime();
  await cp(source, files, { recursive: true });
  const python = process.platform === 'win32' ? 'python' : 'python3';
  const core = process.platform === 'win32' ? spawnSync('pwsh', ['-NoProfile', '-Command', '(Get-Process -Id $PID).Path'],
    { encoding: 'utf8' }).stdout.trim() : await realpath('/bin/sh');
  assert.ok(core, 'The supported host must provide its shell');
  const sha = data => createHash('sha256').update(data).digest('hex');
  const config = JSON.parse(await readFile(join(files, 'runtime.json'), 'utf8'));
  config.profiles.guard = { enabled: true, runtimeHash: sha(await readFile(core)), physicalGiB: 1,
    commitGiB: 1, slots: 1, timeoutSeconds: 15,
    qualification: { by: 'independent-fixture', reference: 'disposable-shell-control', scope: 'one harmless exit17' } };
  await put(join(files, 'runtime.json'), config);
  const name = process.platform === 'win32' ? 'guard.ps1' : 'guard.sh';
  await put(join(f.project, name), process.platform === 'win32' ?
    "[Console]::Out.WriteLine('own output'); [Console]::Error.WriteLine('own error'); exit 17\n" :
    "printf 'own output\\n'; printf 'own error\\n' >&2; exit 17\n");
  git(f.project, 'add', '.');
  git(f.project, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'guard fixture');
  const head = git(f.project, 'rev-parse', 'HEAD');
  // Windows TEMP can use an 8.3 alias. Launch from the same canonical
  // checkout that the worker obtains from Git before enforcing root identity.
  const checkout = await realpath(f.project);
  const run = (...args) => {
    const result = spawnSync(python, ['-B', join(files, 'worker.py'), ...args],
      { cwd: checkout, encoding: 'utf8', timeout: 25000 });
    assert.equal(result.error, undefined, result.error?.message);
    return { ...result, data: result.stdout.trim() ? JSON.parse(result.stdout) : null };
  };
  const activation = run('activate', '--by', 'lead', '--note', 'Independent disposable adapter test');
  assert.equal(activation.status, 0, activation.stderr + activation.stdout);
  const args = ['run', 'guard', name, '--by', 'fixture', '--head', head,
    '--sha256', sha(await readFile(join(f.project, name))), process.platform === 'win32' ? '--pwsh' : '--shell', core];
  const result = run(...args);
  assert.equal(result.status, 17, result.stderr + result.stdout);
  assert.equal(result.data.childExit, 17);
  assert.equal(result.data.state, 'failed');
  const attempt = result.data.evidence;
  assert.match(await readFile(join(attempt, 'stdout.log'), 'utf8'), /own output/);
  assert.match(await readFile(join(attempt, 'stderr.log'), 'utf8'), /own error/);
  const repeat = run(...args);
  assert.equal(repeat.status, 2, repeat.stderr + repeat.stdout);
  assert.match(repeat.data.reason, /consumed/i);
  assert.equal(repeat.data.childExit, null);
  for (const directory of [attempt, repeat.data.evidence]) {
    for (let i = 0; i < 40; i++) {
      try { assert.ok(JSON.parse(await readFile(join(directory, 'drained.json'), 'utf8')).token); break; }
      catch (error) { if (i === 39) throw error; await new Promise(resolve => setTimeout(resolve, 50)); }
    }
  }
  assert.deepEqual(run('slots').data.queue, []);
  assert.equal(run('pause', '--by', 'lead', '--note', 'Independent adapter control closed').status, 0);
});

test('one held enrolled project does not block an eligible independent adopter', async t => {
  const f = await fixture(t);
  const home = join(f.area, 'private-enrollment');
  await f.apply('adopt', f.project, ['--channel', 'compatible']);
  await f.apply('adopt', f.second, ['--channel', 'compatible']);
  await enroll(f.root, f.project, id, home);
  await enroll(f.root, f.second, id, home);
  await put(join(f.project, '.agents/workflows/autonomous-delivery/runner.mjs'), 'A local workflow implementation\n');
  const next = { ...f.entry.versions[0], version: '1.0.1', root: 'templates/workflows/autonomous-delivery/1.0.1' };
  await put(join(f.root, next.root, 'guide.md'), '# Shared verification\n');
  await put(join(f.root, next.root, 'runner.mjs'), corrected);
  f.entry.versions.push(next);
  f.entry.latest = next.version;
  await put(join(f.root, 'manifest/workflow-templates.json'), { version: 1, templates: [f.entry] });
  const result = await syncEnrolled(f.root, ['--state-home', home, '--apply']);
  assert.equal(result.enrolled, 2);
  assert.equal(result.pending, 1);
  assert.equal(await readFile(join(f.project, '.agents/workflows/autonomous-delivery/runner.mjs'), 'utf8'), 'A local workflow implementation\n');
  assert.equal(execute(join(f.second, '.agents/workflows/autonomous-delivery/runner.mjs')).stdout, 'ready\n');
});

test('an existing implementation can be watched without claiming, copying or overwriting it', async t => {
  const f = await fixture(t);
  await f.apply('adopt', f.project, ['--channel', 'compatible']);
  const legacy = join(f.project, 'tools/existing.mjs');
  await put(legacy, 'Original project-specific implementation\n');
  git(f.project, 'add', 'tools/existing.mjs');
  git(f.project, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'existing workflow');
  await f.apply('watch', f.project, ['--source', 'tools/existing.mjs', '--template-source', 'runner.mjs']);
  const changed = 'Private project implementation changed here\n';
  await put(legacy, changed);
  const status = await f.run('status');
  assert.deepEqual(status.adoptions.find(item => item.id === id).watchDrift,
    [{ path: 'tools/existing.mjs', source: 'runner.mjs', state: 'changed' }]);
  const check = await improvements(f.root, ['check', ...f.args(f.project)]);
  const drift = check.changed.find(item => item.kind === 'watched');
  assert.equal(drift.target, 'tools/existing.mjs');
  assert.equal(drift.source, 'runner.mjs');
  assert.equal(check.assessmentRequired, true);
  assert.doesNotMatch(JSON.stringify(check), /Private project implementation changed here/);
  const assessment = await improvements(f.root, ['assess', ...f.args(f.project), '--by', 'owner',
    '--classification', 'project', '--reason', 'This adaptation belongs to this project']);
  assert.equal(assessment.status, 'project-only');
  assert.equal((await improvements(f.root, ['check', ...f.args(f.project)])).assessmentRequired, false);
  const next = { ...f.entry.versions[0], version: '1.0.1', root: 'templates/workflows/autonomous-delivery/1.0.1' };
  await put(join(f.root, next.root, 'guide.md'), '# Shared verification\n');
  await put(join(f.root, next.root, 'runner.mjs'), corrected);
  f.entry.versions.push(next);
  f.entry.latest = next.version;
  await put(join(f.root, 'manifest/workflow-templates.json'), { version: 1, templates: [f.entry] });
  await f.apply('sync');
  assert.equal(await readFile(legacy, 'utf8'), changed);
  const binding = JSON.parse(await readFile(join(f.project, '.agent-os/templates.json'), 'utf8'));
  assert.equal(binding.adoptions[id].watches.length, 1);
  assert.equal(binding.adoptions[id].files['tools/existing.mjs'], undefined);
});

test('equivalent Windows short checkout paths share handoff state and freeze the same canonical source',
  { skip: process.platform !== 'win32' ? 'Requires actual Windows short-path aliases' : false }, async t => {
  const f = await fixture(t);
  const files = join(f.project, '.agents/workflows/autonomous-delivery');
  await cp(await currentRuntime(), files, { recursive: true });
  await put(join(f.project, 'task.mjs'), 'export const task = 1;\n');
  git(f.project, 'add', '.');
  git(f.project, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'alias control');
  const python = 'python';
  const code = [
    'import ctypes,json,sys',
    "f=ctypes.WinDLL('kernel32',use_last_error=True).GetShortPathNameW",
    'f.argtypes=[ctypes.c_wchar_p,ctypes.c_wchar_p,ctypes.c_uint32]',
    'f.restype=ctypes.c_uint32',
    'b=ctypes.create_unicode_buffer(32768)',
    'n=f(sys.argv[1],b,len(b))',
    'assert n and n<len(b)',
    'print(json.dumps(b.value))'
  ].join('\n');
  const converted = spawnSync(python, ['-I', '-c', code, f.project], { encoding: 'utf8', timeout: 10000 });
  assert.equal(converted.status, 0, converted.stderr);
  const alias = JSON.parse(converted.stdout);
  if (alias.toLowerCase() === f.project.toLowerCase()) return t.skip('Windows host has no short alias for this fixture');
  const cli = (cwd, ...args) => {
    const result = spawnSync(python, ['-B', join(files, 'worker.py'), ...args],
      { cwd, encoding: 'utf8', timeout: 15000 });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    return JSON.parse(result.stdout);
  };
  assert.deepEqual(cli(alias, 'list'), cli(f.project, 'list'));
  const record = cli(alias, 'open', 'alias-case', '--by', 'owner', '--kind', 'code',
    '--paths', 'task.mjs', '--note', 'בדיקת נתיב');
  assert.equal(record.status, 'working');
  const row = cli(f.project, 'show', 'alias-case');
  assert.equal(row.root.toLowerCase(), (await realpath(f.project)).toLowerCase());
  assert.equal(row.outcome, 'בדיקת נתיב');
  await put(join(f.project, 'task.mjs'), 'export const task = 2;\n');
  git(f.project, 'add', 'task.mjs');
  git(f.project, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'owned change');
  const frozen = cli(alias, 'freeze', 'alias-case', '--by', 'owner', '--note', 'Canonical snapshot');
  assert.equal(frozen.status, 'frozen');
  assert.equal(frozen.head, git(f.project, 'rev-parse', 'HEAD'));
  assert.deepEqual(cli(alias, 'slots').queue, []);
});
