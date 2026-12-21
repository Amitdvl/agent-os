import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,copyFile,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,dirname} from 'node:path';
import {execFileSync,spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createBinding,verifyBinding} from './scheduler-guard.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const gitPath=await realpath(execFileSync(process.platform==='win32'?'where.exe':'which',['git'],{encoding:'utf8',windowsHide:true}).trim().split(/\r?\n/)[0]);

// Each fixture is its own committed detached checkout; no installed task or owner source is touched.
async function fixture(t){
  const root=await realpath(await mkdtemp(join(tmpdir(),'cloud-scheduler-'))),source=join(root,'source');
  t.after(()=>rm(root,{recursive:true,force:true}));
  const entry=join(source,'scripts','cloud-publication','unattended');await mkdir(entry,{recursive:true});
  await copyFile(new URL('./scheduler-guard.mjs',import.meta.url),join(entry,'scheduler-guard.mjs'));
  await writeFile(join(entry,'cli.mjs'),"import {readFile,writeFile} from 'node:fs/promises';export async function main([mode,path]){const c=JSON.parse(await readFile(path));await writeFile(c.marker,'CLI entered');return {status:'idle'}}\n");
  await writeFile(join(source,'other-source.txt'),'also consumed source');
  const config=join(root,'private.json'),marker=join(root,'entered');await writeFile(config,JSON.stringify({marker}));
  const git=(...args)=>execFileSync(gitPath,['-c','core.autocrlf=false','-c','commit.gpgsign=false',...args],{cwd:source,encoding:'utf8',windowsHide:true,stdio:['pipe','pipe','pipe']});
  git('init');git('add','.');git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','fixture');git('checkout','--detach');
  const helper=join(root,'helper');await writeFile(helper,'pinned helper');
  const binding=await createBinding({source,config,tools:{node:process.execPath,git:gitPath,helper}});
  const input=join(root,'scheduler.json');await writeFile(input,JSON.stringify(binding));
  const invoke=()=>spawnSync(process.execPath,[join(entry,'scheduler-guard.mjs'),input,hash(JSON.stringify(binding))],{encoding:'utf8',windowsHide:true,timeout:30000});
  return {root,source,entry,config,marker,helper,binding,input,git,invoke};
}

test('exact detached source reaches CLI only after the guard validates all bound inputs',async t=>{
  const f=await fixture(t),result=f.invoke();
  assert.equal(result.status,0,result.stderr);assert.equal(await readFile(f.marker,'utf8'),'CLI entered');
  assert.equal(f.binding.leaves.length,3);assert.equal(f.binding.configHash,hash(await readFile(f.config)));
});

for(const [name,mutate]of [
  ['CLI bytes',f=>writeFile(join(f.entry,'cli.mjs'),"throw Error('unreviewed CLI imported')")],
  ['other tracked source',f=>writeFile(join(f.source,'other-source.txt'),'drift')],
  ['private config',f=>writeFile(f.config,'{}')],
  ['executable identity',f=>writeFile(f.helper,'changed helper')],
  ['guard input',f=>writeFile(f.input,JSON.stringify({...f.binding,configHash:'0'.repeat(64)}))],
  ['untracked source',f=>writeFile(join(f.source,'unexpected.mjs'),'untracked')],
  ['attached source',async f=>{f.git('checkout','-b','mutable');}],
  ['different clean revision',async f=>{f.git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-m','other');}]
])test('scheduled invocation refuses '+name+' before lifecycle import',async t=>{
  const f=await fixture(t);await mutate(f);const result=f.invoke();
  assert.equal(result.status,1,result.stdout);assert.match(result.stderr,/scheduler-guard-refused/);
  await assert.rejects(readFile(f.marker),{code:'ENOENT'});
});

test('capture rejects a mutable checkout and an untracked scheduler entry point',async t=>{
  const f=await fixture(t);f.git('checkout','-b','mutable');
  await assert.rejects(createBinding({source:f.source,config:f.config,tools:{node:process.execPath,git:gitPath}}),/detached/);
  f.git('checkout','--detach');f.git('rm','scripts/cloud-publication/unattended/cli.mjs');
  f.git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','remove entry');
  await assert.rejects(createBinding({source:f.source,config:f.config,tools:{node:process.execPath,git:gitPath}}),/entry points must be tracked/);
});

test('complete source inventory and tool hashes are independently rechecked',async t=>{
  const f=await fixture(t);
  await assert.rejects(verifyBinding({...f.binding,leaves:f.binding.leaves.slice(1)}),/inventory changed/);
  await assert.rejects(verifyBinding({...f.binding,tools:{...f.binding.tools,node:{...f.binding.tools.node,hash:'0'.repeat(64)}}}),/executable changed/);
});
