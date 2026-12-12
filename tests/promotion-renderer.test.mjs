import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { releaseRenderer } from '../scripts/promotion/runtime.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const windows=process.platform==='win32';
const url='https://github.com/Amitdvl/agent-os/actions/runs/123';

function run(cwd,executable,args) {
  const result=spawnSync(executable,args,{cwd,encoding:'utf8',windowsHide:true,timeout:30000});
  assert.ifError(result.error);
  assert.equal(result.status,0,result.stderr+'\n'+result.stdout);
  return result.stdout.trim();
}
const git=(cwd,...args)=>run(cwd,'git',['-c','user.name=Renderer Fixture',
  '-c','user.email=renderer@example.invalid','-c','commit.gpgsign=false','-c','core.autocrlf=false',...args]);
const cli=(cwd,script,args)=>JSON.parse(run(cwd,process.execPath,[script,...args]));

test('proven native releases use candidate renderer and fingerprint; legacy keeps supervisor and recovery',async t=>{
  const directory=await mkdtemp(join(await realpath(tmpdir()),'promotion-renderer-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const supervisor=join(directory,'supervisor'),checkout=join(directory,'candidate'),home=join(directory,'home');
  git(directory,'clone','--quiet','--no-hardlinks',root,supervisor);
  git(supervisor,'checkout','--quiet','--detach');
  git(directory,'clone','--quiet','--no-hardlinks',supervisor,checkout);
  const script=join(checkout,'bootstrap','cli.mjs');
  const before=await readFile(script,'utf8');
  const needle='const block = await renderInstructionBlock(context, views);';
  assert.ok(before.includes(needle));
  await writeFile(script,before.replace(needle,
    'const block = (await renderInstructionBlock(context, views)).replace("Core Agent Policy", "Candidate renderer sentinel");'));
  git(checkout,'add','bootstrap/cli.mjs');
  git(checkout,'commit','--quiet','-m','Candidate renderer fixture');
  const revision=git(checkout,'rev-parse','HEAD');
  git(checkout,'checkout','--quiet','--detach',revision);
  const candidate={checkout,revision};
  const selection=windows?['--host-contract','manifest/host-contracts/windows-suite.json']
    :['--profile','guided-portable','--safe'];
  const invoke=(cwd,...args)=>cli(cwd,'bootstrap/cli.mjs',[...args,'--home',home,'--json']);
  invoke(supervisor,'setup',...selection,'--hosts','codex','--apply');
  const instructions=join(home,'.codex','AGENTS.md');
  const original=await readFile(instructions,'utf8');
  const ledger=await readFile(join(home,'.agent-os','state.json'));

  // Execute the real renderer against a disposable home, without runtime error
  // logging or any other access to the owner's promotion directory.
  let executions=0;
  const execute=(cwd,path,args)=>{executions++;return cli(cwd,path,args);};
  const native=releaseRenderer('verified-main',supervisor,execute);
  const legacy=releaseRenderer(undefined,supervisor,execute);
  const flags=['--home',home];
  assert.throws(()=>native.release(candidate,url,...flags),/proof required/);
  assert.equal(executions,0);
  native.acceptProof(candidate,{url});
  assert.throws(()=>native.release({...candidate,revision:'f'.repeat(40)},url,...flags),/proof required/);
  assert.throws(()=>native.release(candidate,url+'4',...flags),/proof required/);
  assert.equal(executions,0);
  const provenSource=await readFile(script,'utf8');
  await writeFile(script,provenSource+'\n// Unproven local change\n');
  assert.throws(()=>native.release(candidate,url,...flags),/unverified checkout/);
  assert.equal(executions,0,'a dirty candidate must not run');
  await writeFile(script,provenSource);

  const oldPlan=legacy.release(candidate,url,...flags);
  const plan=native.release(candidate,url,...flags);
  assert.equal(oldPlan.operations.find(item=>item.id==='codex:instructions').status,'unchanged');
  assert.equal(plan.operations.find(item=>item.id==='codex:instructions').status,'update');
  assert.equal(await readFile(instructions,'utf8'),original,'preview preserves live bytes');
  if (windows) assert.notEqual(plan.hostContract.digest,oldPlan.hostContract.digest);

  const id=randomUUID();
  const result=native.release(candidate,url,...flags,'--transaction-id',id,'--plan-digest',plan.planDigest,'--apply');
  assert.equal(result.verified,true);
  assert.match(await readFile(instructions,'utf8'),/Candidate renderer sentinel/);
  const doctor=invoke(checkout,'doctor');
  assert.equal(doctor.ok,true,JSON.stringify(doctor));
  assert.ok(native.release(candidate,url,...flags).operations.every(item=>item.status==='unchanged'));

  // Recovery is deliberately run by the supervisor, after removing the
  // candidate altogether. It must restore the exact previous renderer ledger.
  await rm(checkout,{recursive:true,force:true});
  assert.equal(invoke(supervisor,'recover-release','--receipt',id+'.json','--apply').status,'rolled-back');
  assert.equal(await readFile(instructions,'utf8'),original);
  assert.deepEqual(await readFile(join(home,'.agent-os','state.json')),ledger);
});
