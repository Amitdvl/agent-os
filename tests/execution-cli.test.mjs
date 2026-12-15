import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../bootstrap/cli.mjs',import.meta.url));
function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(),'execution-'));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const env = {...process.env, HOME:cwd, USERPROFILE:cwd, CODEX_THREAD_ID:'one'};
  function run(args, input, code=0) {
    const r = spawnSync(process.execPath,[cli,'execution',...args.split(' ')],{
      cwd,env,input:JSON.stringify(input),encoding:'utf8',windowsHide:true});
    assert.equal(r.status,code,r.stderr+r.stdout);
    return code===1 ? r.stderr : JSON.parse(r.stdout);
  }
  const hook = (event,extra={}) => run('hook',{session_id:'one',hook_event_name:event,...extra});
  const contract = {tier:'managed',request:'Deliver X',owner:'lead',requirements:[{id:'r',outcome:'X works'}],
    tasks:[{id:'a',title:'Build',requires:['r'],deps:[],owner:'lead'},
      {id:'b',title:'Test',requires:['r'],deps:['a'],owner:'tester'}]};
  return {run,hook,cwd,contract};
}

test('CLI and hooks isolate sessions, respect interrupts, limit loops and recover', t=>{
  const {run,hook,contract} = fixture(t);
  assert.deepEqual(hook('Stop'),{});
  run('create --input -',contract);
  assert.match(run('create --input -',contract,1),/current objective/);
  assert.deepEqual(hook('Stop',{session_id:'two'}),{});
  assert.deepEqual(hook('Stop',{agent_id:'child'}),{});
  assert.match(hook('SessionStart').hookSpecificOutput.additionalContext,/execution next/);
  assert.equal(hook('Stop').decision,'block');
  assert.equal(hook('Stop').decision,'block');
  assert.ok(hook('Stop').systemMessage);
  hook('Interrupt');
  assert.deepEqual(hook('Stop'),{});
  assert.equal(run('status').status,'paused');
  run('record --version 4 --input -',{type:'resume'});
  assert.equal(run('finish --version 5',undefined,2).complete,false);
  assert.match(run('record --version 1 --input -',{type:'start',id:'a'},1),/stale/);
  assert.equal(hook('Stop').decision,'block');
  run('cancel --version 6 --input -',{reason:'User cancelled'});
  assert.deepEqual(hook('Stop'),{});
  assert.equal(run('list').length,0);
  assert.equal(run('create --input -',contract).version,8);
});

test('actual evidence freshness reopens consumers and prevents premature delivery', t=>{
  const {run,hook,cwd,contract}=fixture(t);
  writeFileSync(join(cwd,'file'),'initial');
  run('create --input -',contract);
  const verify=(id,exitCode=0)=>({type:'verify',id,files:['file'],summary:'passed',exitCode});
  assert.match(run('record --version 1 --input -',verify('a',1),1),/successful/);
  run('record --version 1 --input -',verify('a'));
  run('record --version 2 --input -',verify('b'));
  assert.equal(run('status').complete,true);
  writeFileSync(join(cwd,'file'),'replacement');
  assert.deepEqual(run('next').ready,['a']);
  assert.equal(run('finish --version 3',undefined,2).complete,false);
  assert.equal(hook('Stop').decision,'block');
  const page=run('dashboard');
  assert.equal(page.open,1);
  assert.match(readFileSync(page.path,'utf8'),/Deliver X/);
  run('record --version 4 --input -',verify('a'));
  run('record --version 5 --input -',verify('b'));
  assert.equal(run('finish --version 6').closed,'verified');
  assert.deepEqual(hook('Stop'),{});
  assert.equal(run('history').length,7);
});

test('installer previews, rejects a stale plan and preserves foreign hook definitions',t=>{
  const {run,cwd}=fixture(t);
  mkdirSync(join(cwd,'.local','bin'),{recursive:true});
  mkdirSync(join(cwd,'.codex'));
  const path=join(cwd,'.codex','hooks.json');
  writeFileSync(join(cwd,'.local','bin',process.platform==='win32'?'agent-os.cmd':'agent-os'),'');
  if (!/^[a-zA-Z0-9_./:\\\-]+$/.test(cwd)) {
    assert.match(run('install-hooks',undefined,1),/shell-safe/);
    return;
  }
  const {plan}=run('install-hooks');
  assert.match(run('install-hooks --apply bad',undefined,1),/mismatch/);
  assert.equal(run('install-hooks --apply '+plan).configured,true);
  assert.equal(run('install-hooks').configured,true);
  const installed=JSON.parse(readFileSync(path,'utf8'));
  assert.ok(installed.hooks.UserPromptSubmit);
  delete installed.hooks.UserPromptSubmit;
  writeFileSync(path,JSON.stringify(installed,null,2)+'\n');
  const upgrade=run('install-hooks');
  assert.notEqual(upgrade.plan,plan);
  assert.match(run('install-hooks --apply '+plan,undefined,1),/mismatch/);
  assert.equal(run('install-hooks --apply '+upgrade.plan).configured,true);
  assert.ok(JSON.parse(readFileSync(path,'utf8')).hooks.UserPromptSubmit);
  writeFileSync(path,'{}');
  assert.match(run('install-hooks',undefined,1),/preserved/);
  assert.equal(readFileSync(path,'utf8'),'{}');
});

test('project acceptance and its original dependencies stay fresh through finish',t=>{
  const {run,contract,cwd}=fixture(t);
  const env = {...process.env, HOME:cwd, USERPROFILE:cwd};
  const path = join(cwd,'evidence');
  const context = (...args)=>{
    const r=spawnSync(process.execPath,[cli,'context',...args],{cwd,env,encoding:'utf8',windowsHide:true});
    assert.equal(r.status,0,r.stdout+r.stderr);
    return JSON.parse(r.stdout);
  };
  const source = join(cwd,'source');
  writeFileSync(source,'v1');
  const argv=[process.execPath,'-e','process.exit(0)'];
  const capture=context('capture','--store',path,'--scope','example','--input','source','--',...argv);
  const manifest=join(cwd,'manifest.json');
  writeFileSync(manifest,JSON.stringify({scope:'example',cwd,
    gates:[{id:'gate',kind:'process',receipt:capture.id,expected:{cwd,argv,inputs:['source']}}],
    coverage:{required:['r'],covered:[{id:'r',gate:'gate'}]}}));
  const acceptance=context('accept','--store',path,'--manifest',manifest);
  contract.tasks=[{...contract.tasks[0],gate:'example'}];
  run('create --input -',contract);
  const verify={type:'verify',id:'a',summary:'scope accepted',exitCode:0,files:[source]};
  assert.match(run('record --version 1 --input -',verify,1),/acceptance receipt/);
  verify.files=[acceptance.evidence];
  assert.equal(run('record --version 1 --input -',verify).complete,true);
  writeFileSync(source,'v2');
  assert.equal(run('finish --version 2',undefined,2).complete,false);
});

test('cycling through the same failure cannot reset the continuation allowance',t=>{
  const {run,hook,contract}=fixture(t);
  let {version}=run('create --input -',contract);
  for (let round=0;round<3;round++) {
    for (const event of [{type:'start',id:'a'},{type:'reopen',id:'a',reason:'unchanged failure'}]) {
      version=run('record --version '+version+' --input -',event).version;
    }
    const result=hook('Stop');
    if (round<2) {
      assert.equal(result.decision,'block');
      version++;
    } else assert.ok(result.systemMessage);
  }
  assert.equal(run('status').complete,false);
});

test('registration checks each turn, including a missed prompt and previously closed work',t=>{
  const {run,hook,contract,cwd}=fixture(t);
  const prompt={turn_id:'initial',prompt:'private fixture'};
  const first=hook('UserPromptSubmit',prompt).hookSpecificOutput.additionalContext;
  assert.doesNotMatch(first,/private fixture/);
  const ticket=first.match(/--ticket ([a-f0-9]{64})/)[1];
  assert.equal(hook('Stop',prompt).decision,'block');
  assert.match(run('direct --session other --ticket '+ticket,undefined,1),/gap/);
  assert.equal(run('direct --ticket '+ticket).kind,'direct');
  assert.deepEqual(hook('Stop',prompt),{});
  assert.deepEqual(hook('UserPromptSubmit',{...prompt,agent_id:'sub'}),{});
  const turn={turn_id:'work'};
  const context=hook('UserPromptSubmit',turn).hookSpecificOutput.additionalContext;
  const current=context.match(/--ticket ([a-f0-9]{64})/)[1];
  assert.equal(hook('Stop',turn).decision,'block');
  run('create --input -',contract);
  assert.match(run('direct --ticket '+current,undefined,1),/gap/);
  writeFileSync(join(cwd,'proof'),'ok');
  for (const [i,id] of ['a','b'].entries())
    run('record --version '+(i+1)+' --input -',{type:'verify',id,summary:'ok',exitCode:0,files:['proof']});
  assert.match(hook('Stop',turn).reason,/finish/);
  run('finish --version 4');
  assert.deepEqual(hook('Stop',turn),{});
  const later={turn_id:'later'};
  hook('UserPromptSubmit',later);
  assert.equal(hook('Stop',later).decision,'block');
  hook('UserPromptSubmit',later);
  assert.equal(hook('Stop',later).decision,'block');
  assert.ok(hook('Stop',later).systemMessage);
  const missed={turn_id:'missed'};
  assert.equal(hook('Stop',missed).decision,'block');
  hook('Interrupt',missed);
  assert.deepEqual(hook('Stop',missed),{});
});
