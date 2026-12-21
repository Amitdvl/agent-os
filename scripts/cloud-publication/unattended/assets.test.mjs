import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm,mkdir,link,unlink,symlink, realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {prepare} from './prepare.mjs';
import {verifyAssets,assetHash} from './assets.mjs';
import {requestBrowser} from './bridge.mjs';
import {enrolledStopPath} from './stop-policy.mjs';
import {randomUUID} from 'node:crypto';

// Prepare actual portable modules in a disposable private bridge without installing anything.
async function fixture(t){
  const root=await realpath(await mkdtemp(join(tmpdir(),'cloud-assets-')));t.after(()=>rm(root,{recursive:true,force:true}));
  const bridge=join(root,'bridge'),existingManifest=join(root,'prior.json');
  await writeFile(existingManifest,JSON.stringify({key:Buffer.from('fixture-key').toString('base64'),name:'Fixture',manifest_version:3}));
  const config={bridge,stateDirectory:root,existingManifest,setupUrl:'https://chatgpt.com/local/11111111-1111-1111-1111-111111111111',
    sourceConfig:'same-config',reviewer:'peer',stopPath:join(root,'STOP'),reviewFile:join(root,'review.json')};
  const prepared=await prepare(config,bridge);Object.assign(config,prepared);
  await writeFile(config.reviewFile,JSON.stringify({decision:'ACCEPT',independent:true,reviewer:'peer',revision:'a'.repeat(40),tree:'b'.repeat(40),receipt:'fixture'}));
  return {root,bridge,config,prepared};
}

test('prepared build and manifest bind exact copied modules, target, primary resource and raw bytes',async t=>{
  const f=await fixture(t),manifest=await verifyAssets(f.config);
  assert.equal(manifest.buildId,f.prepared.publisherBuildId);
  assert.equal(assetHash(await readFile(f.prepared.preparedManifest)),f.prepared.packageManifestSha256);
  const extension=JSON.parse(await readFile(join(f.bridge,'extension/manifest.json')));
  assert.deepEqual(extension.web_accessible_resources[0].resources,['setup.js','primary.js']);
  assert.deepEqual(extension.content_scripts[0].js,['target.js','browser-content.js']);
  assert.match(await readFile(join(f.bridge,'extension/target.js'),'utf8'),new RegExp(f.prepared.publisherBuildId));
  const other=await prepare({...f.config,sourceConfig:'other-config'},join(f.root,'other'));
  assert.notEqual(other.publisherBuildId,f.prepared.publisherBuildId);
});

test('preparation derives one enrolled STOP and refuses mismatched explicit paths and old binding scope',async t=>{
  const f=await fixture(t),without={...f.config};delete without.stopPath;
  const next=await prepare(without,join(f.root,'derived'));
  const binding=JSON.parse(await readFile(join(next.out,'binding.json')));
  assert.equal(binding.stopPath,join(f.root,'STOP'));assert.equal(binding.stateDirectory,f.root);
  await assert.rejects(prepare({...f.config,stopPath:join(f.root,'other-stop')},join(f.root,'wrong')),/STOP differs/);
  assert.throws(()=>enrolledStopPath(f.config,{...binding,stopPath:undefined}),/explicit reviewed migration/);
  assert.throws(()=>enrolledStopPath(f.config,{...binding,stateDirectory:undefined}),/explicit reviewed migration/);
});

test('bridge durably revokes a queued operation on STOP, cancellation and ownership failure',async t=>{
  for(const failure of ['STOP','abort','ownership']){
    const f=await fixture(t),controller=new AbortController();let active=true;
    await writeFile(join(f.root,'writer.lock'),JSON.stringify({nonce:randomUUID(),pid:process.pid}));
    const pending=requestBrowser(f.config,'publish',{revision:'a'.repeat(40),tree:'b'.repeat(40)},
      {signal:controller.signal,assertActive:async()=>{if(!active)throw Error('driver ownership revoked');}});
    // Observe the original queued operation before simulating revocation of its ongoing wait.
    let job;const deadline=Date.now()+5000;
    while(!job){try{job=JSON.parse(await readFile(join(f.bridge,'job.json')));}catch(error){if(error.code!=='ENOENT'||Date.now()>deadline)throw error;await new Promise(resolve=>setTimeout(resolve,10));}}
    if(failure==='STOP')await writeFile(join(f.root,'STOP'),'owner pause');
    if(failure==='abort'){
      controller.abort();
      // The durable marker exists before abort() returns, without waiting for the bridge poll.
      assert.equal(JSON.parse(await readFile(join(f.bridge,job.id+'.revoked.json'))).id,job.id);
    }
    if(failure==='ownership')active=false;
    await assert.rejects(pending);
    const revocation=JSON.parse(await readFile(join(f.bridge,job.id+'.revoked.json')));
    assert.equal(revocation.id,job.id);assert.equal(revocation.operation,'publish');
    assert.deepEqual(JSON.parse(await readFile(join(f.bridge,'job.json'))),job);
    assert.equal(JSON.parse(await readFile(join(f.bridge,job.id+'.admission.json'))).decision,'GO');
  }
});

test('real copied native, extension, binding and optional tunnel drift cannot be admitted',async t=>{
  const f=await fixture(t),plan={revision:'a'.repeat(40),tree:'b'.repeat(40)};
  for(const path of ['native.mjs','extension/browser-worker.js','extension/primary.js','binding.json']){
    const target=join(f.bridge,path),prior=await readFile(target);
    await writeFile(target,path==='binding.json'?JSON.stringify({...JSON.parse(prior),buildId:'f'.repeat(64)}):'mutated copy');
    await assert.rejects(requestBrowser(f.config,'publish',plan),/asset drift/);
    await assert.rejects(readFile(join(f.bridge,'job.json')),{code:'ENOENT'});
    await writeFile(target,prior);
  }
  const tunnelConfig={...f.config,tunnel:{runtimeId:'ccarenv_b64_fixture',packageFamily:'OpenAI.Codex_2p2nqsd0c76g0'},
    knownHostsFile:join(f.root,'known_hosts'),sshAlias:'fixture',sshHostKeyAlias:'fixture-key'};
  const tunnelRoot=join(f.root,'tunnel'),prepared=await prepare(tunnelConfig,tunnelRoot);
  const pinned={...tunnelConfig,...prepared,bridge:tunnelRoot,packageManifest:join(tunnelRoot,'assets.json')};
  await verifyAssets(pinned);
  await writeFile(join(tunnelRoot,'tunnel-proxy.mjs'),'mutated tunnel');
  await assert.rejects(verifyAssets(pinned),/asset drift: tunnel-proxy/);
});

test('rewritten manifest, missing coverage and redirected leaves fail while installed hardlinks pass',async t=>{
  const f=await fixture(t),bytes=await readFile(f.config.packageManifest);
  await writeFile(f.config.packageManifest,Buffer.concat([bytes,Buffer.from('\n')]));
  await assert.rejects(verifyAssets(f.config),/manifest drift/);
  const incomplete=JSON.stringify({...JSON.parse(bytes),assets:JSON.parse(bytes).assets.slice(1)});
  await writeFile(f.config.packageManifest,incomplete);
  await assert.rejects(verifyAssets({...f.config,packageManifestSha256:assetHash(incomplete)}),/coverage/);
  await writeFile(f.config.packageManifest,bytes);
  const target=join(f.bridge,'extension/setup.js'),original=await readFile(target),copy=join(f.root,'hardlink-source.js');
  await writeFile(copy,original);await unlink(target);await link(copy,target);await verifyAssets(f.config);
  await unlink(target);
  try{await symlink(copy,target,'file');}catch(error){if(error.code==='EPERM'){await writeFile(target,original);return;}throw error;}
  await assert.rejects(verifyAssets(f.config),/unsafe publisher asset/);
});

test('canonical task-owned fixture roots preserve explicit redirected state refusal',async t=>{
  const f=await fixture(t);
  assert.equal(await realpath(f.root),f.root);
  const redirected=join(f.root,'intentional-state-alias');
  await symlink(f.root,redirected,process.platform==='win32'?'junction':'dir');
  assert.throws(()=>enrolledStopPath({...f.config,stateDirectory:redirected,stopPath:join(redirected,'STOP')}),/Redirected enrolled stateDirectory/);
});
