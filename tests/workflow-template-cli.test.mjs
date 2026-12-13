import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { templates } from '../scripts/workflow-templates/cli.mjs';

async function fixture(t) {
  const dir=await mkdtemp(join(tmpdir(),'agent-os-templates-cli-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const root=join(dir,'source'), project=join(dir,'project'), home=join(dir,'private');
  await mkdir(join(root,'manifest'),{recursive:true});
  await mkdir(join(root,'packages','one'),{recursive:true});
  await mkdir(join(root,'packages','two'),{recursive:true});
  await mkdir(project);
  await writeFile(join(root,'packages/one/guide.md'),'old\n');
  await writeFile(join(root,'packages/two/guide.md'),'new\n');
  const definition=(version,folder)=>({version,root:'packages/'+folder,components:['core'],files:[{source:'guide.md',target:'guide.md',component:'core'}]});
  const catalog={version:1,templates:[{id:'autonomous-delivery',name:'Autonomous Delivery',description:'test',latest:'1.0.0',versions:[definition('1.0.0','one')]}]};
  const save=()=>writeFile(join(root,'manifest/workflow-templates.json'),JSON.stringify(catalog));
  await save();
  const run=(...args)=>templates(root,[...args,'--state-home',home]);
  return {root,project,home,catalog,save,run,definition,dir};
}
test('compatible CLI adoption registers private projects and applies later verified sync',async t=>{
  const f=await fixture(t);
  const preview=await f.run('plan','--project',f.project,'--channel','compatible');
  assert.equal(preview.conflicts.length,0);
  const adopted=await f.run('adopt','--project',f.project,'--channel','compatible','--apply','--plan-digest',preview.planDigest);
  assert.equal(adopted.applied,true);
  assert.deepEqual(JSON.parse(await readFile(join(f.home,'template-projects.json'),'utf8')).projects,[{project:f.project,template:'autonomous-delivery'}]);
  f.catalog.templates[0].versions.push(f.definition('1.0.1','two')); f.catalog.templates[0].latest='1.0.1'; await f.save();
  const synced=await templates(f.root,['sync-enrolled','--apply','--state-home',f.home]);
  assert.equal(synced.pending,0);
  assert.equal(await readFile(join(f.project,'guide.md'),'utf8'),'new\n');
  const previewPin=await f.run('update','--project',f.project,'--channel','pinned');
  await f.run('update','--project',f.project,'--channel','pinned','--apply','--plan-digest',previewPin.planDigest);
  assert.deepEqual(JSON.parse(await readFile(join(f.home,'template-projects.json'),'utf8')).projects,[]);
});
test('bounded measurements count failed and accepted pairs without account claims',async t=>{
  const f=await fixture(t);
  const input=join(f.dir,'measurement.json');
  await writeFile(input,JSON.stringify({schemaVersion:1,samples:[
    {source:'a',inputs:'b',acceptance:'same',accepted:true,beforeSeconds:10,afterSeconds:5,failures:0},
    {source:'a',inputs:'b',acceptance:'same',accepted:false,beforeSeconds:2,afterSeconds:3,failures:1}
  ]}));
  const result=await templates(f.root,['measure','--input',input]);
  assert.deepEqual([result.pairs,result.accepted,result.failures,result.before,result.after],[2,1,1,12,8]);
  assert.match(result.limit,/Not account-side/);
});
test('template validation refuses directory links in portable source',async t=>{
  const f=await fixture(t);
  const {symlink}=await import('node:fs/promises');
  const real=join(f.root,'real'); await mkdir(real); await writeFile(join(real,'guide.md'),'x');
  await symlink(real,join(f.root,'linked'),process.platform==='win32'?'junction':'dir');
  f.catalog.templates[0].versions[0].root='linked'; await f.save();
  await assert.rejects(templates(f.root,['validate']),/symbolic link/);
});
