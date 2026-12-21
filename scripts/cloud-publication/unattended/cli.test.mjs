import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,mkdir,readFile,rm, realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {main} from './cli.mjs';

test('offline browser waits without starting a journal, model, or transport',async t=>{
  const dir=await realpath(await mkdtemp(join(tmpdir(),'cloud-cli-')));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const config=join(dir,'config.json'),stateDirectory=join(dir,'state'),bridge=join(dir,'bridge');
  await mkdir(bridge);
  await writeFile(config,JSON.stringify({stateDirectory,bridge}));
  const result=await main(['run',config]);
  assert.equal(result.status,'waiting-for-browser');assert.equal(result.modelTurns,0);
  await assert.rejects(readFile(join(stateDirectory,'journal.json')),e=>e.code==='ENOENT');
  await writeFile(join(bridge,'status.json'),JSON.stringify({protocol:6,status:'ready',at:'2000-01-01T00:00:00Z'}));
  assert.equal((await main(['run',config])).status,'waiting-for-browser');
});

test('pause and resume are idempotent without clearing an uncertain journal',async t=>{
  const dir=await realpath(await mkdtemp(join(tmpdir(),'cloud-cli-')));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const config=join(dir,'config.json'),stateDirectory=join(dir,'state'),bridge=join(dir,'bridge');
  await mkdir(stateDirectory);await mkdir(bridge);
  await writeFile(config,JSON.stringify({stateDirectory,bridge}));
  const original=JSON.stringify({status:'pending',phase:'snapshot-pending',plan:{revision:'a'.repeat(40)}});
  await writeFile(join(stateDirectory,'journal.json'),original);
  assert.equal((await main(['pause',config])).status,'paused');
  assert.equal((await main(['pause',config])).status,'paused');
  assert.equal((await main(['resume',config])).pending,true);
  assert.equal((await main(['resume',config])).pending,true);
  assert.equal(await readFile(join(stateDirectory,'journal.json'),'utf8'),original);
});

test('compact status distinguishes accepted publication from pending owned cleanup',async t=>{
  const dir=await realpath(await mkdtemp(join(tmpdir(),'cloud-cli-retirement-')));t.after(()=>rm(dir,{recursive:true,force:true}));
  const config=join(dir,'config.json'),stateDirectory=join(dir,'state'),bridge=join(dir,'bridge');
  await mkdir(stateDirectory);await mkdir(bridge);await writeFile(config,JSON.stringify({stateDirectory,bridge}));
  const retirement={status:'pending',nextAction:'Reconcile the exact owned close without replay.'};
  await writeFile(join(stateDirectory,'journal.json'),JSON.stringify({status:'verified',phase:'complete',plan:{revision:'a'.repeat(40)},retirement}));
  const result=await main(['status',config]);assert.equal(result.status,'verified');assert.deepEqual(result.retirement,retirement);
});

test('fresh status from an older loaded worker remains model-free and never starts an operation',async t=>{
  const dir=await realpath(await mkdtemp(join(tmpdir(),'cloud-cli-build-')));t.after(()=>rm(dir,{recursive:true,force:true}));
  const config=join(dir,'config.json'),stateDirectory=join(dir,'state'),bridge=join(dir,'bridge');await mkdir(bridge);
  await writeFile(config,JSON.stringify({stateDirectory,bridge,publisherBuildId:'e'.repeat(64)}));
  for(const buildId of [undefined,'f'.repeat(64)]){
    await writeFile(join(bridge,'status.json'),JSON.stringify({protocol:6,status:'ready',at:new Date().toISOString(),buildId}));
    const result=await main(['run',config]);assert.equal(result.status,'waiting-for-browser');assert.equal(result.modelTurns,0);
    await assert.rejects(readFile(join(stateDirectory,'journal.json')),{code:'ENOENT'});
  }
});

test('resume reports a paused in-flight journal as requiring reconciliation',async t=>{
  const dir=await realpath(await mkdtemp(join(tmpdir(),'cloud-cli-paused-')));t.after(()=>rm(dir,{recursive:true,force:true}));
  const stateDirectory=join(dir,'state'),bridge=join(dir,'bridge');await mkdir(stateDirectory);await mkdir(bridge);
  const config=join(dir,'config.json');await writeFile(config,JSON.stringify({stateDirectory,bridge}));
  const original=JSON.stringify({status:'paused',phase:'snapshot-pending'});
  await writeFile(join(stateDirectory,'journal.json'),original);
  await main(['pause',config]);const result=await main(['resume',config]);
  assert.equal(result.pending,true);assert.match(result.nextAction,/Reconcile/);
  assert.equal(await readFile(join(stateDirectory,'journal.json'),'utf8'),original);
});
