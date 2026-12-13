import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, cp, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { pythonExecutable } from './portable-test-support.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const packagePath = join(root, 'templates/workflows/autonomous-delivery/2.0.0');
const hash = value => createHash('sha256').update(value).digest('hex');

function execute(command, args, cwd, expected = 0, env = {}) {
  const result = spawnSync(command, args.map(String), {
    cwd, encoding: 'utf8', timeout: 30000, windowsHide: true,
    env: { ...process.env, ...env, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', PYTHONUTF8: '1' },
  });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, expected,
    JSON.stringify({ command, args, expected, actual: result.status, stdout: result.stdout, stderr: result.stderr }));
  return result;
}

async function put(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n');
}

async function terminalFixture(t, filename = 'owned.txt', owner = 'lead') {
  const area = await realpath(await mkdtemp(join(tmpdir(), 'complete-delivery-contract-')));
  t.after(() => rm(area, { recursive: true, force: true }));
  const author = join(area, 'author'), target = join(area, 'receiving'), runtime = join(area, 'runtime');
  await mkdir(author); await mkdir(runtime);
  for (const name of ['worker.py', 'worker_slots.py', 'runtime.json'])
    await cp(join(packagePath, name), join(runtime, name));
  const configuration = JSON.parse(await readFile(join(runtime, 'runtime.json'), 'utf8'));
  configuration.handoffPolicy = { designationActors: ['lead'], receivers: ['reviewer'] };
  await put(join(runtime, 'runtime.json'), configuration);
  const gitConfig = join(area, 'empty.gitconfig'); await put(gitConfig, '');
  const environment = { GIT_CONFIG_GLOBAL: gitConfig };
  const git = (cwd, ...args) => execute('git', ['-c', 'user.name=Workflow fixture',
    '-c', 'user.email=workflow@example.invalid', ...args], cwd, 0, environment).stdout.trim();
  git(author, 'init', '-q', '--initial-branch=main');
  const source = 'src/' + filename;
  await put(join(author, source), 'before\n'); git(author, 'add', '.'); git(author, 'commit', '-qm', 'baseline');
  const base = git(author, 'rev-parse', 'HEAD');
  git(author, 'worktree', 'add', '-q', '-b', 'receiving', target, base);
  const python = pythonExecutable();
  const cli = (cwd, args, expected = 0) => {
    const result = execute(python, ['-B', join(runtime, 'worker.py'), ...args], cwd, expected, environment);
    try { return JSON.parse(result.stdout); } catch { return result.stderr + result.stdout; }
  };
  const action = (verb, actor = 'lead', extra = [], expected = 0, cwd = author, id = 'lead-change') =>
    cli(cwd, [verb, id, '--by', actor, '--note', 'Independent complete-workflow contract', ...extra], expected);
  const proof = async (name, content = 'Observed bounded acceptance\n') => {
    const path = join(area, name + '.txt'); await put(path, content); return path;
  };
  const authority = await proof('authority'), acknowledgment = await proof('acknowledgment');
  const acceptance = await proof('acceptance'), review = await proof('review');
  action('open', owner, ['--kind', 'code', '--paths', source]);
  if (owner !== 'lead') {
    assert.equal(action('block', owner).status, 'blocked');
    assert.equal(action('resume', owner).status, 'working');
  }
  await put(join(author, source), 'reviewed source\n');
  git(author, 'add', '.'); git(author, 'commit', '-qm', 'coherent source');
  const head = git(author, 'rev-parse', 'HEAD');
  action('freeze', owner);
  for (const gate of ['focused', 'consumer'])
    action('record', owner, ['--gate', gate, '--file', await proof(gate), '--exit', '0']);
  action('request', owner, ['--peer', 'reviewer']);
  cli(author, ['review', 'lead-change', 'pass', '--by', 'reviewer', '--file', review, '--note', 'Independent exact source review']);
  action('submit', owner);
  git(target, 'merge', '--ff-only', head);
  const designate = (actions = 'integrate,accept,return', peer = 'reviewer', expected = 0) =>
    action('designate', 'lead', ['--peer', peer, '--target', target, '--actions', actions, '--file', authority], expected);
  const acknowledge = (expected = 0, cwd = target) =>
    action('acknowledge', 'reviewer', ['--file', acknowledgment], expected, cwd);
  const show = () => cli(author, ['show', 'lead-change']);
  const history = () => cli(author, ['history', 'lead-change']);
  const refuseUnchanged = call => {
    const before = { row: show(), history: history() };
    call(); assert.deepEqual({ row: show(), history: history() }, before);
  };
  return { area, author, target, runtime, source, base, head, authority, acknowledgment,
    acceptance, review, configuration, git, cli, action, designate, acknowledge, show, history, refuseUnchanged };
}

test('lead-authored submission requires acknowledged independent receiver and retains actual attribution', async t => {
  const f = await terminalFixture(t);
  f.refuseUnchanged(() => f.action('integrate', 'lead', ['--commit', f.head], 2, f.target));
  f.designate();
  f.refuseUnchanged(() => f.action('integrate', 'reviewer', ['--commit', f.head], 2, f.target));
  f.refuseUnchanged(() => f.acknowledge(2, f.author));
  f.acknowledge();
  f.action('integrate', 'reviewer', ['--commit', f.head], 0, f.target);
  f.action('accept', 'reviewer', ['--file', f.acceptance], 0, f.target);
  const row = f.show();
  assert.equal(row.owner, 'lead'); assert.equal(row.status, 'accepted');
  assert.equal(row.review.by, 'reviewer'); assert.equal(row.review.head, f.head);
  assert.equal(row.landed, f.head);
  assert.deepEqual(f.history().slice(-2).map(x => [x.actor, x.action]),
    [['reviewer', 'integrate'], ['reviewer', 'accept']]);
});

test('ordinary nonlead submission retains default independent lead integration and acceptance', async t => {
  const f = await terminalFixture(t, 'owned.txt', 'maker');
  assert.equal(f.show().owner, 'maker'); assert.equal(f.show().receiver, undefined);
  f.action('integrate', 'lead', ['--commit', f.head], 0, f.target);
  f.action('accept', 'lead', ['--file', f.acceptance], 0, f.target);
  assert.equal(f.show().status, 'accepted'); assert.equal(f.show().owner, 'maker');
});

test('receiver designation refuses self, unlisted actor, ungranted actions and revoked authority', async t => {
  const f = await terminalFixture(t);
  f.refuseUnchanged(() => f.designate('integrate,accept', 'lead', 2));
  f.refuseUnchanged(() => f.designate('integrate,accept', 'unknown', 2));
  f.designate('integrate'); f.acknowledge();
  f.refuseUnchanged(() => f.action('reject', 'reviewer', [], 2, f.target));
  f.action('revoke');
  f.refuseUnchanged(() => f.action('integrate', 'reviewer', ['--commit', f.head], 2, f.target));
  assert.equal(f.show().receiver_history.at(-1).revoked_by, 'lead');
});

test('changed authority and acknowledgment evidence cannot authorize receiver integration', async t => {
  const f = await terminalFixture(t);
  f.designate(); f.acknowledge();
  const original = await readFile(f.authority);
  await put(f.authority, 'changed authority\n');
  f.refuseUnchanged(() => f.action('integrate', 'reviewer', ['--commit', f.head], 2, f.target));
  await writeFile(f.authority, original);
  await put(f.acknowledgment, 'changed receiving acknowledgment\n');
  f.refuseUnchanged(() => f.action('integrate', 'reviewer', ['--commit', f.head], 2, f.target));
});

test('policy revocation and changed independent source review invalidate a receiver', async t => {
  const f = await terminalFixture(t);
  f.designate(); f.acknowledge();
  await put(join(f.runtime, 'runtime.json'), { ...f.configuration,
    handoffPolicy: { designationActors: ['lead'], receivers: [] } });
  f.refuseUnchanged(() => f.action('integrate', 'reviewer', ['--commit', f.head], 2, f.target));
  await put(join(f.runtime, 'runtime.json'), f.configuration);
  await put(f.review, 'changed peer review\n');
  f.refuseUnchanged(() => f.action('integrate', 'reviewer', ['--commit', f.head], 2, f.target));
});

test('malformed policy cannot authorize an actor by string containment', async t => {
  const f = await terminalFixture(t);
  for (const policy of [
    { designationActors: 'lead', receivers: ['reviewer'] },
    { designationActors: ['lead'], receivers: 'reviewer' },
    { designationActors: ['lead'], receivers: ['reviewer'], implicitPermission: true },
  ]) {
    await put(join(f.runtime, 'runtime.json'), { ...f.configuration, handoffPolicy: policy });
    f.refuseUnchanged(() => f.designate('integrate,accept', 'reviewer', 2));
  }
});

test('integration rejects altered landed source even when a tracked name differs in case', async t => {
  const f = await terminalFixture(t, 'Owned.txt');
  f.designate(); f.acknowledge();
  await put(join(f.target, f.source), 'unreviewed receiving edit\n');
  f.git(f.target, 'add', '.'); f.git(f.target, 'commit', '-qm', 'different receiving implementation');
  const landed = f.git(f.target, 'rev-parse', 'HEAD');
  assert.notEqual(f.git(f.target, 'rev-parse', landed + ':' + f.source),
    f.git(f.target, 'rev-parse', f.head + ':' + f.source));
  f.refuseUnchanged(() => f.action('integrate', 'reviewer', ['--commit', landed], 2, f.target));
});

test('receiving acceptance refuses claimed source changed after the recorded landing', async t => {
  const f = await terminalFixture(t);
  f.designate(); f.acknowledge();
  f.action('integrate', 'reviewer', ['--commit', f.head], 0, f.target);
  await put(join(f.target, f.source), 'later unqualified receiving behavior\n');
  f.refuseUnchanged(() => f.action('accept', 'reviewer', ['--file', f.acceptance], 2, f.target));
  f.git(f.target, 'add', '.'); f.git(f.target, 'commit', '-qm', 'later source change');
  f.refuseUnchanged(() => f.action('accept', 'reviewer', ['--file', f.acceptance], 2, f.target));
});

test('return for correction reacquires claims, preserves landing, and invalidates prior acceptance prerequisites', async t => {
  const f = await terminalFixture(t);
  f.designate(); f.acknowledge();
  f.action('integrate', 'reviewer', ['--commit', f.head], 0, f.target);
  f.action('open', 'other', ['--kind', 'code', '--paths', f.source], 0, f.target, 'parallel-source');
  f.refuseUnchanged(() => f.action('return', 'reviewer', ['--file', f.acceptance], 2, f.target));
  f.action('reject', 'lead', [], 0, f.target, 'parallel-source');
  f.action('return', 'reviewer', ['--file', f.acceptance], 0, f.target);
  const row = f.show();
  assert.equal(row.status, 'working'); assert.equal(row.owner, 'lead');
  assert.deepEqual(row.proofs, {}); assert.equal(row.review, undefined); assert.equal(row.receiver, undefined);
  assert.equal(row.receiving_returns.at(-1).landed, f.head);
  assert.equal(f.git(f.target, 'rev-parse', 'HEAD'), f.head);
  f.refuseUnchanged(() => f.action('accept', 'reviewer', ['--file', f.acceptance], 2, f.target));
});

async function distributionFixture(t) {
  const area = await realpath(await mkdtemp(join(tmpdir(), 'complete-workflow-learning-')));
  t.after(() => rm(area, { recursive: true, force: true }));
  const distribution = join(area, 'distribution'), first = join(area, 'first'), second = join(area, 'second');
  const home = join(area, 'private-enrollment');
  for (const folder of [distribution, first, second]) await mkdir(folder);
  const emptyConfig = join(area, 'empty.gitconfig'); await put(emptyConfig, '');
  const git = (cwd, ...args) => execute('git', ['-c', 'user.name=Workflow fixture',
    '-c', 'user.email=workflow@example.invalid', ...args], cwd, 0, { GIT_CONFIG_GLOBAL: emptyConfig }).stdout.trim();
  for (const folder of [distribution, first, second]) {
    git(folder, 'init', '-q', '--initial-branch=main');
    git(folder, 'commit', '-qm', 'baseline', '--allow-empty');
  }
  const packageRoot = 'packages/2.0.0';
  const entry = { id: 'autonomous-delivery', name: 'Complete workflow acceptance fixture', latest: '2.0.0',
    versions: [{ version: '2.0.0', root: packageRoot, components: ['core'], defaults: { projectName: 'Fixture' },
      parameters: { projectName: { type: 'string', required: true } },
      semanticContract: { version: 2, facets: ['requests', 'independent-acceptance'], sources: ['workflow.md'] },
      files: [{ source: 'workflow.md', target: 'docs/workflow.md', component: 'core' },
        { source: 'request.mjs', target: 'tools/request.mjs', component: 'core' },
        { source: 'runtime.json', target: 'config/runtime.json', component: 'core' }] }] };
  const catalog = { version: 1, templates: [entry] };
  await put(join(distribution, 'manifest/workflow-templates.json'), catalog);
  await put(join(distribution, packageRoot, 'workflow.md'), '# {{projectName}}\nA sent message closes its request.\n');
  await put(join(distribution, packageRoot, 'request.mjs'),
    'export const fulfilled = request => Boolean(request.messageSent);\n');
  await put(join(distribution, packageRoot, 'runtime.json'), { enabled: false });
  git(distribution, 'add', '.'); git(distribution, 'commit', '-qm', 'immutable fixture source');
  const { templates } = await import('../scripts/workflow-templates/cli.mjs');
  const run = (verb, project = first, args = []) =>
    templates(distribution, [verb, '--project', project, ...args, '--state-home', home]);
  const apply = async (verb, project = first, args = []) => {
    const preview = await run(verb, project, args);
    assert.deepEqual(preview.conflicts ?? [], [], JSON.stringify(preview));
    const result = await run(verb, project, [...args, '--apply', '--plan-digest', preview.planDigest]);
    assert.equal(result.applied, true, JSON.stringify(result)); return result;
  };
  const policy = project => ({ role: project === first ? 'single-owner' : 'persistent-domains',
    model: project === first ? 'project-model-one' : 'project-model-two' });
  for (const project of [first, second]) {
    const config = join(area, project === first ? 'first-config.json' : 'second-config.json');
    await put(config, { projectName: project === first ? 'First' : 'Second' });
    await apply('adopt', project, ['--channel', 'compatible', '--config', config]);
    await put(join(project, 'delivery-policy.json'), policy(project));
    if (project === second)
      await put(join(project, 'config/runtime.json'), { enabled: false, qualification: 'Local unactivated configuration' });
    git(project, 'add', '.'); git(project, 'commit', '-qm', 'local adoption and deliberate configuration');
  }
  return { area, distribution, first, second, home, run, apply, git, entry, catalog, templates, policy };
}

test('behavior-only lesson promotes one tested correction to two adopters while honoring private holds and local choices', async t => {
  const f = await distributionFixture(t);
  assert.deepEqual((await f.run('check')).changed, []);
  const runner = join(f.first, 'tools/request.mjs');
  const check = path => `import { fulfilled } from ${JSON.stringify(pathToFileURL(path).href)};` +
    "if (fulfilled({messageSent:true,fulfilledEvidence:false}) !== false || fulfilled({fulfilledEvidence:true}) !== true) process.exit(9);";
  execute(process.execPath, ['--input-type=module', '-e', check(runner)], f.first, 9);
  const reference = 'docs/workflow.md';
  const incident = join(f.area, 'sanitized-incident.json');
  await put(incident, { schemaVersion: 1, id: 'message-is-not-fulfillment',
    reason: 'A notification was being treated as completed work.',
    applicability: 'Request disposition requires the requested outcome and evidence.',
    sourceRefs: [{ path: reference, hash: hash(await readFile(join(f.first, reference))) }],
    owner: 'author', next: 'Review an extracted portable correction' });
  const assessment = await f.run('assess', f.first,
    ['--by', 'author', '--classification', 'general', '--incident', incident]);
  assert.deepEqual(assessment.changed, []);
  const corrected = 'export const fulfilled = request => Boolean(request.fulfilledEvidence);\n';
  const payload = join(f.area, 'proposal.json');
  await put(payload, { schemaVersion: 1, version: '2.0.1', author: 'author', classification: 'general',
    reason: 'Fix request completion without changing authority or acceptance requirements.', sanitized: true,
    semanticImpact: 'compatible', releaseNotes: 'Keep requests open until their outcome has evidence.',
    migration: 'No scope, role, model or runtime activation changes.',
    files: [{ source: 'workflow.md', content: '# {{projectName}}\nA sent message leaves its request open until fulfilled with evidence.\n' },
      { source: 'request.mjs', content: corrected }] });
  const candidate = await f.run('propose', f.first, ['--assessment', assessment.id, '--input', payload]);
  const candidateFile = join(f.area, 'candidate/request.mjs'); await put(candidateFile, corrected);
  const regressionCommand = [process.execPath, '--input-type=module', '-e', check(candidateFile)];
  execute(regressionCommand[0], regressionCommand.slice(1), f.first);
  const receipts = {};
  for (const kind of ['regression', 'compatibility']) {
    receipts[kind] = join(f.area, kind + '.json');
    await put(receipts[kind], { schemaVersion: 1, kind, candidate: candidate.id,
      payloadHash: candidate.payloadHash, exitCode: 0, command: regressionCommand,
      scope: 'One actual candidate execution checks unfulfilled notification and fulfilled outcome separately.',
      checks: ['Sent message alone stays unfinished', 'Actual fulfillment evidence completes the request'] });
  }
  await assert.rejects(f.run('review', f.first, ['--id', candidate.id, '--by', 'author', '--decision', 'approve',
    '--note', 'Self review must refuse', '--regression', receipts.regression, '--compatibility', receipts.compatibility]), /independent|different|author/i);
  await f.run('review', f.first, ['--id', candidate.id, '--by', 'independent-peer', '--decision', 'approve',
    '--note', 'Independently checked exact correction and retained project scope.',
    '--regression', receipts.regression, '--compatibility', receipts.compatibility]);
  const promotion = await f.run('promote', f.first, ['--id', candidate.id]);
  await f.run('promote', f.first, ['--id', candidate.id, '--apply', '--plan-digest', promotion.planDigest]);
  const published = JSON.parse(await readFile(join(f.distribution, 'manifest/workflow-templates.json'), 'utf8'));
  const promoted = published.templates[0].versions.find(x => x.version === '2.0.1');
  assert.equal(promoted.semanticReview.by, 'independent-peer');
  assert.equal(promoted.semanticReview.sourceEncoding, 'utf8-lf-v1');
  assert.equal(JSON.stringify(promoted).includes(JSON.stringify(f.area).slice(1, -1)), false);
  await put(join(f.first, 'config/runtime.json'), { enabled: false, qualification: 'Local unactivated configuration' });
  const beforeHold = f.git(f.second, 'status', '--porcelain');
  await f.templates(f.distribution, ['enrollment', 'hold', '--project', f.second, '--by', 'owner',
    '--reason', 'Frozen reviewed source must remain unchanged', '--next', 'Owner completes frozen qualification', '--state-home', f.home]);
  assert.equal(f.git(f.second, 'status', '--porcelain'), beforeHold);
  const sync = await f.templates(f.distribution, ['sync-enrolled', '--apply', '--state-home', f.home]);
  assert.equal(sync.enrolled, 2); assert.equal(sync.pending, 1);
  assert.equal((await f.run('status', f.first)).adoptions[0].version, '2.0.1');
  assert.equal((await f.run('status', f.second)).adoptions[0].version, '2.0.0');
  await f.templates(f.distribution, ['enrollment', 'release', '--project', f.second, '--by', 'owner',
    '--reason', 'Frozen source qualification ended', '--next', 'Apply the verified compatible release', '--state-home', f.home]);
  const finalSync = await f.templates(f.distribution, ['sync-enrolled', '--apply', '--state-home', f.home]);
  assert.equal(finalSync.pending, 0);
  for (const project of [f.first, f.second]) {
    assert.equal((await f.run('status', project)).adoptions[0].version, '2.0.1');
    assert.deepEqual(JSON.parse(await readFile(join(project, 'delivery-policy.json'), 'utf8')), f.policy(project));
    assert.deepEqual(JSON.parse(await readFile(join(project, 'config/runtime.json'), 'utf8')),
      { enabled: false, qualification: 'Local unactivated configuration' });
    execute(process.execPath, ['--input-type=module', '-e', check(join(project, 'tools/request.mjs'))], project);
  }
  await f.apply('rollback', f.second);
  assert.equal((await f.run('status', f.second)).adoptions[0].version, '2.0.0');
  assert.deepEqual(JSON.parse(await readFile(join(f.second, 'delivery-policy.json'), 'utf8')), f.policy(f.second));
  execute(process.execPath, ['--input-type=module', '-e', check(join(f.second, 'tools/request.mjs'))], f.second, 9);
});

test('automatic enrollment refuses unreviewed semantic changes and never crosses a major migration implicitly', async t => {
  const f = await distributionFixture(t);
  const changed = { ...f.entry.versions[0], version: '2.0.1', root: 'packages/2.0.1' };
  await cp(join(f.distribution, 'packages/2.0.0'), join(f.distribution, changed.root), { recursive: true });
  await put(join(f.distribution, changed.root, 'workflow.md'), '# {{projectName}}\nAn unreviewed policy rewrite.\n');
  f.entry.versions.push(changed); f.entry.latest = changed.version;
  await put(join(f.distribution, 'manifest/workflow-templates.json'), f.catalog);
  const unreviewed = await f.templates(f.distribution, ['sync-enrolled', '--apply', '--state-home', f.home]);
  assert.equal(unreviewed.pending, 2);
  assert.equal((await f.run('status', f.first)).adoptions[0].version, '2.0.0');
  const major = { ...f.entry.versions[0], version: '3.0.0', root: 'packages/3.0.0',
    semanticContract: { ...f.entry.versions[0].semanticContract, facets: ['requests', 'independent-acceptance', 'staffing'] } };
  await cp(join(f.distribution, 'packages/2.0.0'), join(f.distribution, major.root), { recursive: true });
  f.entry.versions = [f.entry.versions[0], major]; f.entry.latest = major.version;
  await put(join(f.distribution, 'manifest/workflow-templates.json'), f.catalog);
  const migration = await f.templates(f.distribution, ['sync-enrolled', '--apply', '--state-home', f.home]);
  assert.equal(migration.pending, 2);
  assert.equal((await f.run('status', f.first)).adoptions[0].version, '2.0.0');
  const preview = await f.run('update', f.first, ['--version', '3.0.0']);
  assert.equal(preview.migration.explicitReviewRequired, true);
  assert.equal((await f.run('status', f.first)).adoptions[0].version, '2.0.0');
});

test('several project contracts can inform one template facet without transferring their ownership', async t => {
  const f = await distributionFixture(t);
  for (const path of ['docs/team.md', 'docs/goals.md']) await put(join(f.first, path), '# Local authoritative contract\n');
  f.git(f.first, 'add', '.'); f.git(f.first, 'commit', '-qm', 'project workflow sources');
  for (const source of ['docs/team.md', 'docs/goals.md'])
    await f.apply('watch', f.first, ['--source', source, '--template-source', 'workflow.md']);
  const binding = JSON.parse(await readFile(join(f.first, '.agent-os/templates.json'), 'utf8'));
  const adoption = binding.adoptions['autonomous-delivery'];
  assert.deepEqual(adoption.watches.map(x => x.path).sort(), ['docs/goals.md', 'docs/team.md']);
  assert.equal(adoption.watches.every(x => x.source === 'workflow.md'), true);
  assert.equal(adoption.files['docs/team.md'], undefined); assert.equal(adoption.files['docs/goals.md'], undefined);
  await put(join(f.first, 'docs/goals.md'), '# Changed local goal continuation rule\n');
  assert.equal((await f.run('check')).changed.some(x => x.kind === 'watched' && x.target === 'docs/goals.md'), true);
});

test('the actual predecessor enrollment reader rejects schema-two holds without rewriting private or project state', async t => {
  const f = await distributionFixture(t);
  const registry = join(f.home, 'template-projects.json');
  const current = JSON.parse(await readFile(registry, 'utf8'));
  // Historical Windows registries used forward slashes; equivalent spellings retain the same targets.
  await put(registry, { version: 1, projects: current.projects.map(item => ({ ...item,
    project: item.project.replaceAll('\\', '/') })) });
  await f.templates(f.distribution, ['enrollment', 'hold', '--project', f.second, '--by', 'owner',
    '--reason', 'Preserve a deliberately frozen adopter', '--next', 'Owner reconciliation', '--state-home', f.home]);
  const before = await readFile(registry);
  assert.equal(JSON.parse(before).version, 2);
  assert.equal(JSON.parse(before).projects.length, 2);
  const legacy = join(f.area, 'immutable-predecessor'); await mkdir(legacy);
  for (const name of ['enrolled.mjs', 'lifecycle.mjs']) {
    const code = execute('git', ['show', 'a487859eb86713f261d1bd717affc266f866a829:scripts/workflow-templates/' + name], root).stdout;
    await put(join(legacy, name), code);
  }
  const old = await import(pathToFileURL(join(legacy, 'enrolled.mjs')));
  await assert.rejects(old.syncEnrolled(f.distribution, ['--apply', '--state-home', f.home]), /Invalid template enrollment registry/);
  assert.deepEqual(await readFile(registry), before);
  assert.equal(f.git(f.second, 'status', '--porcelain'), '');
  assert.equal((await f.run('status', f.second)).adoptions[0].version, '2.0.0');
});

async function operationsFixture(t, editConfig = value => value) {
  const area = await realpath(await mkdtemp(join(tmpdir(), 'complete-operating-contract-')));
  t.after(() => rm(area, { recursive: true, force: true }));
  const project = join(area, 'project'); await mkdir(project);
  const emptyConfig = join(area, 'empty.gitconfig'); await put(emptyConfig, '');
  const environment = { GIT_CONFIG_GLOBAL: emptyConfig };
  const git = (...args) => execute('git', ['-c', 'user.name=Workflow fixture',
    '-c', 'user.email=workflow@example.invalid', ...args], project, 0, environment).stdout.trim();
  git('init', '-q', '--initial-branch=main');
  await put(join(project, 'docs/product-spec.md'), '# Synthetic complete product\nMake the declared feature behave correctly.\n');
  await put(join(project, 'feature.txt'), 'initial\n');
  for (const name of ['worker.py', 'worker_slots.py', 'runtime.json'])
    await cp(join(packagePath, name), join(project, 'scripts', name), { recursive: false }).catch(async error => {
      if (error.code !== 'ENOENT') throw error;
      await mkdir(join(project, 'scripts'), { recursive: true }); await cp(join(packagePath, name), join(project, 'scripts', name));
    });
  git('add', '.'); git('commit', '-qm', 'declared project and existing ledger implementation');
  let config = JSON.parse(await readFile(join(packagePath, 'delivery.example.json'), 'utf8'));
  config.team.ceiling = 2; config.team.testingOwner = 'peer'; config.team.reviewOwner = 'peer';
  config.team.roles[0].authority.push('dispatch');
  const model = { name: 'project-selected', effort: 'high' };
  config.team.roles.push({ id: 'maker', kind: 'domain', domains: ['product'], continuing: true,
    nativeGoalRequired: true, model, authority: [] },
  { id: 'peer', kind: 'reviewer', domains: [], continuing: false, nativeGoalRequired: false, model, authority: [] });
  config.domains[0].owner = 'maker'; config.team.roles[0].domains = [];
  config.verification[0].argv = [process.execPath, '-e',
    "if(!require('node:fs').existsSync('feature.txt'))process.exit(4);"];
  config.verification[0].environment = [];
  config = editConfig(config, area);
  const input = join(area, 'delivery-input.json'); await put(input, config);
  const cli = (verb, extra = [], expected = 0) => {
    const result = execute(process.execPath, [join(root, 'bootstrap/cli.mjs'), 'templates', 'operations',
      verb, '--project', project, ...extra], root, expected, environment);
    try { return JSON.parse(result.stdout); } catch { return result.stderr + result.stdout; }
  };
  const preview = cli('setup', ['--input', input]);
  assert.equal(preview.automaticDispatch, false);
  await assert.rejects(readFile(join(project, '.agent-os/delivery.json')), /ENOENT/);
  const setup = cli('setup', ['--input', input, '--apply', '--plan-digest', preview.planDigest]);
  assert.equal(setup.applied, true); assert.equal(setup.automaticDispatch, false);
  git('add', '.'); git('commit', '-qm', 'reviewed operating configuration');
  let sequence = 0;
  const evidence = async (kind = 'behavior', contents = 'Synthetic independently observable outcome\n') => {
    const file = join(area, 'evidence-' + (++sequence) + '.txt'); await put(file, contents);
    return { file, sha256: hash(await readFile(file)), kind };
  };
  const mutate = async (verb, type, data, by, expected = 0) => {
    const file = join(area, 'input-' + (++sequence) + '.json'); await put(file, data);
    return cli(verb, ['--type', type, ...(verb === 'transition' ? ['--id', data.id] : []),
      '--by', by ?? data.owner, '--input', file, '--apply'], expected);
  };
  const record = (type, data, by, expected) => mutate('record', type,
    { note: 'Independent complete operating outcome', evidence: [], ...data }, by, expected);
  const transition = (type, id, owner, data, by = owner, expected) => mutate('transition', type,
    { id, owner, note: 'Independent observed transition', ...data }, by, expected);
  const show = (type, id) => cli('show', ['--type', type, '--id', id]);
  const observation = { observedAt: new Date().toISOString(), validForSeconds: 3600,
    provenance: 'worker-report', tool: 'synthetic-supported-tool', toolRevision: 'fixture-one' };
  const capability = async () => record('capability', { id: 'host', owner: 'lead', host: 'fixture-host',
    operations: { 'thread.create': 'supported', 'thread.read': 'supported', 'goal.read': 'supported',
      'goal.create': 'supported', 'goal.resume': 'unsupported', 'message.send': 'supported' },
    ...observation, evidence: [await evidence('host-readback', 'Synthetic capability evidence, not live host telemetry.\n')] });
  return { area, project, config, git, cli, record, transition, show, evidence, observation, capability };
}

test('bootstrap is advisory and deferred requests require actual handling without routine lead notifications', async t => {
  const f = await operationsFixture(t);
  const bootstrap = f.cli('bootstrap');
  assert.equal(bootstrap.automaticDispatch, false);
  assert.equal(bootstrap.counts.allocatedDelegatedRoles, 0);
  assert.equal(bootstrap.counts.observedActiveNativeGoals, 0);
  await f.record('dependency', { id: 'peer-input', owner: 'maker', objective: 'domain-product',
    description: 'Peer supplies the needed finite input', producer: 'peer', consumer: 'maker', status: 'open', next: 'peer' });
  await f.record('request', { id: 'make-feature-ready', owner: 'maker', objective: 'domain-product', from: 'peer',
    description: 'Make feature.txt ready and verify its actual contents', status: 'deferred', dependencies: ['peer-input'], next: 'peer' });
  const health = f.cli('health'); const request = health.requests.find(x => x.id === 'make-feature-ready');
  assert.equal(request.route, 'owner-or-direct-peer'); assert.equal(request.sendsNotification, false);
  await f.transition('request', 'make-feature-ready', 'maker', { status: 'fulfilled', objective: 'project',
    from: 'lead', description: 'A different easier request', dependencies: [], outcome: 'Changed the original ask',
    evidence: [await f.evidence('behavior', 'Unrelated outcome must not fulfill a retargeted request.\n')] }, 'maker', 1);
  assert.equal(f.show('request', 'make-feature-ready').description, 'Make feature.txt ready and verify its actual contents');
  const communication = await f.evidence('communication', 'Another message was sent to this chat.\n');
  await f.transition('request', 'make-feature-ready', 'maker', { status: 'fulfilled',
    outcome: 'Sent another message', evidence: [communication] }, 'maker', 1);
  assert.equal(f.show('request', 'make-feature-ready').status, 'deferred');
  await f.transition('dependency', 'peer-input', 'maker', { status: 'resolved',
    outcome: 'Actual prerequisite input supplied', evidence: [await f.evidence()] });
  await put(join(f.project, 'feature.txt'), 'ready\n');
  assert.equal(await readFile(join(f.project, 'feature.txt'), 'utf8'), 'ready\n');
  f.git('add', '.'); f.git('commit', '-qm', 'actual requested outcome');
  await f.transition('request', 'make-feature-ready', 'maker', { status: 'fulfilled',
    outcome: 'Read feature.txt and verified ready', evidence: [await f.evidence('behavior', 'Observed feature.txt equals ready.\n')] });
  assert.equal(f.show('request', 'make-feature-ready').status, 'fulfilled');
  assert.equal(f.show('objective', 'domain-product').status, 'active');
});

test('human project stop protects child dispatch and inherited stop evidence cannot resume work', async t => {
  const f = await operationsFixture(t); await f.capability();
  const stop = await f.evidence('scope', 'Synthetic human instruction: stop the whole project.\n');
  await f.transition('objective', 'project', 'lead', { status: 'stopped', cause: 'human',
    authorityReference: 'human-stop-one', evidence: [stop] });
  const domainStop = await f.evidence('scope', 'Synthetic human instruction: pause this owned domain.\n');
  await f.transition('objective', 'domain-product', 'maker', { status: 'paused', cause: 'human',
    authorityReference: 'owned-domain-stop', evidence: [domainStop] });
  const domainResume = await f.evidence('scope', 'Synthetic later human instruction: resume the same owned domain.\n');
  await f.transition('objective', 'domain-product', 'maker', { status: 'active', cause: 'human',
    authorityReference: 'owned-domain-resume', evidence: [domainResume] });
  assert.equal(f.show('objective', 'domain-product').status, 'active');
  assert.equal(f.show('objective', 'project').status, 'stopped');
  await f.transition('objective', 'project', 'lead', { status: 'active', cause: 'human',
    authorityReference: 'owner-cannot-resume-project', evidence: [domainResume] }, 'maker', 1);
  await f.record('dispatch', { id: 'after-stop', owner: 'maker', role: 'maker', objective: 'domain-product',
    operation: 'thread.create', capability: 'host', status: 'intent' }, 'lead', 1);
  await f.transition('objective', 'project', 'lead', { status: 'active' }, 'lead', 1);
  await f.transition('objective', 'project', 'lead', { status: 'active', cause: 'human',
    authorityReference: 'human-stop-one', evidence: [stop] }, 'lead', 1);
  assert.equal(f.show('objective', 'project').status, 'stopped');
  const resume = await f.evidence('scope', 'Synthetic later human instruction: resume the same project.\n');
  await f.transition('objective', 'project', 'lead', { status: 'active', cause: 'human',
    authorityReference: 'human-resume-two', evidence: [resume] });
  await f.record('dispatch', { id: 'authorized-after-resume', owner: 'maker', role: 'maker', objective: 'domain-product',
    operation: 'thread.create', capability: 'host', status: 'intent' }, 'lead');
  assert.equal(f.show('objective', 'project').status, 'active');
});

test('scope amendment and exact rollback preserve an existing human pause without dispatching', async t => {
  const f = await operationsFixture(t);
  await f.transition('objective', 'domain-product', 'maker', { status: 'paused', cause: 'human',
    authorityReference: 'explicit-domain-pause', evidence: [await f.evidence('scope')] }, 'lead');
  const amended = structuredClone(f.config); amended.team.ceiling = 3;
  amended.charter.objective = 'Complete the explicitly amended authorized outcome';
  amended.team.roles.push({ id: 'new-specialist', kind: 'specialist', domains: [], continuing: false,
    nativeGoalRequired: false, model: { name: 'project-selected', effort: 'high' }, authority: [] });
  const config = join(f.area, 'amended.json'); await put(config, amended);
  const authority = await f.evidence('scope', 'Synthetic explicit human authorization for this amendment.\n');
  const args = ['--input', config, '--authority', authority.file, '--by', 'lead'];
  const preview = f.cli('amend-config', args);
  assert.equal(preview.automaticDispatch, false);
  assert.equal(f.cli('health').counts.configuredRoles, 3);
  const applied = f.cli('amend-config', [...args, '--apply', '--plan-digest', preview.planDigest]);
  assert.equal(applied.applied, true);
  assert.equal(f.show('objective', 'domain-product').status, 'paused');
  assert.equal(f.cli('health').counts.configuredRoles, 4);
  assert.deepEqual(f.cli('health').unresolvedDispatches, []);
  const rollbackArgs = ['--id', applied.id, '--authority', authority.file, '--by', 'lead'];
  const rollback = f.cli('rollback-config', rollbackArgs);
  f.cli('rollback-config', [...rollbackArgs, '--apply', '--plan-digest', rollback.planDigest]);
  assert.equal(f.cli('health').counts.configuredRoles, 3);
  assert.equal(f.show('objective', 'domain-product').status, 'paused');
  assert.equal(f.show('objective', 'project').text, f.config.charter.objective);
});

test('a single owner can maintain routine work but cannot fabricate independent final acceptance', async t => {
  const f = await operationsFixture(t, config => {
    config.team.ceiling = 0; config.team.testingOwner = 'lead'; config.team.reviewOwner = 'lead';
    config.team.roles = [config.team.roles[0]]; config.team.roles[0].domains = ['product'];
    config.domains[0].owner = 'lead'; return config;
  });
  assert.equal(f.cli('bootstrap').plannedRoles.length, 1);
  await f.record('request', { id: 'ordinary-owned-work', owner: 'lead', objective: 'domain-product', from: 'lead',
    description: 'Verify the declared fixture file exists', status: 'accepted', dependencies: [] });
  execute(f.config.verification[0].argv[0], f.config.verification[0].argv.slice(1), f.project);
  await f.transition('request', 'ordinary-owned-work', 'lead', { status: 'fulfilled',
    outcome: 'Executed the declared file-presence check', evidence: [await f.evidence('test')] });
  await f.record('acceptance', { id: 'self-final-audit', owner: 'lead', objective: 'domain-product',
    criterion: 'final-audit', command: 'project-check', status: 'passed', skips: [], exit: 0,
    runtime: process.version, outcome: 'Self review is not independent', evidence: [await f.evidence('review')] }, 'lead', 1);
  assert.equal(f.show('objective', 'domain-product').status, 'active');
});

test('lost dispatch response blocks duplicate creation and unsupported native resume stays unavailable', async t => {
  const f = await operationsFixture(t); await f.capability();
  const intent = { owner: 'maker', role: 'maker', objective: 'domain-product',
    operation: 'thread.create', capability: 'host', status: 'intent' };
  await f.record('dispatch', { id: 'first-launch', ...intent }, 'lead');
  await f.transition('dispatch', 'first-launch', 'maker', { status: 'unknown', result: 'Tool result was lost' });
  await f.record('dispatch', { id: 'duplicate-launch', ...intent }, 'lead', 1);
  await f.record('objective', { id: 'another-pass', owner: 'maker', parent: 'domain-product',
    text: 'A different milestone still reuses its persistent owner', acceptance: ['focused'], scope: 'milestone', status: 'active' });
  await f.record('dispatch', { id: 'cross-milestone-duplicate', ...intent, objective: 'another-pass' }, 'lead', 1);
  await f.record('dispatch', { id: 'goal-during-unknown-thread', ...intent, operation: 'goal.create',
    context: 'fixture-owner-thread' }, 'lead', 1);
  await f.transition('dispatch', 'first-launch', 'maker', { status: 'not-created',
    reconciliation: 'Merely assumed absent', evidence: [await f.evidence('host-readback')] }, 'maker', 1);
  await f.transition('dispatch', 'first-launch', 'maker', { status: 'not-created',
    reconciliation: 'Independent fixture inventory established no launch', evidence: [await f.evidence('host-readback')] }, 'lead');
  await f.record('dispatch', { id: 'fresh-launch', ...intent }, 'lead');
  await f.record('dispatch', { id: 'invented-resume', ...intent, operation: 'goal.resume' }, 'lead', 1);
  await f.transition('dispatch', 'fresh-launch', 'maker', { status: 'succeeded', identity: 'fixture-owner-thread',
    evidence: [await f.evidence('host-readback', 'Synthetic successful thread result in the same fixture host.\n')] });
  await f.record('dispatch', { id: 'wrong-goal-context', ...intent, operation: 'goal.create',
    context: 'different-thread' }, 'lead', 1);
  await f.record('capability', { id: 'other-host', owner: 'lead', host: 'different-fixture-host',
    operations: { 'goal.create': 'supported' }, ...f.observation,
    evidence: [await f.evidence('host-readback', 'Synthetic goal capability on another host.\n')] });
  await f.record('dispatch', { id: 'wrong-goal-host', ...intent, operation: 'goal.create', capability: 'other-host',
    context: 'fixture-owner-thread' }, 'lead', 1);
  await f.record('dispatch', { id: 'initial-native-goal', ...intent, operation: 'goal.create',
    context: 'fixture-owner-thread' }, 'lead');
  await f.transition('dispatch', 'initial-native-goal', 'maker', { status: 'succeeded', identity: 'fixture-native-goal',
    evidence: [await f.evidence('host-readback', 'Synthetic initial native goal result in the verified thread context.\n')] });
  await f.record('dispatch', { id: 'repeated-native-goal', ...intent, objective: 'another-pass', operation: 'goal.create',
    context: 'fixture-owner-thread' }, 'lead', 1);
  await f.record('dispatch', { id: 'replacement-thread-after-goal', ...intent }, 'lead', 1);
  assert.equal(f.cli('health').observations.capabilities[0].reported, true);
});

test('a known paused native goal cannot be bypassed by creating a replacement chat', async t => {
  const f = await operationsFixture(t); await f.capability();
  await f.record('native-goal', { id: 'paused-native-objective', owner: 'maker', objective: 'domain-product',
    host: 'fixture-host', identity: 'native-fixture', status: 'paused', capability: 'host', ...f.observation,
    evidence: [await f.evidence('host-readback', 'Synthetic native readback shows a deliberate paused goal.\n')] });
  assert.equal(f.show('objective', 'domain-product').status, 'active');
  await f.record('dispatch', { id: 'replacement-during-pause', owner: 'maker', role: 'maker', objective: 'domain-product',
    operation: 'thread.create', capability: 'host', status: 'intent' }, 'lead', 1);
  assert.equal(f.show('native-goal', 'paused-native-objective').status, 'paused');
  const resumption = { status: 'active', observedAt: new Date().toISOString(),
    resumeAuthorityReference: 'explicit-owned-native-resumption',
    evidence: [await f.evidence('scope', 'Synthetic fresh human authority resumes the owned native objective.\n'),
      await f.evidence('host-readback', 'Synthetic fresh supported readback establishes the same native identity active.\n')] };
  await f.transition('native-goal', 'paused-native-objective', 'maker', resumption, 'peer', 1);
  await f.transition('native-goal', 'paused-native-objective', 'maker', resumption, 'maker');
  assert.equal(f.show('native-goal', 'paused-native-objective').status, 'active');
  assert.notEqual(f.show('native-goal', 'paused-native-objective').pauseHold, true);
});

async function acceptRealBatch(f) {
  const python = pythonExecutable();
  const worker = (action, actor, extra = []) => {
    const result = execute(python, ['-B', join(f.project, 'scripts/worker.py'), action, 'batch-one',
      '--by', actor, '--note', 'Actual disposable batch lifecycle', ...extra], f.project);
    return JSON.parse(result.stdout);
  };
  worker('open', 'maker', ['--kind', 'code', '--paths', 'feature.txt']);
  await put(join(f.project, 'feature.txt'), 'ready\n'); f.git('add', '.'); f.git('commit', '-qm', 'verified synthetic feature');
  worker('freeze', 'maker');
  for (const gate of ['focused', 'consumer'])
    worker('record', 'maker', ['--gate', gate, '--file', (await f.evidence('test')).file, '--exit', '0']);
  worker('request', 'maker', ['--peer', 'peer']);
  const review = await f.evidence('review');
  execute(python, ['-B', join(f.project, 'scripts/worker.py'), 'review', 'batch-one', 'pass',
    '--by', 'peer', '--file', review.file, '--note', 'Independent fixture source review'], f.project);
  worker('submit', 'maker'); const revision = f.git('rev-parse', 'HEAD');
  worker('integrate', 'lead', ['--commit', revision]);
  assert.equal(worker('accept', 'lead', ['--file', review.file]).status, 'accepted');
  return { revision, review };
}

test('accepted batch and receiving evidence do not complete the continuing domain or project', async t => {
  const f = await operationsFixture(t); const batch = await acceptRealBatch(f);
  await f.record('handoff', { id: 'actual-batch-handoff', owner: 'maker', objective: 'domain-product',
    batch: 'batch-one', revision: batch.revision, receiver: 'lead', status: 'accepted', landed: batch.revision,
    consumers: ['declared synthetic feature'], outcome: 'Actual batch accepted through existing ledger',
    evidence: [batch.review, await f.evidence('integration')] }, 'lead');
  assert.equal(f.show('objective', 'domain-product').status, 'active');
  f.cli('complete', ['--id', 'project', '--by', 'lead', '--apply'], 1);
  f.cli('complete', ['--id', 'domain-product', '--by', 'maker', '--apply'], 1);
  await f.record('objective', { id: 'next-useful-outcome', owner: 'maker', parent: 'domain-product',
    text: 'Implement the next authorized domain outcome', acceptance: ['focused'], scope: 'milestone', status: 'active' });
  assert.equal(f.show('objective', 'next-useful-outcome').status, 'active');
  await f.record('handoff', { id: 'invented-batch', owner: 'maker', objective: 'domain-product',
    batch: 'not-in-the-worker-ledger', revision: batch.revision, receiver: 'lead', status: 'accepted', landed: batch.revision,
    consumers: [], outcome: 'This nonexistent batch must not acquire acceptance',
    evidence: [batch.review, await f.evidence('integration')] }, 'lead', 1);
  const qualify = async (objective, owner, criteria) => {
    assert.equal(await readFile(join(f.project, 'feature.txt'), 'utf8'), 'ready\n');
    execute(f.config.verification[0].argv[0], f.config.verification[0].argv.slice(1), f.project);
    for (const criterion of criteria) {
      const independent = criterion === 'final-audit', actor = independent ? 'peer' : owner;
      await f.record('acceptance', { id: objective + '-' + criterion, owner: actor, objective,
        criterion, command: 'project-check', status: 'passed', skips: [], exit: 0, runtime: process.version,
        outcome: 'Current synthetic whole-outcome criteria exercised',
        evidence: [await f.evidence(independent ? 'review' : 'test')] }, actor);
    }
  };
  await qualify('next-useful-outcome', 'maker', ['focused']);
  f.cli('complete', ['--id', 'next-useful-outcome', '--by', 'maker', '--apply']);
  await qualify('domain-product', 'maker', ['focused', 'combined', 'final-audit']);
  f.cli('complete', ['--id', 'domain-product', '--by', 'maker', '--apply']);
  assert.equal(f.show('objective', 'domain-product').status, 'complete');
  await qualify('project', 'lead', ['focused', 'combined', 'final-audit']);
  assert.equal(f.cli('complete', ['--id', 'project', '--by', 'lead']).record.status, 'complete');
  f.cli('complete', ['--id', 'project', '--by', 'maker', '--apply'], 1);
  assert.equal(f.show('objective', 'project').status, 'active');
});

test('current acceptance requires clean coherent source and stale material evidence cannot complete an objective', async t => {
  const f = await operationsFixture(t);
  await f.record('objective', { id: 'bounded-result', owner: 'maker', parent: 'domain-product',
    text: 'Verify the bounded current-source result', acceptance: ['focused'], scope: 'milestone', status: 'active' });
  const check = "if(require('node:fs').readFileSync('feature.txt','utf8')!=='initial\\n')process.exit(7);";
  execute(process.execPath, ['-e', check], f.project);
  execute(f.config.verification[0].argv[0], f.config.verification[0].argv.slice(1), f.project);
  const result = await f.evidence('test', 'Actual fixture command read feature.txt as initial and exited zero.\n');
  const acceptance = { id: 'bounded-acceptance', owner: 'maker', objective: 'bounded-result', criterion: 'focused',
    command: 'project-check', status: 'passed', skips: [], exit: 0, runtime: process.version + ' ' + process.execPath,
    outcome: 'Actual bounded check passed', evidence: [result] };
  await f.record('acceptance', acceptance);
  const untracked = join(f.project, 'uncommitted-feature.mjs'); await put(untracked, 'export const unqualified = true;\n');
  f.cli('complete', ['--id', 'bounded-result', '--by', 'lead', '--apply'], 1);
  await f.record('acceptance', { ...acceptance, id: 'dirty-source-acceptance' }, 'maker', 1);
  await rm(untracked);
  await put(join(f.project, 'docs/product-spec.md'), '# Amended required product behavior\n');
  f.git('add', '.'); f.git('commit', '-qm', 'changed material acceptance assumptions');
  f.cli('complete', ['--id', 'bounded-result', '--by', 'lead', '--apply'], 1);
  assert.equal(f.show('objective', 'bounded-result').status, 'active');
});

test('later actual failure supersedes old green for linked requests and completed child acceptance', async t => {
  const f = await operationsFixture(t, (config, area) => {
    config.verification[0].argv = [process.execPath, '-e',
      "process.exit(Number(require('node:fs').readFileSync(process.argv[1],'utf8')));", join(area, 'external-check-state')];
    return config;
  });
  const external = join(f.area, 'external-check-state'); await put(external, '0');
  for (const [id, parent] of [['gate-parent', 'domain-product'], ['gate-child', 'gate-parent']])
    await f.record('objective', { id, owner: 'maker', parent, text: 'Actual unchanged-cut gate lifecycle',
      acceptance: ['focused'], scope: 'milestone', status: 'active' });
  const command = f.config.verification[0].argv;
  const passed = execute(command[0], command.slice(1), f.project);
  const proof = await f.evidence('test', JSON.stringify({ actualExit: passed.status, runtime: process.version }));
  for (const objective of ['gate-parent', 'gate-child'])
    await f.record('acceptance', { id: objective + '-green', owner: 'maker', objective,
      criterion: 'focused', command: 'project-check', status: 'passed', skips: [], exit: passed.status,
      runtime: process.version, outcome: 'Actual declared checker passed', evidence: [proof] });
  f.cli('complete', ['--id', 'gate-child', '--by', 'lead', '--apply']);
  assert.equal(f.show('objective', 'gate-child').status, 'complete');
  // A runtime/service failure can follow a pass without any source or declared-material change.
  await put(external, '5');
  const failed = execute(command[0], command.slice(1), f.project, 5);
  await f.record('acceptance', { id: 'child-later-failure', owner: 'maker', objective: 'gate-child',
    criterion: 'focused', command: 'project-check', status: 'failed', skips: [], exit: failed.status,
    runtime: process.version, outcome: 'Actual same-cut checker subsequently failed',
    evidence: [await f.evidence('test', JSON.stringify({ actualExit: failed.status, runtime: process.version }))] });
  await f.transition('acceptance', 'child-later-failure', 'maker', { objective: 'gate-parent' }, 'maker', 1);
  assert.equal(f.show('acceptance', 'child-later-failure').objective, 'gate-child');
  f.cli('complete', ['--id', 'gate-child', '--by', 'lead', '--apply'], 1);
  f.cli('complete', ['--id', 'gate-parent', '--by', 'lead', '--apply'], 1);
  await f.record('request', { id: 'stale-green-request', owner: 'maker', objective: 'gate-child', from: 'peer',
    description: 'Establish the currently passing result', status: 'accepted', dependencies: [] });
  await f.transition('request', 'stale-green-request', 'maker', { status: 'fulfilled',
    acceptance: 'gate-child-green', outcome: 'Old green must not override the later failure', evidence: [proof] }, 'maker', 1);
  assert.equal(f.show('request', 'stale-green-request').status, 'accepted');
});

test('ten observed contexts and nine allocations are distinct from native goal state and do not authorize an extra dispatch', async t => {
  const f = await operationsFixture(t, config => {
    config.team.ceiling = 9;
    for (let i = 0; i < 8; i++) config.team.roles.push({ id: 'support-' + i, kind: 'specialist', domains: [],
      continuing: false, nativeGoalRequired: false, model: { name: 'project-selected', effort: 'high' }, authority: [] });
    return config;
  });
  await f.capability();
  const delegates = f.config.team.roles.filter(x => x.kind !== 'integrator');
  assert.equal(delegates.length, 10);
  for (let i = 0; i < delegates.length; i++) {
    const role = delegates[i], assignment = 'assignment-' + i;
    await f.record('assignment', { id: assignment, owner: role.id, role: role.id,
      objective: role.id === 'maker' ? 'domain-product' : 'project', domains: role.domains,
      status: i === 9 ? 'released' : 'allocated', host: 'fixture-host', identity: 'context-' + i }, 'lead');
    await f.record('turn', { id: 'turn-' + i, owner: role.id, assignment, status: 'running',
      host: 'fixture-host', identity: 'context-' + i, ...f.observation,
      evidence: [await f.evidence('host-readback', 'Synthetic chat metadata; native goal state is unknown.\n')] });
  }
  const before = f.cli('health');
  assert.equal(before.counts.allocatedDelegatedRoles, 9);
  assert.equal(before.counts.observedDelegatedContexts, 10);
  assert.equal(before.counts.observedActiveNativeGoals, 0);
  assert.ok(before.issues.some(x => x.kind === 'observed-context-capacity'));
  assert.equal(before.observations.turns.every(x => x.reported === true), true);
  await f.record('dispatch', { id: 'over-ceiling', owner: delegates[9].id, role: delegates[9].id,
    objective: 'project', operation: 'thread.create', capability: 'host', status: 'intent' }, 'lead', 1);
  assert.equal(f.cli('health').counts.observedDelegatedContexts, 10);
});
