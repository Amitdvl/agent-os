import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, readdir } from 'node:fs/promises';
import { tmpdir, hostname } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { lifecycle, readAdoption, projectState, semanticContractHash, semanticTextHash } from '../scripts/workflow-templates/lifecycle.mjs';

async function fixture(t, git = false) {
  const directory = await mkdtemp(join(tmpdir(), 'agentos-template-lifecycle-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const root = join(directory, 'catalog'), project = join(directory, 'project');
  await mkdir(join(root, 'manifest'), { recursive: true }); await mkdir(project);
  if (git) execFileSync('git', ['init', '-q', project]);
  const version = (number, contents = 'guide {{projectName}}\n') => ({ version: number, root: `packages/${number}`, defaults: { projectName: 'Demo' },
    parameters: { projectName: { type: 'string' } }, components: ['core'], node: '>=20', platforms: ['win32', 'darwin', 'linux'],
    files: [{ source: 'guide.md', target: 'docs/workflow.md', component: 'core' }, { source: 'settings.json', target: '.agents/workflow/settings.json', component: 'core' }], contents });
  const versions = [];
  async function publish(number, contents) {
    const v = version(number, contents);
    await mkdir(join(root, v.root), { recursive: true });
    await writeFile(join(root, v.root, 'guide.md'), v.contents); await writeFile(join(root, v.root, 'settings.json'), '{"limit":1}\n');
    delete v.contents; versions.push(v);
    await writeFile(join(root, 'manifest/workflow-templates.json'), JSON.stringify({ version: 1, templates: [{ id: 'example', name: 'Example', description: 'test', latest: number, versions }] }));
  }
  await publish('1.0.0');
  const run = (command, ...args) => lifecycle(root, [command, '--project', project, '--template', 'example', ...args]);
  const apply = async (command, ...args) => { const plan = await run(command, ...args); return run(command, ...args, '--apply', '--plan-digest', plan.planDigest); };
  return { root, project, directory, publish, run, apply, versions };
}

test('preview, adoption, enrollment, scoped updates and rollback retain local settings', async t => {
  const f = await fixture(t, true);
  assert.equal((await f.run('adopt')).operations.length, 3);
  await assert.rejects(readFile(join(f.project, 'docs/workflow.md')), /ENOENT/);
  const adopted = await f.apply('adopt', '--channel', 'compatible'); assert.equal(adopted.applied, true);
  const record = await readAdoption(f.root, f.project, 'example');
  assert.equal(record.record.templateVersion, '1.0.0'); assert.equal(record.baselines['docs/workflow.md'], 'guide Demo\n');
  await writeFile(join(f.project, '.agents/workflow/settings.json'), '{"limit":3}\n');
  await f.publish('1.0.1', 'new guide {{projectName}}\n');
  const result = await f.run('sync', '--apply'); assert.equal(result.applied, true);
  assert.equal(await readFile(join(f.project, 'docs/workflow.md'), 'utf8'), 'new guide Demo\n');
  assert.equal(await readFile(join(f.project, '.agents/workflow/settings.json'), 'utf8'), '{"limit":3}\n');
  await f.apply('rollback');
  assert.equal(await readFile(join(f.project, 'docs/workflow.md'), 'utf8'), 'guide Demo\n');
  assert.equal((await readAdoption(f.root, f.project, 'example')).templateVersion, '1.0.0');
  assert.equal((await f.run('status')).adoptions[0].state, 'customized');
});

test('new major needs explicit update while pinned projects never auto sync', async t => {
  const f = await fixture(t); await f.apply('adopt'); await f.publish('2.0.0', 'major\n');
  assert.equal((await f.run('sync', '--apply')).held, 'not-enrolled');
  await f.apply('update', '--version', '1.0.0', '--channel', 'compatible');
  assert.equal((await f.run('sync', '--apply')).templateVersion, '1.0.0');
  await f.apply('update'); assert.equal((await readAdoption(f.root, f.project, 'example')).templateVersion, '2.0.0');
});

test('available major does not prevent an approved update within the enrolled major', async t => {
  const f=await fixture(t); await f.apply('adopt','--channel','compatible');
  await f.publish('1.1.0','Compatible correction\n'); await f.publish('2.0.0','Explicit major\n');
  const result=await f.run('sync','--apply');
  assert.equal(result.applied,true); assert.equal(result.templateVersion,'1.1.0'); assert.equal(result.availableMajor,'2.0.0');
  assert.equal((await readAdoption(f.root,f.project,'example')).templateVersion,'1.1.0');
  assert.equal((await f.run('sync','--apply')).held,'major-migration-required');
});

test('source, configuration and target drift invalidate preview digest', async t => {
  const f = await fixture(t); const plan = await f.run('adopt');
  await writeFile(join(f.root, 'packages/1.0.0/guide.md'), 'changed');
  await assert.rejects(f.run('adopt', '--apply', '--plan-digest', plan.planDigest), /digest changed/);
  const fresh = await f.run('adopt'); await mkdir(join(f.project, 'docs')); await writeFile(join(f.project, 'docs/workflow.md'), 'user');
  await assert.rejects(f.run('adopt', '--apply', '--plan-digest', fresh.planDigest), /digest changed/);
  assert.equal((await f.run('adopt')).conflicts.length, 1);
  const config = join(f.directory, 'values.json'); await writeFile(config, '{"unknown":true}');
  await assert.rejects(f.run('adopt', '--config', config), /Invalid configuration/);
  await writeFile(config, '{"projectName":"unsafe\\\"value"}');
  await assert.rejects(f.run('adopt', '--config', config), /Unsafe substitution/);
});

test('upstream and local edits conflict; remove protects edited targets', async t => {
  const f = await fixture(t); await f.apply('adopt');
  await writeFile(join(f.project, 'docs/workflow.md'), 'local customization');
  await f.publish('1.0.1', 'upstream customization');
  const blocked = await f.apply('update'); assert.equal(blocked.applied, false); assert.match(blocked.conflicts[0], /Local and template/);
  assert.equal(await readFile(join(f.project, 'docs/workflow.md'), 'utf8'), 'local customization');
  assert.equal((await f.apply('remove')).applied, false);
  await writeFile(join(f.project, 'docs/workflow.md'), 'guide Demo\n');
  assert.equal((await f.apply('remove')).applied, true);
  await assert.rejects(readFile(join(f.project, 'docs/workflow.md')), /ENOENT/);
});

test('metadata rollback refuses changes after acceptance', async t => {
  const f = await fixture(t); await f.apply('adopt');
  await writeFile(join(f.project, 'docs/workflow.md'), 'user changes');
  assert.equal((await f.apply('rollback')).applied, false);
});

test('unowned paths, symlinks, traversal and duplicate components are protected', async t => {
  const f = await fixture(t); const outside = join(f.directory, 'outside'); await mkdir(outside);
  await symlink(outside, join(f.project, 'docs'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(f.run('adopt'), /Redirected/);
  await rm(join(f.project, 'docs'));
  const manifest = join(f.root, 'manifest/workflow-templates.json');
  for (const bad of ['../escape', '.git/config', 'C:/escape', 'folder\\escape', '/absolute']) {
    const content = JSON.parse(await readFile(manifest, 'utf8')); content.templates[0].versions[0].files[0].target = bad;
    await writeFile(manifest, JSON.stringify(content)); await assert.rejects(f.run('adopt'), /Unsafe/);
    content.templates[0].versions[0].files[0].target = 'docs/workflow.md'; await writeFile(manifest, JSON.stringify(content));
  }
  assert.deepEqual(await readdir(outside), []);
});

test('receipt rollback restores an interrupted partial write and private baseline', async t => {
  const f = await fixture(t); const result = await f.apply('adopt');
  const receipt = JSON.parse(await readFile(result.receipt, 'utf8'));
  receipt.status = 'started';
  // A crash before the settings file mutation leaves a known pre-transaction value.
  await rm(join(f.project, '.agents/workflow/settings.json'));
  await writeFile(result.receipt, JSON.stringify(receipt));
  await assert.rejects(f.apply('update'), /Interrupted/);
  assert.equal((await f.apply('rollback')).applied, true);
  await assert.rejects(readFile(join(f.project, 'docs/workflow.md')), /ENOENT/);
});

test('composition checks all enrolled target owners', async t => {
  const f = await fixture(t); await f.apply('adopt');
  const path = join(f.root, 'manifest/workflow-templates.json'), catalog = JSON.parse(await readFile(path, 'utf8'));
  catalog.templates.push({ ...catalog.templates[0], id: 'another' }); await writeFile(path, JSON.stringify(catalog));
  const plan = await lifecycle(f.root, ['adopt', '--template', 'another', '--project', f.project]);
  assert.equal(plan.conflicts.length, 2); assert.ok(plan.conflicts.every(x => x.includes('another template')));
});

test('deprecation is visible and unchanged removal remains reversible', async t => {
  const f = await fixture(t); await f.apply('adopt');
  const manifest = join(f.root, 'manifest/workflow-templates.json');
  const catalog = JSON.parse(await readFile(manifest, 'utf8'));
  catalog.templates[0].versions[0].deprecated = true; catalog.templates[0].replacement = 'replacement';
  await writeFile(manifest, JSON.stringify(catalog));
  const status = (await f.run('status')).adoptions[0]; assert.equal(status.deprecated, true); assert.equal(status.replacement, 'replacement');
  assert.equal((await f.run('inspect')).versions[0].deprecated, true);
  await f.apply('remove'); assert.equal((await f.run('status')).adoptions.length, 0);
  await f.apply('rollback'); assert.equal((await f.run('status')).adoptions.length, 1);
  assert.equal(await readFile(join(f.project, 'docs/workflow.md'), 'utf8'), 'guide Demo\n');
});

test('an interrupted lock is recovered only after its known owner exited', async t => {
  const f = await fixture(t); await f.apply('adopt');
  const state = await projectState(f.project), lock = join(state, 'lifecycle.lock');
  await mkdir(lock);
  await writeFile(join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, host: hostname() }));
  await assert.rejects(f.apply('rollback'), /still running/);
  const deadPid = Number(execFileSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8' }).trim());
  await writeFile(join(lock, 'owner.json'), JSON.stringify({ pid: deadPid, host: hostname() }));
  assert.equal((await f.apply('rollback')).applied, true);
  await assert.rejects(readFile(join(lock, 'owner.json')), /ENOENT/);
});

test('malformed or ambiguous template outputs never mutate a project', async t => {
  const f = await fixture(t), manifest = join(f.root, 'manifest/workflow-templates.json');
  for (const target of ['.AGENT-OS/templates.json', '.agent-os', '.agent-os/templates-state/private', 'CON.txt', 'docs/workflow.md/child']) {
    const catalog = JSON.parse(await readFile(manifest, 'utf8'));
    const files = catalog.templates[0].versions[0].files;
    const saved = files[1].target; files[1].target = target;
    await writeFile(manifest, JSON.stringify(catalog));
    await assert.rejects(f.run('adopt'), /state|Unsafe|overlapping/);
    files[1].target = saved; await writeFile(manifest, JSON.stringify(catalog));
  }
  assert.deepEqual(await readdir(f.project), []);
});

test('automatic updates hold expanded authority and new target scope', async t => {
  const f = await fixture(t); await f.apply('adopt', '--channel', 'compatible');
  await f.publish('1.0.1', 'new guide\n');
  const manifest = join(f.root, 'manifest/workflow-templates.json');
  const catalog = JSON.parse(await readFile(manifest, 'utf8'));
  const latest = catalog.templates[0].versions[1];
  latest.authority = ['new-capability']; latest.files.push({ source: 'guide.md', target: 'new-file.md', component: 'core' });
  await writeFile(manifest, JSON.stringify(catalog));
  const automatic = await f.run('sync', '--apply');
  assert.equal(automatic.applied, false); assert.match(automatic.conflicts[0], /expands enrolled scope/);
  assert.equal((await readAdoption(f.root, f.project, 'example')).templateVersion, '1.0.0');
  assert.equal((await f.apply('update')).applied, true);
});

test('missing runtime prerequisites remain a visible incompatible plan', async t => {
  const f = await fixture(t), manifest = join(f.root, 'manifest/workflow-templates.json');
  const catalog = JSON.parse(await readFile(manifest, 'utf8'));
  catalog.templates[0].versions[0].python = '99.0'; await writeFile(manifest, JSON.stringify(catalog));
  const plan = await f.run('adopt'); assert.match(plan.conflicts[0], /Python 99.0/);
  await assert.rejects(f.apply('adopt'), /Python 99.0/);
  assert.deepEqual(await readdir(f.project), []);
});

test('default core adoption does not require an optional runtime interpreter', async t => {
  const f = await fixture(t), manifest = join(f.root, 'manifest/workflow-templates.json');
  const catalog = JSON.parse(await readFile(manifest, 'utf8'));
  const version = catalog.templates[0].versions[0];
  version.components = [{ id: 'core' }, { id: 'runtime', requires: ['core'], python: '99.0' }];
  version.defaultComponents = ['core']; version.files[1].component = 'runtime';
  await writeFile(manifest, JSON.stringify(catalog));
  assert.deepEqual((await f.run('adopt')).conflicts, []);
  assert.deepEqual((await f.apply('adopt')).components, ['core']);
  await assert.rejects(readFile(join(f.project, '.agents/workflow/settings.json')), /ENOENT/);
  assert.match((await f.run('update', '--components', 'core,runtime')).conflicts[0], /Python 99.0/);
});

test('watch links optional legacy implementation and never manages its bytes', async t => {
  const f = await fixture(t, true), manifest = join(f.root, 'manifest/workflow-templates.json');
  const catalog = JSON.parse(await readFile(manifest, 'utf8'));
  const version = catalog.templates[0].versions[0];
  version.components = ['core', 'runtime']; version.defaultComponents = ['core']; version.files[1].component = 'runtime';
  await writeFile(manifest, JSON.stringify(catalog)); await f.apply('adopt', '--channel', 'compatible');
  await mkdir(join(f.project, 'legacy')); const legacy = join(f.project, 'legacy/runner.py');
  await writeFile(legacy, 'private project implementation\n'); execFileSync('git', ['add', '--', 'legacy/runner.py'], { cwd: f.project });
  const options = ['--source', 'legacy/runner.py', '--template-source', 'settings.json'];
  const preview = await f.run('watch', ...options);
  assert.equal(preview.operations.length, 1); assert.equal(preview.operations[0].path, '.agent-os/templates.json');
  assert.ok(!JSON.stringify(preview).includes('private project implementation'));
  await f.apply('watch', ...options);
  const row = await readAdoption(f.root, f.project, 'example');
  assert.equal(row.watches.length, 1); assert.equal(row.watches[0].source, 'settings.json');
  assert.ok(!Object.hasOwn(row.files, 'legacy/runner.py')); assert.ok(!Object.hasOwn(row.baselines, 'legacy/runner.py'));
  await writeFile(legacy, 'changed project implementation\n');
  assert.equal((await f.run('status')).adoptions[0].watchDrift[0].state, 'changed');
  await f.publish('1.0.1', 'new contract\n');
  const newer = JSON.parse(await readFile(manifest, 'utf8'));
  newer.templates[0].versions[1].components = ['core', 'runtime'];
  newer.templates[0].versions[1].defaultComponents = ['core'];
  newer.templates[0].versions[1].files[1].component = 'runtime';
  await writeFile(manifest, JSON.stringify(newer));
  assert.equal((await f.run('sync', '--apply')).applied, true);
  assert.deepEqual((await readAdoption(f.root, f.project, 'example')).watches, row.watches);
  assert.equal(await readFile(legacy, 'utf8'), 'changed project implementation\n');
  await f.apply('rollback'); assert.deepEqual((await readAdoption(f.root, f.project, 'example')).watches, row.watches);
  await f.apply('remove'); assert.equal(await readFile(legacy, 'utf8'), 'changed project implementation\n');
});

test('watch rejects ambiguous mapping, untracked or redirected inputs and stale source', async t => {
  const f = await fixture(t, true); await f.apply('adopt');
  const file = join(f.project, 'legacy.txt'); await writeFile(file, 'implementation\n');
  await assert.rejects(f.run('watch', '--source', 'legacy.txt', '--template-source', 'settings.json'), /tracked project file/);
  execFileSync('git', ['add', '--', 'legacy.txt'], { cwd: f.project });
  await assert.rejects(f.run('watch', '--source', 'legacy.txt', '--template-source', 'unknown.py'), /not listed/);
  await assert.rejects(f.run('watch', '--source', 'docs/workflow.md', '--template-source', 'guide.md'), /tracked/);
  const args = ['--source', 'legacy.txt', '--template-source', 'settings.json'];
  const plan = await f.run('watch', ...args); await writeFile(file, 'changed\n');
  await assert.rejects(f.run('watch', ...args, '--apply', '--plan-digest', plan.planDigest), /digest changed/);
  await f.apply('watch', ...args);
  await assert.rejects(f.run('watch', '--source', 'legacy.txt', '--template-source', 'guide.md'), /different mapping/);
  await writeFile(join(f.project, 'another.txt'), 'another implementation\n'); execFileSync('git', ['add', '--', 'another.txt'], { cwd: f.project });
  await f.apply('watch', '--source', 'another.txt', '--template-source', 'settings.json');
  const watches = (await readAdoption(f.root, f.project, 'example')).watches;
  assert.equal(watches.length, 2); assert.equal(watches.every(watch => watch.source === 'settings.json'), true);
  const outside = join(f.directory, 'outside.txt'); await writeFile(outside, 'outside');
  await rm(file); await symlink(outside, file, 'file');
  await assert.rejects(f.run('watch', ...args), /Redirected/);
});

test('watch refuses lifecycle state and records no source contents', async t => {
  const f = await fixture(t, true); await f.apply('adopt');
  for (const source of ['.agent-os/templates.json', '.agent-os/templates.json/sub', '.agent-os/templates-state/private', '.git/config', '../outside']) {
    await assert.rejects(f.run('watch', '--source', source, '--template-source', 'guide.md'), /state|Unsafe/);
  }
  const file = join(f.project, 'legacy.txt'); await writeFile(file, 'do not store these bytes\n');
  execFileSync('git', ['add', '--', 'legacy.txt'], { cwd: f.project });
  const applied = await f.apply('watch', '--source', 'legacy.txt', '--template-source', 'settings.json');
  assert.ok(!(await readFile(applied.receipt, 'utf8')).includes('do not store these bytes'));
  assert.ok(!(await readFile(join(f.project, '.agent-os/templates.json'), 'utf8')).includes('do not store these bytes'));
});

test('declared semantic changes require major migration and exact reviewed preview', async t => {
  const f=await fixture(t), manifest=join(f.root,'manifest/workflow-templates.json');
  const save=()=>writeFile(manifest,JSON.stringify({version:1,templates:[{id:'example',latest:f.versions.at(-1).version,versions:f.versions}]}));
  const contract={version:1,facets:['authority','staffing','acceptance','goal-control'],sources:['guide.md']};
  f.versions[0].semanticContract=contract; await save();
  await f.apply('adopt','--channel','compatible');
  await f.publish('1.0.1','New acceptance prose {{projectName}}\n');
  f.versions[1].semanticContract={...contract,version:2}; await save();
  assert.match((await f.run('sync','--apply')).conflicts.join(' '),/new major/);
  assert.equal((await f.apply('update')).applied,false);
  await f.publish('2.0.0','Major acceptance contract {{projectName}}\n');
  f.versions[2].semanticContract={...contract,version:2}; await save();
  const held=await f.run('sync','--apply'); assert.equal(held.applied,false);
  assert.match(held.conflicts.join(' '),/new major/); assert.equal(held.availableMajor,'2.0.0');
  assert.equal((await readAdoption(f.root,f.project,'example')).templateVersion,'1.0.0');
  const plan=await f.run('update'); assert.equal(plan.migration.explicitReviewRequired,true);
  await assert.rejects(f.run('update','--apply','--plan-digest','wrong'),/digest changed/);
  await f.run('update','--apply','--plan-digest',plan.planDigest);
  assert.equal((await readAdoption(f.root,f.project,'example')).semanticContract.version,2);
  await f.apply('rollback'); assert.equal((await readAdoption(f.root,f.project,'example')).templateVersion,'1.0.0');
});

test('semantic source updates require matching independent promotion attestation before autosync', async t => {
  const f=await fixture(t), manifest=join(f.root,'manifest/workflow-templates.json');
  const save=()=>writeFile(manifest,JSON.stringify({version:1,templates:[{id:'example',latest:f.versions.at(-1).version,versions:f.versions}]}));
  const contract={version:1,facets:['authority','acceptance'],sources:['guide.md']};
  f.versions[0].semanticContract=contract; await save(); await f.apply('adopt','--channel','compatible');
  const prior=await readAdoption(f.root,f.project,'example');
  await f.publish('1.0.1','Corrected wording {{projectName}}\n'); f.versions[1].semanticContract=contract; await save();
  assert.equal((await f.run('sync','--apply')).applied,false);
  assert.equal(await readFile(join(f.project,'docs/workflow.md'),'utf8'),'guide Demo\n');
  // Deliberately malformed local catalog fixtures test fail-closed provenance fields.
  const review={schemaVersion:1,decision:'compatible',sourceEncoding:'utf8-lf-v1',fromVersion:'1.0.0',by:'independent-peer',note:'Bounded compatible correction',
    contractHash:semanticContractHash(f.versions[1]),beforeSources:prior.semanticSourceHashes,
    afterSources:{'guide.md':semanticTextHash(await readFile(join(f.root,'packages/1.0.1/guide.md')))},
    payloadHash:'a'.repeat(64),regressionHash:'b'.repeat(64),compatibilityHash:'c'.repeat(64)};
  for(const invalid of [{...review,fromVersion:'0.9.0'},{...review,contractHash:'f'.repeat(64)},
    {...review,afterSources:{'guide.md':'f'.repeat(64)}},{...review,beforeSources:{}},{...review,payloadHash:'forged'},
    {...review,by:''}]) {
    f.versions[1].semanticReview=invalid; await save(); assert.equal((await f.run('sync','--apply')).applied,false);
  }
  f.versions[1].semanticReview=review; await save();
  // A CRLF checkout carries the same declared text semantics as the reviewed LF package.
  await writeFile(join(f.root,'packages/1.0.1/guide.md'),'Corrected wording {{projectName}}\r\n');
  assert.equal((await f.run('sync')).migration.independentCompatibilityAccepted,true);
  await writeFile(join(f.root,'packages/1.0.1/guide.md'),'Different prose {{projectName}}\r\n');
  assert.equal((await f.run('sync','--apply')).applied,false);
  await writeFile(join(f.root,'packages/1.0.1/guide.md'),'Corrected wording {{projectName}}\n');
  assert.equal((await f.run('sync','--apply')).applied,true);
  assert.equal(await readFile(join(f.project,'docs/workflow.md'),'utf8'),'Corrected wording Demo\n');
  await f.apply('rollback'); assert.equal((await readAdoption(f.root,f.project,'example')).templateVersion,'1.0.0');
  await f.publish('1.0.2','Further correction {{projectName}}\n');
  f.versions[2].semanticContract=contract;
  f.versions[2].semanticReview={...review,fromVersion:'1.0.1',beforeSources:review.afterSources,
    afterSources:{'guide.md':semanticTextHash(await readFile(join(f.root,'packages/1.0.2/guide.md')))}}; await save();
  assert.equal((await f.run('sync','--apply')).applied,false); // skipped reviewed predecessor requires reconciliation
  assert.equal((await f.apply('update')).applied,true);
});
