import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { lifecycle, readAdoption } from '../scripts/workflow-templates/lifecycle.mjs';
import { enroll, syncEnrolled, enrollmentDisposition } from '../scripts/workflow-templates/enrolled.mjs';
import { templates } from '../scripts/workflow-templates/cli.mjs';

async function fixture(t) {
  const dir=await mkdtemp(join(tmpdir(),'workflow-enrollment-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const root=join(dir,'catalog'),home=join(dir,'private'),projects=[join(dir,'first'),join(dir,'second')];
  await mkdir(join(root,'manifest'),{recursive:true}); await mkdir(home);
  const versions=[];
  async function publish(version,text) {
    const definition={version,root:'packages/'+version,components:['core'],defaults:{projectName:'Demo'},
      parameters:{projectName:{type:'string'}},files:[{source:'workflow.md',target:'workflow.md',component:'core'}]};
    await mkdir(join(root,definition.root),{recursive:true}); await writeFile(join(root,definition.root,'workflow.md'),text);
    versions.push(definition);
    await writeFile(join(root,'manifest/workflow-templates.json'),JSON.stringify({version:1,templates:[{id:'example',latest:version,versions}]}));
  }
  await publish('1.0.0','Original {{projectName}}\n');
  for (const [i,project] of projects.entries()) {
    execFileSync('git',['init','-q',project]);
    const config=join(dir,'config-'+i+'.json'); await writeFile(config,JSON.stringify({projectName:i?'Beta':'Alpha'}));
    const args=['adopt','--project',project,'--template','example','--channel','compatible','--config',config];
    const plan=await lifecycle(root,args); await lifecycle(root,[...args,'--apply','--plan-digest',plan.planDigest]);
    execFileSync('git',['add','--','workflow.md','.agent-os/templates.json'],{cwd:project});
    execFileSync('git',['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','frozen fixture'],{cwd:project});
    await enroll(root,project,'example',home);
  }
  const disposition=(action,project,...flags)=>enrollmentDisposition(root,[action,'--project',project,'--state-home',home,...flags]);
  return {dir,root,home,projects,publish,disposition};
}

test('private hold preserves frozen source and complete inventory, then release readback allows sync',async t=>{
  const f=await fixture(t),[first,second]=f.projects;
  const before=await readFile(join(first,'.agent-os/templates.json'),'utf8');
  const held=await f.disposition('hold',first,'--by','owner','--reason','Frozen verification source','--next','Verification closes');
  assert.equal(held.persisted,true); assert.equal(held.disposition.status,'held');
  assert.equal((await f.disposition('status',first)).disposition.nextEligibleEvent,'Verification closes');
  await f.publish('1.0.1','Corrected {{projectName}}\n');
  const result=await syncEnrolled(f.root,['--apply','--state-home',f.home]);
  assert.equal(result.enrolled,2); assert.equal(result.pending,1); assert.equal(result.results[0].held,true);
  assert.equal(await readFile(join(first,'.agent-os/templates.json'),'utf8'),before);
  assert.equal(execFileSync('git',['status','--porcelain'],{cwd:first,encoding:'utf8'}),'');
  assert.equal(await readFile(join(second,'workflow.md'),'utf8'),'Corrected Beta\n');
  await f.disposition('release',first,'--by','owner','--reason','Verification completed','--next','Next eligible synchronization');
  const current=await f.disposition('status',first); assert.equal(current.eligible,true); assert.equal(current.history.length,2);
  assert.equal((await syncEnrolled(f.root,['--apply','--state-home',f.home])).pending,0);
  assert.equal(await readFile(join(first,'workflow.md'),'utf8'),'Corrected Alpha\n');
  const plan=await lifecycle(f.root,['rollback','--project',first,'--template','example']);
  await lifecycle(f.root,['rollback','--project',first,'--template','example','--apply','--plan-digest',plan.planDigest]);
  assert.equal((await f.disposition('status',first)).history.length,2);
  assert.equal((await readAdoption(f.root,first,'example')).templateVersion,'1.0.0');
});

test('version1 registry migrates privately without dropping offline, invalid or held original entries',async t=>{
  const f=await fixture(t),[first,second]=f.projects,offline=join(f.dir,'unreachable');
  const registry=join(f.home,'template-projects.json');
  const legacy=JSON.stringify({version:1,projects:[{project:first,template:'example'},{project:second,template:'example'},
    {project:offline,template:'example'},{project:'relative-path',template:'example'}]});
  await writeFile(registry,legacy);
  const held=await f.disposition('hold',first,'--by','integrator','--reason','Pinned controller','--next','Controller retires');
  assert.equal(await readFile(join(f.home,held.migration.backup),'utf8'),legacy);
  const result=await syncEnrolled(f.root,['--apply','--state-home',f.home]);
  assert.equal(result.enrolled,4); assert.equal(result.pending,3);
  assert.equal(result.results.some(row=>row.project===offline&&row.pending),true);
  const data=JSON.parse(await readFile(registry,'utf8')); assert.equal(data.version,2); assert.equal(data.projects.length,4);
  await enroll(f.root,second,'example',f.home);
  assert.equal(await readFile(join(f.home,held.migration.backup),'utf8'),legacy);
  assert.equal((await f.disposition('status',first)).disposition.status,'held');
});

test('disposition refuses undeclared or ambiguous targets and preserves state on failed mutation',async t=>{
  const f=await fixture(t),[first]=f.projects;
  await assert.rejects(f.disposition('hold',first,'--by','owner','--reason','Missing event'),/bounded --next/);
  await assert.rejects(f.disposition('release',first,'--by','owner','--reason','No hold','--next','Now'),/no held/);
  await assert.rejects(f.disposition('hold',join(f.dir,'unknown'),'--by','owner','--reason','No enrollment','--next','Never'),/not enrolled/);
  await assert.rejects(enrollmentDisposition(f.root,['hold','--project','relative','--by','owner','--reason','x','--next','y','--state-home',f.home]),/absolute/);
  assert.equal((await f.disposition('status',first)).disposition,null);
  const registry=join(f.home,'template-projects.json'),before=await readFile(registry,'utf8');
  await mkdir(join(f.home,'template-projects.lock'));
  await assert.rejects(f.disposition('hold',first,'--by','owner','--reason','Busy','--next','After lock'),/EEXIST/);
  assert.equal(await readFile(registry,'utf8'),before);
  await rm(join(f.home,'template-projects.lock'),{recursive:true});
});

test('historical forward-slash registry paths retain literal inventory across hold lookup, reenrollment and sync',async t=>{
  const f=await fixture(t),[first,second]=f.projects,registry=join(f.home,'template-projects.json');
  const historical=path=>path.replaceAll('\\','/');
  const entries=[{project:historical(first),template:'example'},{project:historical(second),template:'example'},
    {project:historical(join(f.dir,'offline-one')),template:'example'},{project:historical(join(f.dir,'offline-two')),template:'example'}];
  const legacy=JSON.stringify({version:1,projects:entries});await writeFile(registry,legacy);
  const alternate=process.platform==='win32'?first.toUpperCase():first;
  const held=await f.disposition('hold',alternate,'--by','owner','--reason','Frozen historical checkout','--next','Owner creates mutable successor');
  assert.equal(held.project,entries[0].project);assert.equal(held.disposition.status,'held');
  assert.equal((await f.disposition('status',first)).disposition.status,'held');
  await enroll(f.root,first,'example',f.home);
  let data=JSON.parse(await readFile(registry,'utf8'));assert.deepEqual(data.projects,entries);assert.equal(data.history[0].project,entries[0].project);
  assert.equal(await readFile(join(f.home,held.migration.backup),'utf8'),legacy);
  await f.publish('1.0.1','Corrected {{projectName}}\n');
  let result=await syncEnrolled(f.root,['--apply','--state-home',f.home]);
  assert.equal(result.enrolled,4);assert.equal(result.pending,3);assert.equal(result.results[0].held,true);
  assert.equal((await readAdoption(f.root,first,'example')).templateVersion,'1.0.0');
  if(process.platform!=='win32')await assert.rejects(f.disposition('status',first.toUpperCase()),/not enrolled/);
  await f.disposition('release',alternate,'--by','owner','--reason','Frozen work completed','--next','Next sync');
  assert.equal((await f.disposition('status',first)).history.length,2);
  result=await syncEnrolled(f.root,['--apply','--state-home',f.home]);
  assert.equal(result.enrolled,4);assert.equal(result.pending,2);assert.equal((await readAdoption(f.root,first,'example')).templateVersion,'1.0.1');
  data=JSON.parse(await readFile(registry,'utf8'));assert.deepEqual(data.projects,entries);
});

test('public direct automatic sync respects a private frozen-project hold until supported release',async t=>{
  const f=await fixture(t),[first]=f.projects,registry=join(f.home,'template-projects.json');
  const binding=join(first,'.agent-os/templates.json'),handbook=join(first,'workflow.md');
  const beforeBinding=await readFile(binding),beforeHandbook=await readFile(handbook);
  const originalEntries=JSON.parse(await readFile(registry,'utf8')).projects;
  await f.disposition('hold',first,'--by','owner','--reason','Frozen receiving source','--next','Owner creates mutable successor');
  await f.publish('1.0.1','Eligible compatible correction {{projectName}}\n');
  const args=['sync','--project',first,'--template','example','--state-home',f.home];
  const held=await templates(f.root,[...args,'--apply']);
  assert.ok(held.held,'Direct sync must report the actual private enrollment hold');
  assert.notEqual(held.applied,true);
  assert.deepEqual(await readFile(binding),beforeBinding);assert.deepEqual(await readFile(handbook),beforeHandbook);
  assert.deepEqual(JSON.parse(await readFile(registry,'utf8')).projects,originalEntries);
  const preview=await templates(f.root,args);assert.ok(preview.held);
  assert.deepEqual(await readFile(binding),beforeBinding);assert.deepEqual(await readFile(handbook),beforeHandbook);
  await f.disposition('release',first,'--by','owner','--reason','Frozen dependency ended','--next','Eligible compatible synchronization');
  const result=await templates(f.root,[...args,'--apply']);assert.equal(result.applied,true);
  assert.equal((await readAdoption(f.root,first,'example')).templateVersion,'1.0.1');
  assert.equal(await readFile(handbook,'utf8'),'Eligible compatible correction Alpha\n');
  assert.deepEqual(JSON.parse(await readFile(registry,'utf8')).projects,originalEntries);
});
