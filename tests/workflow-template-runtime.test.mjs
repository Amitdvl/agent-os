import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, cp, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';

const root = fileURLToPath(new URL('../', import.meta.url));
const catalog = JSON.parse(await readFile(join(root, 'manifest/workflow-templates.json'), 'utf8'));
const entry = catalog.templates.find(item => item.id === 'autonomous-delivery');
const currentPackage = entry.versions.find(item => item.version === entry.latest).root;
const python = process.platform === 'win32' ? 'python' : 'python3';
const hash = value => createHash('sha256').update(value).digest('hex');
async function fixture(t) {
  const path = await realpath(await mkdtemp(join(tmpdir(), 'agent-os-template-runtime-')));
  t.after(async () => { await new Promise(r => setTimeout(r, 650)); await rm(path, {recursive:true,force:true}); });
  const files = join(path, '.agents/workflows/autonomous-delivery');
  await cp(join(root,currentPackage),files,{recursive:true});
  const git = (...args) => execFileSync('git', args, {cwd:path,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  git('init','-q');
  git('config','core.autocrlf','false');
  git('config','user.name','Fixture');
  git('config','user.email','fixture@example.invalid');
  const cli = (...args) => {
    const result = spawnSync(python, ['-B',join(files,'worker.py'),...args], {cwd:path,encoding:'utf8',timeout:20000,detached:process.platform!=='win32'});
    assert.equal(result.error, undefined, result.error?.message);
    let data; try { data=JSON.parse(result.stdout); } catch {data=result.stderr;}
    return {code:result.status,data,stderr:result.stderr};
  };
  const save = async () => {git('add','.');git('commit','-qm','fixture');return git('rev-parse','HEAD');};
  return {path,files,git,cli,save};
}

test('portable handoff rules work with execution disabled by default',async t=>{
  const f=await fixture(t);
  const settings=JSON.parse(await readFile(join(f.files,'runtime.json'),'utf8'));
  assert.equal(settings.profiles.syntax.enabled,false);
  assert.equal(settings.profiles.guard.enabled,false);
  assert.ok(f.cli('rules').data.code.includes('focused'));
  const rev=await f.save();
  await writeFile(join(f.path,'file.mjs'),'export const value = 42;\n');
  const result=f.cli('run','syntax','file.mjs','--by','fixture','--head',rev,'--sha256','0'.repeat(64),'--node',process.execPath);
  assert.equal(result.code,2);
  assert.match(result.stderr,/Configure and qualify/);
});

test('Unicode notes survive a legacy console without a post-write failure',async t=>{
  const f=await fixture(t);
  await f.save();
  const note='Implement \u2192 verify';
  const result=spawnSync(python,['-B',join(f.files,'worker.py'),'open','unicode-note',
    '--by','author','--kind','code','--paths','code.py','--note',note],
    {cwd:f.path,encoding:'utf8',env:{...process.env,PYTHONIOENCODING:'cp1252:strict'}});
  assert.equal(result.status,0,result.stderr);
  assert.equal(JSON.parse(result.stdout).note,note);
  const rows=f.cli('list').data;
  assert.equal(rows.length,1);
  assert.equal(rows[0].note,note);
});

test('real configured syntax has bound runtime, source, full streams and retirement',async t=>{
  const f=await fixture(t);
  const config=JSON.parse(await readFile(join(f.files,'runtime.json'),'utf8'));
  config.profiles.syntax={enabled:true,runtimeHash:hash(await readFile(process.execPath)),physicalGiB:1,
    commitGiB:1,slots:1,timeoutSeconds:15,qualification:{by:'fixture',reference:'synthetic',scope:'one tiny parse'}};
  await writeFile(join(f.files,'runtime.json'),JSON.stringify(config));
  await writeFile(join(f.path,'file.mjs'),'export const value = 42;\n');
  let rev=await f.save();
  assert.equal(f.cli('activate','--by','lead','--note','disposable fixture only').code,0);
  const run=async()=>{
    const result=f.cli('run','syntax','file.mjs','--by','fixture','--head',rev,'--sha256',
      hash(await readFile(join(f.path,'file.mjs'))),'--node',process.execPath);
    return result;
  };
  let result=await run();
  // Resource-limited CI is a refusal with no child, never a passing syntax result.
  assert.equal(result.code,0,JSON.stringify(result));
  const receipt=JSON.parse(await readFile(join(result.data.evidence,'result.json'),'utf8'));
  assert.equal(receipt.childExit,0);
  assert.equal(receipt.remainingChildren,0);
  assert.equal(receipt.controller.files[join(f.files,'runtime.json')],hash(await readFile(join(f.files,'runtime.json'))));
  assert.equal((await readFile(join(result.data.evidence,'stderr.log'))).length,0);
  await new Promise(r=>setTimeout(r,650));
  assert.equal(JSON.parse(await readFile(join(result.data.evidence,'drained.json'),'utf8')).token,receipt.token);
  await writeFile(join(f.path,'file.mjs'),'let = ;\n');
  rev=await f.save();
  result=await run();
  assert.equal(result.code,1,JSON.stringify(result));
  assert.equal(result.data.childExit,1);
  assert.match(await readFile(join(result.data.evidence,'stderr.log'),'utf8'),/SyntaxError/);
  assert.deepEqual(f.cli('slots').data.queue,[]);
  assert.equal(f.cli('pause','--by','lead','--note','done').code,0);
});
