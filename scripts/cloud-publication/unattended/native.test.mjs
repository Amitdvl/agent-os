import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,writeFile,readFile,copyFile,rm,mkdir, realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {retirementFixture} from './retirement-fixture.mjs';

const hash=x=>createHash('sha256').update(x).digest('hex');
const task='https://chatgpt.com/local/11111111-1111-1111-1111-111111111111';
const origin='chrome-extension://abcdefghijklmnopabcdefghijklmnop/';
const buildId='e'.repeat(64);
const required=['native.mjs','stop-policy.mjs','retirement.mjs','binding.json','extension/manifest.json','extension/target.js','extension/browser-worker.js','extension/browser-content.js','extension/setup.js','extension/primary.js'];

// Wait for the child-owned receipt, rather than assuming process startup fits 100 ms.
async function resultFile(path){
  const deadline=Date.now()+6000;
  while(true){
    try{return JSON.parse(await readFile(path));}
    catch(error){if(error.code!=='ENOENT'||Date.now()>=deadline)throw error;}
    await new Promise(resolve=>setTimeout(resolve,20));
  }
}

// Exercise actual native framing and on-disk revocation without a browser or account.
async function fixture(t,overrides={}){
  const home=await realpath(await mkdtemp(join(tmpdir(),'cloud-native-')));
  await copyFile(new URL('native.mjs',import.meta.url),join(home,'native.mjs'));
  await copyFile(new URL('stop-policy.mjs',import.meta.url),join(home,'stop-policy.mjs'));
  await copyFile(new URL('retirement.mjs',import.meta.url),join(home,'retirement.mjs'));
  const binding={task,origin,buildId,sourceConfig:'cfg',reviewer:'peer',stateDirectory:home,stopPath:join(home,'STOP'),...overrides};
  await writeFile(join(home,'binding.json'),JSON.stringify(binding));
  await mkdir(join(home,'extension'));
  for(const path of required.filter(x=>x.startsWith('extension/')))await writeFile(join(home,path),'fixture '+path);
  const manifestBytes=JSON.stringify({schemaVersion:1,buildId,assets:await Promise.all(required.map(async path=>({path,sha256:hash(await readFile(join(home,path)))})))});
  await writeFile(join(home,'assets.json'),manifestBytes);
  const child=spawn(process.execPath,[join(home,'native.mjs'),origin],{windowsHide:true,stdio:['pipe','pipe','pipe']});
  let buffered=Buffer.alloc(0),messages=[],waiters=[];
  child.stdout.on('data',data=>{
    buffered=Buffer.concat([buffered,data]);
    while(buffered.length>=4&&buffered.length>=4+buffered.readUInt32LE()){
      const size=buffered.readUInt32LE(),message=JSON.parse(buffered.subarray(4,4+size));
      buffered=buffered.subarray(4+size);
      const waiter=waiters.shift();if(waiter)waiter(message);else messages.push(message);
    }
  });
  const send=value=>{
    const body=Buffer.from(JSON.stringify(value)),header=Buffer.alloc(4);header.writeUInt32LE(body.length);
    child.stdin.write(Buffer.concat([header,body]));
  };
  const next=()=>messages.length?Promise.resolve(messages.shift()):new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('native fixture timeout')),6000);
    waiters.push(value=>{clearTimeout(timer);resolve(value);});
  });
  t.after(async()=>{child.stdin.end();await new Promise(resolve=>{if(child.exitCode!==null)resolve();else child.once('exit',resolve);});await rm(home,{recursive:true,force:true});});
  const job=async({reviewChange,admissionChange,operation='publish',planChange={}}={})=>{
    const review={decision:'ACCEPT',independent:true,reviewer:'peer',revision:'a'.repeat(40),tree:'b'.repeat(40),receipt:'original-review',...reviewChange};
    const reviewFile=join(home,'review.json'),reviewBytes=JSON.stringify(review);
    await writeFile(reviewFile,reviewBytes);
    const request={id:randomUUID(),operation,expiry:Date.now()+60000,plan:{task,revision:'a'.repeat(40),tree:'b'.repeat(40),...planChange}};
    const ownerBytes=JSON.stringify({nonce:randomUUID(),pid:process.pid});
    await writeFile(join(home,'writer.lock'),ownerBytes);
    const admission={id:request.id,decision:'GO',expires:request.expiry,setupUrl:task,revision:request.plan.revision,
      stateDirectory:home,stopPath:binding.stopPath,ownerLock:{path:join(home,'writer.lock'),sha256:hash(ownerBytes),nonce:JSON.parse(ownerBytes).nonce,pid:process.pid},
      sourceConfig:'cfg',buildId,packageManifestSha256:hash(manifestBytes),tree:review.tree,reviewFile,reviewSha256:hash(reviewBytes),planSha256:hash(JSON.stringify(request)),...admissionChange};
    await writeFile(join(home,request.id+'.admission.json'),JSON.stringify(admission));
    await writeFile(join(home,'job.json'),JSON.stringify(request));
    return request;
  };
  return {home,child,send,next,job,binding};
}

test('native gate rechecks the original review and STOP at each real phase',async t=>{
  const f=await fixture(t),j=await f.job();
  f.send({type:'hello',url:task,protocol:6,buildId});
  assert.equal((await f.next()).id,j.id);
  f.send({type:'authorize',id:j.id,requestId:'first',phase:'publish'});
  assert.equal((await f.next()).allowed,true);
  await writeFile(f.binding.stopPath,'paused');
  f.send({type:'authorize',id:j.id,requestId:'second',phase:'publish'});
  const denied=await f.next();assert.equal(denied.allowed,false);assert.equal(denied.phase,'publish');
  f.send({type:'result',id:j.id,ok:false,pending:true,error:'revoked'});
  assert.equal((await resultFile(join(f.home,j.id+'.result'))).pending,true);
  assert.equal(await readFile(join(f.home,j.id+'.spent'),'utf8'),hash(JSON.stringify(j)));
});

test('native authorization is immediately denied after durable revocation or writer ownership loss',async t=>{
  for(const failure of ['revoked','writer-replaced','writer-removed']){
    const f=await fixture(t),j=await f.job();f.send({type:'hello',url:task,protocol:6,buildId});await f.next();
    f.send({type:'authorize',id:j.id,requestId:'before',phase:'inspect-modal'});
    assert.equal((await f.next()).allowed,true);
    if(failure==='revoked')await writeFile(join(f.home,j.id+'.revoked.json'),'original durable revocation');
    if(failure==='writer-replaced')await writeFile(join(f.home,'writer.lock'),JSON.stringify({nonce:randomUUID(),pid:process.pid}));
    if(failure==='writer-removed')await rm(join(f.home,'writer.lock'));
    f.send({type:'authorize',id:j.id,requestId:'after-modal',phase:'publish'});
    assert.equal((await f.next()).allowed,false);
  }
});

test('real native retirement phases recheck receipts, STOP, revocation and writer before close',async t=>{
  for(const mutation of ['receipt','ticket','STOP','revoked','writer']){
    const f=await fixture(t),proof=await retirementFixture(f.home);
    const j=await f.job({operation:'retire-fresh',planChange:{attemptNonce:proof.context.attemptNonce,retirement:proof.ref}});
    f.send({type:'hello',url:task,protocol:6,buildId});assert.equal((await f.next()).operation,'retire-fresh');
    f.send({type:'authorize',id:j.id,requestId:'idle',phase:'retire-fresh'});assert.equal((await f.next()).allowed,true);
    if(mutation==='receipt')await writeFile(proof.ticket.evidence[0].path,'changed original');
    if(mutation==='ticket')await writeFile(proof.ref.ticketPath,'changed ticket');
    if(mutation==='STOP')await writeFile(f.binding.stopPath,'paused');
    if(mutation==='revoked')await writeFile(join(f.home,j.id+'.revoked.json'),'revoked');
    if(mutation==='writer')await rm(join(f.home,'writer.lock'));
    f.send({type:'authorize',id:j.id,requestId:'close',phase:'remove-fresh-tab'});assert.equal((await f.next()).allowed,false);
    assert.ok((await readFile(proof.ticket.evidence[1].path)).length);
  }
});

test('a different reviewer or tampered admission never reaches the browser',async t=>{
  const f=await fixture(t),j=await f.job({reviewChange:{reviewer:'publisher'}});
  f.send({type:'hello',url:task,protocol:6,buildId});
  const result=await resultFile(join(f.home,j.id+'.result'));
  assert.equal(result.ok,false);assert.equal(result.error,'admission');
});

test('a mutated original review revokes a previously admitted operation',async t=>{
  const f=await fixture(t),j=await f.job();f.send({type:'hello',url:task,protocol:6,buildId});await f.next();
  await writeFile(join(f.home,'review.json'),'{}');
  f.send({type:'authorize',id:j.id,requestId:'changed',phase:'save-start'});
  assert.equal((await f.next()).allowed,false);
});

test('a foreign setup URL is rejected before any job dispatch',async t=>{
  const f=await fixture(t);
  const exited=new Promise(resolve=>f.child.once('exit',resolve));
  f.send({type:'hello',url:task+'?other=1',protocol:6,buildId});
  assert.equal(await exited,3);
});

test('an accepted unrelated revision/tree cannot admit or authorize a publication',async t=>{
  const f=await fixture(t),j=await f.job({reviewChange:{revision:'c'.repeat(40),tree:'d'.repeat(40)}});
  f.send({type:'hello',url:task,protocol:6,buildId});
  const result=await resultFile(join(f.home,j.id+'.result'));
  assert.equal(result.ok,false);assert.equal(result.error,'admission');
});

test('an old loaded worker hello is refused even when copied assets match the new build',async t=>{
  for(const supplied of [undefined,'f'.repeat(64)]){
    const f=await fixture(t),exited=new Promise(resolve=>f.child.once('exit',resolve));
    f.send({type:'hello',url:task,protocol:6,buildId:supplied});
    assert.equal(await exited,3);
    await assert.rejects(readFile(join(f.home,'status.json')),{code:'ENOENT'});
  }
});

test('copied asset or manifest drift revokes a real admitted native phase',async t=>{
  for(const path of ['extension/setup.js','assets.json']){
    const f=await fixture(t),j=await f.job();
    f.send({type:'hello',url:task,protocol:6,buildId});await f.next();
    assert.equal((await resultFile(join(f.home,'status.json'))).buildId,buildId);
    await writeFile(join(f.home,path),'changed copied asset');
    f.send({type:'authorize',id:j.id,requestId:'changed-asset',phase:'publish'});
    assert.equal((await f.next()).allowed,false);
  }
});
