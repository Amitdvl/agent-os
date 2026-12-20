import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm,copyFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {prepare} from './prepare.mjs';

const task='https://chatgpt.com/local/11111111-1111-1111-1111-111111111111';

// Every fixture path is exclusively created under the operating system's temporary directory.
async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'cloud-install-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const bridge=join(root,'bridge'),stateDirectory=join(root,'state');
  await mkdir(join(bridge,'extension'),{recursive:true});await mkdir(stateDirectory);
  const existingManifest=join(bridge,'extension','manifest.json');
  await writeFile(existingManifest,JSON.stringify({manifest_version:3,name:'Agent OS Cloud Publisher',key:Buffer.from('existing-public-key').toString('base64'),version:'1.0.0'}));
  await writeFile(join(bridge,'native.mjs'),'original native bytes');
  await writeFile(join(bridge,'binding.json'),'original binding bytes');
  const config={bridge,stateDirectory,existingManifest,setupUrl:task,sourceConfig:'same-private-config',reviewer:'peer',stopPath:join(stateDirectory,'STOP'),toolReviewFile:join(root,'tool-review.json')};
  const configPath=join(root,'config.json');await writeFile(configPath,JSON.stringify(config));
  const out=join(root,'package');await prepare(config,out);
  return {root,bridge,stateDirectory,config,configPath,out};
}

test('prepared extension preserves its existing identity and isolates the same service origin',async t=>{
  const f=await fixture(t),manifest=JSON.parse(await readFile(join(f.out,'extension','manifest.json')));
  assert.equal(manifest.key,JSON.parse(await readFile(f.config.existingManifest)).key);
  assert.deepEqual(manifest.permissions,['nativeMessaging']);
  assert.deepEqual(manifest.host_permissions,['https://chatgpt.com/*']);
  assert.equal(await readFile(join(f.bridge,'native.mjs'),'utf8'),'original native bytes');
  await assert.rejects(prepare({...f.config,setupUrl:'https://other.example/local/task'},join(f.root,'wrong')));
});

test('scheduled preview binds a quiet bootstrap and refuses a mutable or changed source',{
  skip:process.platform!=='win32'?'Windows scheduler and ACL APIs are platform-specific':false
},async t=>{
  const f=await fixture(t),source=join(f.root,'source'),entry=join(source,'scripts','cloud-publication','unattended');
  await mkdir(entry,{recursive:true});
  for(const file of ['install-windows.ps1','scheduler-guard.mjs'])await copyFile(new URL(file,import.meta.url),join(entry,file));
  await writeFile(join(entry,'cli.mjs'),'export async function main(){return {status:"idle"}}\n');
  const git=(...args)=>execFileSync('git',['-c','core.autocrlf=false','-c','commit.gpgsign=false',...args],{cwd:source,encoding:'utf8',windowsHide:true,stdio:['pipe','pipe','pipe']});
  git('init');git('add','.');git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','fixture');git('checkout','--detach');
  // Only the task-discovery cmdlet is mocked; no scheduler registration or invocation can occur in preview.
  const script=join(entry,'install-windows.ps1'),quote=x=>"'"+x.replaceAll("'","''")+"'";
  const command='function Get-ScheduledTask { return $null }; & '+quote(script)+' -Config '+quote(f.configPath)+' -Package '+quote(f.out)+' -Schedule';
  const run=()=>execFileSync('pwsh',['-NoProfile','-NonInteractive','-Command',command],{encoding:'utf8',windowsHide:true,timeout:60000,maxBuffer:4<<20,stdio:['pipe','pipe','pipe']});
  const preview=JSON.parse(run()),scheduled=preview.plan.scheduler;
  assert.equal(scheduled.binding.revision,git('rev-parse','HEAD').trim());
  assert.equal(scheduled.binding.leaves.length,3);
  assert.match(scheduled.arguments,/-WindowStyle Hidden -EncodedCommand /);
  assert.match(scheduled.executable,/powershell\.exe$/i);
  assert.equal(scheduled.binding.tools.node.hash.length,64);
  assert.equal(scheduled.inputHash.length,64);assert.match(scheduled.inputSddl,/D:P/);
  const inputBytes=JSON.stringify(scheduled.binding);
  assert.equal(createHash('sha256').update(inputBytes).digest('hex'),scheduled.inputHash);
  await writeFile(scheduled.input,inputBytes);
  const encoded=scheduled.arguments.split(' -EncodedCommand ')[1];
  const launch=()=>execFileSync(scheduled.executable,['-NoProfile','-NonInteractive','-EncodedCommand',encoded],
    {encoding:'utf8',windowsHide:true,timeout:60000,maxBuffer:2<<20,stdio:['pipe','pipe','pipe']});
  assert.equal(JSON.parse(launch()).status,'idle');
  const originalGuard=await readFile(join(entry,'scheduler-guard.mjs'));
  await writeFile(join(entry,'scheduler-guard.mjs'),'throw Error("unreviewed guard executed")');
  assert.throws(launch,/Scheduler bootstrap drift/);
  await writeFile(join(entry,'scheduler-guard.mjs'),originalGuard);
  await writeFile(join(entry,'cli.mjs'),'throw Error("changed source")');
  assert.throws(run,/clean detached scheduler source required/);
  git('add','.');git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','changed');
  const changed=JSON.parse(run());assert.notEqual(changed.digest,preview.digest);
  git('checkout','-b','mutable');assert.throws(run,/clean detached scheduler source required/);
});

test('Windows installer previews and applies only reviewed hashes in an owned temporary bridge',{
  skip:process.platform!=='win32'?'Windows scheduler and ACL APIs are platform-specific':false
},async t=>{
  const f=await fixture(t),script=fileURLToPath(new URL('install-windows.ps1',import.meta.url));
  const args=['-NoProfile','-NonInteractive','-File',script,'-Config',f.configPath,'-Package',f.out];
  const run=more=>execFileSync('pwsh',args.concat(more),{encoding:'utf8',windowsHide:true,timeout:60000,maxBuffer:2<<20,stdio:['pipe','pipe','pipe']});
  const preview=JSON.parse(run([]));
  assert.equal(preview.plan.schedule,false);
  assert.equal(preview.plan.scheduler,null);
  await writeFile(f.config.toolReviewFile,JSON.stringify({decision:'ACCEPT',independent:true,reviewer:'peer',planDigest:preview.digest}));
  assert.throws(()=>run(['-Apply','-PlanDigest','wrong']));
  assert.equal(await readFile(join(f.bridge,'native.mjs'),'utf8'),'original native bytes');
  const applied=JSON.parse(run(['-Apply','-PlanDigest',preview.digest]));
  assert.equal(applied.ok,true);
  assert.equal(applied.scheduled,false);
  assert.equal(await readFile(join(f.bridge,'native.mjs'),'utf8'),await readFile(join(f.out,'native.mjs'),'utf8'));
  assert.equal(await readFile(join(applied.backup,'native.mjs'),'utf8'),'original native bytes');
  await assert.rejects(readFile(join(f.stateDirectory,'writer.lock')),e=>e.code==='ENOENT');
  const restore=fileURLToPath(new URL('restore-windows.ps1',import.meta.url));
  const restored=JSON.parse(execFileSync('pwsh',['-NoProfile','-NonInteractive','-File',restore,'-Backup',applied.backup,'-PlanDigest',preview.digest,'-Apply'],{encoding:'utf8',windowsHide:true,timeout:60000,stdio:['pipe','pipe','pipe']}));
  assert.equal(restored.ok,true);
  assert.equal(await readFile(join(f.bridge,'native.mjs'),'utf8'),'original native bytes');
  assert.equal(await readFile(join(f.bridge,'binding.json'),'utf8'),'original binding bytes');
});
