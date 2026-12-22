import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {realpath} from 'node:fs/promises';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,readdirSync} from 'node:fs';
import {runLifecycle} from './driver.mjs';
import {main} from './cli.mjs';

const sha=b=>createHash('sha256').update(b).digest('hex');
const json=x=>JSON.stringify(x);
const get=p=>JSON.parse(readFileSync(p));
const save=(p,v)=>writeFileSync(p,typeof v==='string'?v:json(v));
const job=randomUUID(),old='1'.repeat(40),revision='2'.repeat(40),tree='3'.repeat(40);
const reviewer='peer',start='new',setupUrl='https://chatgpt.com/local/'+randomUUID();
const error='missing dedicated setup launcher';
const settings={private:true,branch:'main',repository:'Amitdvl/agent-os'};
const discovery=rev=>({revision:rev,tree,checkout:{revision:rev,tree,clean:true,detached:true},
  main:{...settings,revision:rev},ci:{revision:rev,conclusion:'success',ownerVerified:true,workflowVerified:true,
    receipt:'ci',jobs:['windows','macos'].map(platform=>({platform,conclusion:'success'}))},
  review:{revision:rev,tree,decision:'ACCEPT',independent:true,reviewer,receipt:'receipt'},
  reviewSha256:sha('review'),start,startHash:sha(start),previousStartHash:sha('prior')});

// Generate real initial journal generations. Only disposable adapter responses stand in for hosts.
async function fixture(t){
  // Match the driver's native path expansion before deriving proofs, including Windows 8.3 TEMP aliases.
  const root=await realpath(mkdtempSync(join(tmpdir(),'first-inspect-')));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const dir=name=>{const p=join(root,name);mkdirSync(p);return p;};
  const state=dir('state'),bridge=dir('bridge'),reviews=dir('reviews');
  const cfg={...settings,settings,operator:'owner',reviewer,sourceConfig:'config',setupUrl,previousVersion:'v1',
    previousRevision:'0'.repeat(40),previousStartHash:sha('prior'),settingsHash:sha('settings'),
    stateDirectory:state,reviewDirectory:reviews,stopPath:join(state,'STOP'),bridge,
    packageManifest:join(bridge,'assets.json'),publisherBuildId:sha('old'),packageManifestSha256:sha('old assets')};
  const calls=[],at=name=>join(state,name);
  const adapters={discover:async()=>discovery(old),inspect:async()=>{throw Error('Browser operation pending: '+error);},
    sshStage:async()=>{},applyStart:async()=>{},snapshot:async()=>{},verifyFresh:async()=>{},retireFresh:async()=>{}};
  const failure=await runLifecycle(cfg,adapters);
  assert.equal(failure.status,'pending');
  const nonce=failure.nonce, attempt=join(state,'attempts',nonce), proofs={};
  function bind(key,path){proofs[key]={path,sha256:sha(readFileSync(path))};}
  function put(key,path,value){save(path,value);bind(key,path);}
  for(const name of readdirSync(attempt))bind(name,join(attempt,name));
  bind('journal',at('journal.json'));
  put('config',join(root,'old.json'),cfg);
  for(const k of ['source','custody','baseline'])put(k,join(root,k),k);
  const consumed='consumed-123-456.json',expiry=Date.now()-60000;
  const request={operation:'inspect',id:job,expiry,plan:{revision:old,tree,task:setupUrl,expiry,
    previousHash:cfg.previousStartHash,settingsHash:cfg.settingsHash,hash:sha(start)}};
  put('consumed',join(bridge,consumed),request);
  const leaf=(suffix,value)=>put(suffix,join(bridge,job+'.'+suffix),value);
  leaf('spent',sha(json(request)));
  leaf('revoked.json',{id:job,operation:'inspect',reason:'Browser operation pending: '+error});
  leaf('result',{type:'result',id:job,ok:false,pending:true,error});
  const reviewFile=join(reviews,'original.json');save(reviewFile,'review');
  leaf('admission.json',{id:job,decision:'GO',planSha256:sha(json(request)),revision:old,tree,reviewFile,
    reviewSha256:sha('review'),expires:expiry,stateDirectory:state,stopPath:cfg.stopPath,setupUrl,sourceConfig:cfg.sourceConfig,
    ownerLock:{path:at('writer.lock'),pid:2147483647,nonce:randomUUID()},buildId:cfg.publisherBuildId,
    packageManifestSha256:cfg.packageManifestSha256});
  const archive=join(root,'original.gz');
  save(archive,'disposable archive');
  const leaves=['journal','config','result','admission.json','spent',...readdirSync(attempt),'consumed'];
  put('failedReview',join(root,'failedReview'),{decision:'RECEIVED_FAILED_OCCURRENCE',independent:true,
    reviewer,revision:old,nonce,job,files:leaves.map(name=>proofs[name]),archive:{path:archive,sha256:sha('disposable archive')}});
  cfg.publisherBuildId=sha('corrected');
  cfg.toolReviewFile=join(root,'installer.json');
  put('installer',cfg.toolReviewFile,{decision:'ACCEPT',independent:true,reviewer,revision,tree,
    planDigest:sha('plan'),receipt:'installer',schedule:false});
  mkdirSync(join(bridge,'extension'));
  const paths=['native.mjs','stop-policy.mjs','retirement.mjs','binding.json','extension/manifest.json','extension/target.js',
    'extension/browser-worker.js','extension/browser-content.js','extension/setup.js','extension/primary.js'];
  const assets=paths.map(path=>{
    const body=path==='binding.json'?json({buildId:cfg.publisherBuildId,stateDirectory:state,stopPath:cfg.stopPath,
      reviewer,task:setupUrl,sourceConfig:cfg.sourceConfig}):path;
    save(join(bridge,path),body);return {path,sha256:sha(body)};
  });
  save(cfg.packageManifest,{schemaVersion:1,buildId:cfg.publisherBuildId,assets});
  cfg.packageManifestSha256=sha(readFileSync(cfg.packageManifest));
  const approval={decision:'RECOVER_PREFLIGHT',independent:true,reviewer,receipt:'independent',nonce,job,consumed,
    expires:Date.now()+60000,terminal:true,noClick:true,noDependents:true,noScheduler:true,baselineCurrent:true,
    configHash:sha(json(cfg)),revision,tree,startHash:sha(start),reviewSha256:sha('review'),proofs};
  const issue=()=>{save(join(reviews,nonce+'.preflight.json'),approval);return sha(json(approval));};
  adapters.discover=async()=>{calls.push('discover');return discovery(revision);};
  adapters.inspect=async(_,control)=>{
    const current=get(at('journal.json'));
    assert.equal(current.nonce,control.attemptNonce);
    assert.equal(get(current.recovery.path).nonce,current.nonce);
    calls.push('inspect');
    throw Error('deliberately stop after first new admission');
  };
  return {state,cfg,approval,issue,adapters,at,calls,attempt,proofs,bind};
}

test('only explicit recovery links a single fresh inspect and leaves original generations intact',async t=>{
  const f=await fixture(t),{cfg,adapters,calls,issue,at,proofs}=f;
  const approval=issue();
  assert.equal((await runLifecycle(cfg,adapters)).status,'pending');
  assert.deepEqual(calls,[]);
  const result=await runLifecycle(cfg,adapters,approval);
  assert.deepEqual(calls,['discover','inspect'],result.reason);
  const next=get(at('journal.json'));
  assert.equal(next.status,'pending');
  assert.notEqual(next.nonce,next.predecessor.nonce);
  assert.equal(next.predecessor.sha256,proofs.journal.sha256);
  assert.equal(sha(readFileSync(next.recovery.path)),next.recovery.sha256);
  for(const [key,file] of Object.entries(proofs))if(key!=='journal')assert.equal(sha(readFileSync(file.path)),file.sha256);
  await runLifecycle(cfg,adapters,approval);
  await runLifecycle(cfg,adapters);
  assert.deepEqual(calls,['discover','inspect']);
});

test('first inspect proof and single-use negative controls',async t=>{
  const cases={
    expired:f=>f.approval.expires=1,wrongReviewer:f=>f.approval.reviewer='owner',
    live:f=>f.approval.terminal=false,unknown:f=>delete f.approval.noDependents,
    scope:f=>f.cfg.sourceConfig='changed',setup:f=>f.cfg.setupUrl='https://chatgpt.com/local/'+randomUUID(),
    settings:f=>f.cfg.settings.extra=true,release:f=>f.approval.tree=old,
    version:f=>f.cfg.previousVersion='other',STOP:f=>save(f.cfg.stopPath,'stop'),
    otherJob:f=>save(join(f.cfg.bridge,'job.json'),'queued'),
    outstanding:f=>save(join(f.cfg.bridge,'other.admission.json'),'active'),
    later:f=>save(join(f.attempt,'0002-snapshot.json'),'later'),
    torn:f=>save(f.at('recovery-'+f.approval.nonce+'.json'),'{'),
    asset:f=>save(join(f.cfg.bridge,'native.mjs'),'changed'),
    missing:f=>rmSync(f.proofs['revoked.json'].path),
    lockLoss:f=>f.adapters.discover=async()=>{save(f.at('writer.lock'),{nonce:randomUUID()});return discovery(revision);},
    afterDiscovery:f=>f.adapters.discover=async()=>{save(f.cfg.stopPath,'stop');return discovery(revision);},
    driftDuringDiscovery:f=>f.adapters.discover=async()=>{save(f.proofs.spent.path,'changed');return discovery(revision);},
    snapshot:f=>{const j=get(f.at('journal.json'));j.snapshotAttempted=true;save(f.at('journal.json'),j);},
    laterPhase:f=>{const j=get(f.at('journal.json'));j.phase='snapshot-pending';save(f.at('journal.json'),j);},
    arbitrary:f=>{const j=get(f.at('journal.json'));j.failure.message='unrelated';save(f.at('journal.json'),j);},
    oldPid:f=>{const k='admission.json',p=f.proofs[k].path,a=get(p);a.ownerLock.pid=process.pid;save(p,a);f.bind(k,p);}
  };
  for(const key of ['source','custody','journal','0000-discover.json','0001-failure.json','journal-000002.json',
    'consumed','result','spent','admission.json','revoked.json'])cases['drift '+key]=f=>save(f.proofs[key].path,'{}');
  for(const [name,alter] of Object.entries(cases))await t.test(name,async t=>{
    const f=await fixture(t);alter(f);
    const original=readFileSync(f.at('journal.json')),prior=readdirSync(f.attempt);
    const outcome=await runLifecycle(f.cfg,f.adapters,f.issue());
    assert.equal(outcome.status,'pending');
    assert.deepEqual(readFileSync(f.at('journal.json')),original);
    assert.deepEqual(readdirSync(f.attempt),prior);
    assert.ok(!f.calls.includes('inspect'));
  });
});

test('concurrent recovery, malformed CLI and repeated approval cannot enter a second adapter',async t=>{
  const f=await fixture(t),approval=f.issue(),discover=f.adapters.discover;
  await assert.rejects(main(['recover-preflight',f.at('unused')]),/Usage/);
  f.adapters.discover=async()=>{
    assert.equal((await runLifecycle(f.cfg,f.adapters,approval)).status,'busy');
    return discover();
  };
  await runLifecycle(f.cfg,f.adapters,approval);
  assert.deepEqual(f.calls,['discover','inspect']);
});

// Kill a disposable child at real persistence boundaries without a production failpoint.
test('abrupt exit never admits another successor',async t=>{
  for(const boundary of ['record-created','record-flushed','generation-flushed','before-rename','after-rename','inspect']){
    await t.test(boundary,async t=>{
      const f=await fixture(t),approval=f.issue();
      const input={boundary,approval,cfg:f.cfg,release:discovery(revision),driver:new URL('./driver.mjs',import.meta.url).href};
      const child=spawnSync(process.execPath,['--input-type=module','-e',`
        import fs from 'node:fs/promises';
        import {syncBuiltinESMExports} from 'node:module';
        const {boundary,approval,cfg,release,driver}=JSON.parse(process.argv[1]);
        const quit=name=>{if(name===boundary)process.exit(73);};
        const {open,rename}=fs;
        fs.open=async(path,...args)=>{
          const h=await open(path,...args);
          const record=path.includes('recovery-')&&path.endsWith('.json');
          if(record)quit('record-created');
          const sync=h.sync.bind(h);
          h.sync=async()=>{
            await sync();
            if(record)quit('record-flushed');
            if(path.endsWith('journal-000001.json'))quit('generation-flushed');
          };
          return h;
        };
        fs.rename=async(...args)=>{quit('before-rename');await rename(...args);quit('after-rename');};
        syncBuiltinESMExports();
        const {runLifecycle}=await import(driver);
        const fail=async()=>{throw Error('unexpected adapter');};
        await runLifecycle(cfg,{discover:async()=>release,inspect:async()=>quit('inspect'),
          sshStage:fail,applyStart:fail,snapshot:fail,verifyFresh:fail,retireFresh:fail},approval);
      `,json(input)],{encoding:'utf8',timeout:15000,windowsHide:true});
      assert.equal(child.status,73,child.stderr);
      const lock=f.at('writer.lock'),before=readFileSync(f.at('journal.json'));
      assert.equal(get(lock).pid,child.pid);
      assert.equal((await runLifecycle(f.cfg,f.adapters,approval)).status,'busy');
      // This is a dead child in this test's scratch root only. Also prove refusal without its lock.
      rmSync(lock);
      const selected=readFileSync(f.at('recovery-'+f.approval.nonce+'.json'));
      for(const digest of [undefined,approval]){
        assert.equal((await runLifecycle(f.cfg,f.adapters,digest)).status,'pending');
        assert.deepEqual(readFileSync(f.at('journal.json')),before);
        assert.deepEqual(readFileSync(f.at('recovery-'+f.approval.nonce+'.json')),selected);
      }
      assert.deepEqual(f.calls,[]);
    });
  }
});

test('disposable successor still traverses the complete normal publication lifecycle',async t=>{
  const {cfg,adapters,issue,at,approval}=await fixture(t);
  let head=cfg.previousRevision,hash=cfg.previousStartHash;
  const taskId=setupUrl.split('/').at(-1),steps=[];
  adapters.inspect=async()=>({ready:true,hash,settings,task:{id:taskId,url:setupUrl,runtimeId:'fixture',
    sourceConfig:cfg.sourceConfig,sourceVersion:'v1',latestVersion:'v1',baseVersion:'v1',revision:head,clean:true}});
  adapters.sshStage=async()=>{steps.push('stage');head=revision;return {revision,clean:true,exitCode:0,receipt:'fixture'};};
  adapters.applyStart=async()=>{steps.push('apply');hash=sha(start);return {applied:true,hash};};
  adapters.snapshot=async plan=>{
    steps.push('snapshot');
    return {published:true,hash,task:{id:taskId},witness:{attemptNonce:plan.nonce,taskId,
      sourceConfig:cfg.sourceConfig,previousVersion:'v1',version:'v2',receipt:'fixture'}};
  };
  adapters.verifyFresh=async plan=>{
    steps.push('fresh');
    return {task:'separate',attemptNonce:plan.nonce,sourceConfig:cfg.sourceConfig,sourceVersion:'v2',latestVersion:'v2',
      revision,clean:true,startHash:hash,receipt:'fixture',arms:8,executionHelp:true,
      trials:Array.from({length:8},(_,i)=>({id:String(i),accepted:true,exitCode:0})),
      pristine:true,primary:true,executionStatus:true,contextHelp:true,checkoutCli:true,connected:true,current:true,
      beforeRevision:revision,afterRevision:revision,beforeClean:true,afterClean:true};
  };
  adapters.retireFresh=async()=>{steps.push('retire');return {status:'closed'};};
  const token=issue();
  const outcome=await runLifecycle(cfg,adapters,token);
  assert.equal(outcome.status,'verified',JSON.stringify(outcome));
  const current=readFileSync(at('journal.json'));
  const j=JSON.parse(current);
  assert.equal(j.predecessor.nonce,approval.nonce);
  assert.equal(get(j.predecessor.path).status,'pending');
  assert.equal(get(j.recovery.path).nonce,j.nonce);
  assert.equal((await runLifecycle(cfg,adapters,token)).status,'pending');
  assert.deepEqual(readFileSync(at('journal.json')),current);
  assert.deepEqual(steps,['stage','apply','snapshot','fresh','retire']);
});

test('changed native or installer proof after the successor discovery stops before admission',async t=>{
  for(const key of ['spent','installer','revoked.json','failedReview']){
    const f=await fixture(t);
    const approval=f.issue();
    f.adapters.recordEvidence=async name=>{
      if(name==='discover')save(f.proofs[key].path,'changed');
    };
    assert.equal((await runLifecycle(f.cfg,f.adapters,approval)).status,'pending');
    const next=get(f.at('journal.json'));
    assert.equal(next.predecessor.nonce,f.approval.nonce);
    assert.equal(get(next.predecessor.path).status,'pending');
    assert.equal((await runLifecycle(f.cfg,f.adapters,approval)).status,'pending');
    assert.deepEqual(f.calls,['discover']);
  }
});
