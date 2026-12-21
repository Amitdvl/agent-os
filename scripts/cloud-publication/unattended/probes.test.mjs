import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {gzipSync,gunzipSync} from 'node:zlib';
import {readFileSync,mkdtempSync,mkdirSync,writeFileSync,rmSync,existsSync, realpathSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {buildProbe, validateProbe, buildFreshVerification, buildFreshCommand, parseFreshCommandOutput, validateFresh} from './probes.mjs';

const nonce = '12345678-1234-1234-1234-123456789abc';
const task = '11111111-2222-3333-4444-555555555555';
const sha = value => createHash('sha256').update(value).digest('hex');
const version = suffix => 'a'.repeat(64) + '~cecfgver_' + suffix;
const plan = {nonce,sourceConfig:'a'.repeat(64) + '~cecfg_bbbbbbbb',previousVersion:version('cccccccc'),
  revision:'d'.repeat(40),previousRevision:'e'.repeat(40),startHash:sha('new Start'),previousStartHash:sha('old Start'),
  settings:{private:true,repository:'Amitdvl/agent-os',branch:'main',description:'',install:'',ssh:true},
  draftSettings:{name:'agent-os',network_policy:{type:'unrestricted'},pending_runtime_requirements:[],
    repositories:[{depth:null,mount_path:'agent-os',ref:'main',repository_id:'github-fixture'}],runtime_requirements:[],secrets:[]},
  task:{id:'99999999-2222-3333-4444-555555555555'}};
const originalStatus = currentVersion => ({environment_id:'ccarenv_fixtureRuntime',source_config_id:plan.sourceConfig,
  source_config_version_id:currentVersion,latest_published_config_version_id:currentVersion,
  spec_revision:'1',observed_spec_revision:'1',observations_current:true,connectivity:'connected',
  desired_phase:'running',observed_phase:'running',failure:null,network_policy:{mode:'unrestricted',state:'enforced'},
  repository_access:'default',runtime_variables:[],secrets:[],outbound_identities:[],portals:[{port:22,protocol:'ssh'}],
  capabilities:[{remote_desktop:{enabled:true,state:'unknown'}}]});

// Use a complete well-framed public OpenSSH key, independently hashing its blob.
function publicKey() {
  const string = value => {
    const bytes = Buffer.from(value); const size = Buffer.alloc(4); size.writeUInt32BE(bytes.length); return Buffer.concat([size,bytes]);
  };
  const blob = Buffer.concat([string('ssh-ed25519'),string(Buffer.alloc(32,7))]);
  return {username:'agent',port:22,publicKey:'ssh-ed25519 ' + blob.toString('base64') + ' fixture',
    fingerprint:'SHA256:' + createHash('sha256').update(blob).digest('base64').replace(/=+$/,'')};
}

function probe() {
  return {nonce,kind:'probe',status:originalStatus(plan.previousVersion),
    draft:{draft_id:'fixture-draft',revision:2,base_version_id:plan.previousVersion,
      start_skill:'old Start\n',install_script:'',...structuredClone(plan.draftSettings)},
    source:{revision:plan.previousRevision,branch:'work',origin:'https://github.com/Amitdvl/agent-os.git',porcelain:''},ssh:publicKey()};
}

// Generate the measured report with the existing production trials entry point.
// Git/primary receipts below are explicit fixtures; this is not Cloud evidence.
const actualTrials = spawnSync(process.execPath,['bootstrap/cli.mjs','context','trials'],
  {cwd:new URL('../../../',import.meta.url),encoding:'utf8',timeout:30000,windowsHide:true});
assert.equal(actualTrials.status,0,actualTrials.stderr);
assert.equal(actualTrials.stderr,'');
const actualHelp = spawnSync(process.execPath,['bootstrap/cli.mjs','execution','help'],
  {cwd:new URL('../../../',import.meta.url),encoding:'utf8',timeout:10000,windowsHide:true});
assert.equal(actualHelp.status,0,actualHelp.stderr);

function fixtures() {
  const files = {};
  const record = (name, stdout) => {
    files[name + '.stdout'] = stdout; files[name + '.stderr'] = ''; files[name + '.exit'] = '0\n';
  };
  for (const phase of ['untouched','runtime/before','runtime/after']) {
    record(phase + '.head',plan.revision + '\n'); record(phase + '.branch','work\n');
    record(phase + '.origin','https://github.com/Amitdvl/agent-os.git\n'); record(phase + '.status','');
    if (phase !== 'untouched') record(phase + '.root','/workspace/agent-os\n');
  }
  files['runtime/nonce'] = nonce + '\n'; files['runtime/runner.exit'] = '0\n';
  files['runtime/helper.sha256'] = sha(readFileSync(new URL('./verify-runtime.sh',import.meta.url),'utf8').replace(/\r/g,'')) + '\n';
  record('helper','/tmp/agent-os-runtime.Fixture01\n'); record('runtime/restoration','/tmp/agent-os-fresh.Fixture02\n');
  record('runtime/resolve','/workspace/agent-os/bin/agent-os\n');
  record('runtime/execution-help',actualHelp.stdout); record('runtime/execution-status','{"status":"untracked"}\n');
  record('runtime/trial-acceptance','');
  const session='cloud-fresh-verification-'+nonce;
  files['runtime/execution-session']=session+'\n';
  for (const [name, command] of Object.entries({resolve:'command -v agent-os ',
    'execution-help':'agent-os execution help --session '+session+' ','execution-status':'agent-os execution status --session '+session+' '})) files['runtime/' + name + '.command'] = command + '\n';
  for(const step of ['create','start','next','verify','next-complete','finish','final-status']){
    record('runtime/execution-'+step,JSON.stringify({id:'local-functional-contract',owner:'fresh-verifier',tier:'tracked',
      complete:['verify','next-complete','finish','final-status'].includes(step),
      closed:['finish','final-status'].includes(step)?'verified':null})+'\n');
  }
  files['runtime/execution-contract.json']=JSON.stringify({tier:'tracked',owner:'fresh-verifier',
    requirements:[{id:'local',outcome:'Local functional verification only'}],
    tasks:[{id:'functional',requires:['local']}]});
  for (const phase of ['before','after']) {
    record('capture/' + phase + '.head',plan.revision + '\n');
    record('capture/' + phase + '.origin','https://github.com/Amitdvl/agent-os.git\n'); record('capture/' + phase + '.status','');
  }
  record('capture/resolve','/workspace/agent-os/bin/agent-os\n'); record('capture/node',process.version + '\n');
  record('capture/help','fixture context help\n'); record('capture/trials',actualTrials.stdout);
  const primary = originalStatus(version('ffffffff'));
  files['environment_status.json'] = JSON.stringify({structuredContent:primary});
  files['after.environment_status.json'] = JSON.stringify({structuredContent:primary});
  const artifact = {nonce,task,startText:'new Start\n',startHash:plan.startHash,applyDisabled:true,
    repository:'Amitdvl/agent-os',footer:'Started from agent-os'};
  artifact.native=nativeFixture(payload(files),primary);
  return {files,artifact};
}

function payload(files, bytes) {
  bytes ??= Buffer.from(JSON.stringify(Object.fromEntries(Object.entries(files).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0))));
  const gzip = gzipSync(bytes,{level:9,mtime:0});
  return {nonce,kind:'fresh',task,archiveBase64:gzip.toString('base64'),archiveSha256:sha(gzip)};
}

// These are explicitly synthetic UI records for validation tests, never live Cloud evidence.
function nativeFixture(p,before,after=before,usedPlan=plan){
  const turnId='aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const record=(kind,index)=>{
    const callId='exec-00000000-0000-0000-0000-'+String(index).padStart(12,'0');
    return {kind,taskId:task,turnId,callId,groupCallIds:[callId],
      groupKey:'activity-agent-activity-group:'+JSON.stringify([task,turnId,callId])};
  };
  const status=(value,index)=>{
    const result={type:'success',structuredContent:value,content:[{type:'text',text:JSON.stringify(value)}],
      raw:{structuredContent:value,content:[{type:'text',text:JSON.stringify(value)}]}};
    const item=record('status',index);
    const envelope={callId:item.callId,invocation:{server:'codex_apps',tool:'cloud_environment.environment_status',arguments:{}},durationMs:1,result};
    return {...item,envelope,rawText:JSON.stringify(envelope)};
  };
  const envelope={nonce,archiveBase64:p.archiveBase64,archiveSha256:p.archiveSha256,runnerExit:0};
  const output='BEGIN_AGENT_OS_ARCHIVE_'+nonce+'\n'+JSON.stringify(envelope)+'\nEND_AGENT_OS_ARCHIVE_'+nonce+'\n';
  return {taskId:task,turnId,expected:{status:2,commands:1},records:[status(before,1),
    {...record('commands',2),command:buildFreshCommand(usedPlan,nonce),output,success:true},status(after,3)]};
}

test('fixed prompts bind nonce and expected assertions while embedding helper outside checkout', () => {
  const prompt = buildProbe(plan,nonce);
  assert.ok(prompt.includes('BEGIN_AGENT_OS_' + nonce));
  assert.ok(prompt.includes('never replace observations with expected values'));
  assert.ok(prompt.includes('Do not rename fields'));
  assert.ok(prompt.includes('draftSettings'));
  assert.ok(!prompt.includes('"draft":{"id"'));
  assert.ok(prompt.includes('/run/codex-ssh/host_key.pub'));
  const fresh = buildFreshVerification(plan,nonce);
  assert.ok(fresh.includes(readFileSync(new URL('./verify-runtime.sh',import.meta.url),'utf8').replace(/\r/g,'')));
  assert.ok(fresh.includes('bash --noprofile --norc "$PRIVATE_HELPER" ' + plan.revision));
  assert.ok(fresh.includes('Do not fetch'));
  assert.ok(fresh.includes('mtime=0'));
  const reply=fresh.split('END_EXACT_NATIVE_COMMAND\n')[1];
  assert.ok(reply.includes('Return ONLY'));
  assert.ok(reply.includes('Do not copy the archive, Base64, hash or command output'));
  assert.ok(!reply.includes('"archiveBase64"'));
  assert.ok(!reply.includes('"archiveSha256"'));
});

test('probe and fresh completion markers need no model-discovered task ID or extra metadata tools',()=>{
  for(const [kind,prompt] of [['probe',buildProbe(plan,nonce)],['fresh',buildFreshVerification(plan,nonce)]]) {
    const tail=prompt.split('END_EXACT_NATIVE_COMMAND')[1];
    assert(tail.includes(JSON.stringify({nonce,kind})));
    assert(!tail.includes('THIS actual task ID'));
    assert(tail.includes('Do not call Codex Tasks metadata, task-discovery tools or Question'));
    assert(tail.includes('you do not need it'));
  }
});

test('fresh validator binds an unknown-to-model task from the authenticated UI and original native records',async()=>{
  const f=fixtures(),marker=payload(f.files);delete marker.task;
  const accepted=await validateFresh(marker,plan,f.artifact);
  assert.equal(accepted.task,f.artifact.task);
  assert.equal(Object.hasOwn(marker,'task'),false);
  for(const defect of ['ui-task','native-task','native-turn','legacy-task']) {
    const current=structuredClone(f.artifact),metadata={...marker};
    if(defect==='ui-task')current.task='22222222-2222-3333-4444-555555555555';
    if(defect==='native-task')current.native.taskId='22222222-2222-3333-4444-555555555555';
    if(defect==='native-turn')current.native.turnId='22222222-2222-3333-4444-555555555555';
    if(defect==='legacy-task')metadata.task='22222222-2222-3333-4444-555555555555';
    await assert.rejects(validateFresh(metadata,plan,current),/authenticated UI task|native command\/status activity|attribution mismatch/,defect);
  }
});

test('compact probe prompt keeps primary assertions and exact-command contract with less source text',()=>{
  const embedded=buildProbe(plan,nonce),compact=buildProbe({...plan,probeHelperInSource:true},nonce);
  assert(compact.length<embedded.length);
  for(const text of ['Expected assertions only','environment_status','setup draft reader','BEGIN_EXACT_NATIVE_COMMAND',
    'BEGIN_AGENT_OS_'+nonce,'execution status first','Do not copy full status'])assert(compact.includes(text),text);
  assert(compact.includes('run-probe.mjs'));
});

test('source-carried helper reduces prompt bytes while requiring exact bytes before copying', () => {
  const embedded = buildFreshVerification(plan,nonce);
  const compact = buildFreshVerification({...plan,helperInSource:true},nonce);
  const helper = readFileSync(new URL('./verify-runtime.sh',import.meta.url),'utf8').replace(/\r/g,'');
  assert.ok(Buffer.byteLength(embedded)-Buffer.byteLength(compact)>2000);
  assert.ok(compact.includes(sha(helper)));
  assert.ok(compact.includes('sha256sum -c - >/dev/null || exit 1\ncp '));
  assert.ok(!compact.includes(helper));
  assert.ok(compact.includes('untouched HEAD/origin/work/clean status'));
  assert.ok(compact.includes('Do not fetch'));
});

test('fresh acceptance requires exact UI-collected command/output/status even when assistant payload matches',async()=>{
  for(const mutate of [a=>{delete a.native;},a=>{a.native.records[1].command+='\necho extra';},
    a=>{a.native.records[1].output=a.native.records[1].output.replace('BEGIN_AGENT_OS_ARCHIVE_','BEGIN_OTHER_');},
    a=>{a.native.records[1].success=false;},a=>{a.native.records[1].taskId='other';},
    a=>{a.native.records[1].callId=a.native.records[0].callId;},
    a=>{a.native.records.push(a.native.records.shift());},
    a=>{const r=a.native.records[0];r.envelope.result.structuredContent.source_config_version_id=plan.previousVersion;r.rawText=JSON.stringify(r.envelope);},
    a=>{const r=a.native.records[2];r.envelope.result.raw.structuredContent={changed:true};r.rawText=JSON.stringify(r.envelope);},
    a=>{a.native.records[0].rawText='{}';}
  ]){
    const {files,artifact}=fixtures();const p=payload(files);mutate(artifact);
    await assert.rejects(validateFresh(p,plan,artifact));
  }
});

test('new shell archives need no model-created native status files',async()=>{
  const {files,artifact}=fixtures();
  delete files['environment_status.json'];delete files['after.environment_status.json'];
  const p=payload(files);artifact.native=nativeFixture(p,originalStatus(version('ffffffff')));
  const result=await validateFresh(p,plan,artifact);
  assert.equal(result.sourceVersion,version('ffffffff'));assert.equal(result.arms,8);
  assert.deepEqual(parseFreshCommandOutput(artifact.native.records[1].output,plan).archiveSha256,p.archiveSha256);
});

test('native stdout parser refuses extra prose, wrong archive, nonce and ambiguous output',()=>{
  const {files,artifact}=fixtures(),p=payload(files),output=artifact.native.records[1].output;
  assert.equal(parseFreshCommandOutput(output,plan).runnerExit,0);
  for(const changed of ['summary\n'+output,output+'extra',output.replace(nonce,'wrong'),output.replace(p.archiveSha256,'0'.repeat(64))]){
    assert.throws(()=>parseFreshCommandOutput(changed,plan));
  }
});

test('deterministic helper exports its own success and pristine-gate failure receipts in one command',t=>{
  const bash=process.platform==='win32'?'C:/Program Files/Git/bin/bash.exe':'/bin/bash';
  if(!existsSync(bash)){t.skip('A supported local Bash runtime is unavailable');return;}
  const root=realpathSync(mkdtempSync(join(tmpdir(),'fresh-native-fixture-')));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const toPosix=path=>process.platform==='win32'?spawnSync(bash,['-c','cygpath -u "$1"','fixture',path],{encoding:'utf8',windowsHide:true}).stdout.trim():path;
  const source=join(root,'source'),bin=join(source,'bin'),tools=join(root,'tools');
  mkdirSync(join(source,'scripts','cloud-publication'),{recursive:true});mkdirSync(bin);mkdirSync(tools);
  const posix=toPosix(source),toolPath=toPosix(tools);
  const receiptTmp=join(root,'receipts');mkdirSync(receiptTmp);
  // MSYS can map /tmp back to a Windows 8.3 alias that Node realpath preserves.
  // Give Python an expanded native spelling, while leaving its redirect guard unchanged.
  let receiptPath=receiptTmp;
  if(process.platform==='win32'){
    const converted=spawnSync(bash,['-c','cygpath -m -l "$1"','fixture',receiptTmp],{encoding:'utf8',windowsHide:true});
    assert.equal(converted.status,0,converted.stderr);assert.equal(converted.stderr,'');
    receiptPath=converted.stdout.trim();assert.match(receiptPath,/^[A-Za-z]:\//);
  }
  const receiptPrefix=receiptPath+'/';
  const shell=readFileSync(new URL('./verify-runtime.sh',import.meta.url),'utf8').replace(/\r/g,'').replaceAll('/tmp/',receiptPrefix).replaceAll('/workspace/agent-os',posix);
  const helper=join(root,'verify-runtime.sh');writeFileSync(helper,shell);
  writeFileSync(join(source,'scripts','cloud-publication','capture-restoration.sh'),
    readFileSync(new URL('../capture-restoration.sh',import.meta.url),'utf8').replace(/\r/g,'').replaceAll('/tmp/',receiptPrefix).replaceAll('/workspace/agent-os',posix));
  writeFileSync(join(root,'execution-help.json'),actualHelp.stdout);writeFileSync(join(root,'trials.json'),actualTrials.stdout);
  const rejected=JSON.parse(actualTrials.stdout);rejected.report.cases[0].runs.candidate.accepted=false;
  writeFileSync(join(root,'rejected-trials.json'),JSON.stringify(rejected)+'\n');
  const quote=value=>"'"+value.replaceAll("'","'\\''")+"'";
  writeFileSync(join(tools,'git'),`#!/usr/bin/env bash\ncase "$*" in\n*'rev-parse --show-toplevel') printf '%s\\n' ${quote(posix)};;\n*'rev-parse HEAD') printf '%s\\n' '${plan.revision}';;\n*'symbolic-ref --short HEAD') printf 'work\\n';;\n*'remote get-url origin') printf 'https://github.com/Amitdvl/agent-os.git\\n';;\n*'status --porcelain'*) if [[ $FIXTURE_DIRTY == yes ]]; then printf '?? fixture-dirty\\n'; fi;;\n*) exit 99;;\nesac\n`,{mode:0o700});
  writeFileSync(join(tools,'python3'),'#!/usr/bin/env bash\nexec python "$@"\n',{mode:0o700});
  const marker=join(root,'cli-entered');
  const realCli=toPosix(new URL('../../../bootstrap/cli.mjs',import.meta.url).pathname.replace(/^\/(?=[A-Za-z]:)/,''));
  writeFileSync(join(bin,'agent-os'),`#!/usr/bin/env bash\nprintf '%s\\n' "$*" >>${quote(toPosix(marker))}\ncase "$1" in\nexecution) exec node ${quote(realCli)} "$@";;\ncontext) case "$2" in\nhelp) printf 'fixture context help\\n';;\ntrials) if [[ $FIXTURE_FAIL_TRIALS == yes ]]; then printf 'original trial failure\\n' >&2;exit 17;fi;if [[ $FIXTURE_FAIL_TRIALS == reject ]];then cat ${quote(toPosix(join(root,'rejected-trials.json')))};else cat ${quote(toPosix(join(root,'trials.json')))};fi;;\n*) exit 98;;\nesac;;\n*) exit 98;;\nesac\n`,{mode:0o700});
  let occurrence=0;
  for(const dirty of ['yes','no','trial-failure','trial-rejection']){
    const runNonce=nonce+'-'+(++occurrence);
    const runPlan={...plan,nonce:runNonce};
    rmSync(marker,{force:true});
    const result=spawnSync(bash,['--noprofile','--norc','-c','export PATH="$1:$PATH"; exec bash --noprofile --norc "$2" "$3" "$4"','fixture',toolPath,toPosix(helper),plan.revision,runNonce],
      {encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:4<<20,
        env:{...process.env,HOME:root,USERPROFILE:root,FIXTURE_DIRTY:dirty,FIXTURE_FAIL_TRIALS:dirty==='trial-failure'?'yes':dirty==='trial-rejection'?'reject':'no'}});
    assert.equal(result.status,dirty==='yes'||dirty==='trial-rejection'?1:dirty==='trial-failure'?17:0,result.stderr);
    assert.equal(result.stderr,'');
    const envelope=parseFreshCommandOutput(result.stdout,runPlan);
    assert.equal(envelope.runnerExit,result.status);
    const files=JSON.parse(gunzipSync(Buffer.from(envelope.archiveBase64,'base64')));
    assert.equal(files['helper.exit'],result.status+'\n');assert.equal(files['runtime/runner.exit'],result.status+'\n');
    assert.equal(files['untouched.head.stdout'],plan.revision+'\n');
    assert.equal(files['untouched.status.stdout'],dirty==='yes'?'?? fixture-dirty\n':'');
    assert.equal(existsSync(marker),dirty!=='yes');
    assert.equal(files['runtime/helper.sha256'],sha(shell)+'\n');
    if(dirty!=='yes'){
      assert.equal(readFileSync(marker,'utf8').split('\n')[0],'execution status --session cloud-fresh-verification-'+runNonce);
      assert.deepEqual(JSON.parse(files['runtime/execution-status.stdout']),{status:'untracked'});
    }
    if(dirty==='no'){
      assert.equal(files['capture/trials.stdout'],actualTrials.stdout);
      assert.equal(JSON.parse(files['runtime/execution-final-status.stdout']).closed,'verified');
      assert.equal(JSON.parse(files['runtime/execution-final-status.stdout']).tier,'tracked');
    }
    if(dirty==='trial-failure'){
      assert.equal(files['capture/trials.exit'],'17\n');assert.equal(files['capture/trials.stderr'],'original trial failure\n');
    }
    if(dirty==='trial-rejection'){
      assert.equal(files['capture/trials.exit'],'0\n');assert.equal(files['runtime/trial-acceptance.exit'],'1\n');
      assert.match(files['runtime/trial-acceptance.stderr'],/did not accept all eight arms/);
    }
    if(dirty==='trial-failure'||dirty==='trial-rejection'){
      assert.equal(Object.hasOwn(files,'runtime/execution-verify.stdout'),false);
      assert.equal(Object.hasOwn(files,'runtime/execution-finish.stdout'),false);
      assert.equal(JSON.parse(files['runtime/execution-blocked-status.stdout']).status,'blocked');
      assert.equal(JSON.parse(files['runtime/execution-blocked-status.stdout']).complete,false);
    }
    // Retire only exact namespaces emitted by this owned fixture invocation.
    for(const key of ['helper.stdout','runtime/restoration.stdout'])if(files[key]){
      const path=files[key].trim();assert.equal(path.startsWith(receiptPrefix),true);
      assert.match(path.slice(receiptPrefix.length),/^agent-os-(runtime|fresh)\.[A-Za-z0-9]+$/);
      const native=process.platform==='win32'?spawnSync(bash,['-c','cygpath -w "$1"','fixture',path],{encoding:'utf8',windowsHide:true}).stdout.trim():path;
      t.after(()=>rmSync(native,{recursive:true,force:true}));
    }
  }
});

test('probe retains full primary objects and independently verifies complete public key', () => {
  const original = probe(); const result = validateProbe(original,plan);
  assert.deepEqual(result.status,original.status); assert.deepEqual(result.rawDraft,original.draft);
  assert.deepEqual(result.draft.settings,plan.draftSettings);
  assert.equal(result.draft.id,original.draft.draft_id);
  assert.equal(result.draft.sourceConfig,original.status.source_config_id);
  assert.notDeepEqual(result.draft.settings,plan.settings);
  assert.equal(result.runtimeId,original.status.environment_id); assert.equal(result.fingerprint,original.ssh.fingerprint);
  assert.notEqual(result.status,original.status);
  assert.throws(() => validateProbe(original,{...plan,previousRevision:undefined}), /known probe/);
  assert.throws(() => buildProbe({...plan,previousStartHash:undefined},nonce), /known probe/);
});

test('probe rejects stale status, mixed spec types, expanded settings, dirty source and key mismatch', () => {
  for (const mutate of [p => { p.nonce = 'other'; },p => { p.status.source_config_version_id = version('stale'); },
    p => { p.status.observed_spec_revision = 1; },p => { p.status.observations_current = false; },
    p => { p.status.environment_id = plan.sourceConfig; },p => { p.status.network_policy.state = 'unknown'; },
    p => { p.draft.base_version_id = version('other'); },p => { p.draft.extra = true; },
    p => { p.draft.start_skill = 'other'; },p => { p.source.porcelain = '?? untracked\n'; },
    p => { p.ssh.fingerprint = 'SHA256:wrong'; },p => { p.ssh.publicKey = p.ssh.publicKey.replace('AAAAC3','AAAAA3'); }]) {
    const p = probe(); mutate(p); assert.throws(() => validateProbe(p,plan));
  }
});

test('draft projection preserves exact persisted keys/types and refuses UI defaults or renamed summaries', () => {
  const semanticOnly = {...plan,settings:{...plan.settings,packageDomainsDisabled:true,gitLimitationDisabled:true}};
  assert.deepEqual(validateProbe(probe(),semanticOnly).draft.settings,plan.draftSettings);
  for (const mutate of [p => { delete p.draft.pending_runtime_requirements; },
    p => { p.draft.network_policy = 'unrestricted'; },p => { p.draft.packageDomainsDisabled = true; },
    p => { p.draft.private = true; },p => { p.draft.repositories[0].depth = 'null'; },
    p => { p.draft.sourceConfig = plan.sourceConfig; },p => { p.draft.install_script = 'echo changed'; },
    p => { p.draft = {id:p.draft.draft_id,revision:2,baseVersion:plan.previousVersion,startText:'old Start',
      installScript:'',settings:plan.settings}; }]) {
    const p = probe(); mutate(p);
    assert.throws(() => validateProbe(p,plan));
  }
  assert.throws(() => buildProbe({...plan,draftSettings:undefined},nonce), /persisted draft/);
  assert.throws(() => validateProbe(probe(),{...plan,draftSettings:undefined}), /persisted draft/);
});

test('fresh validator consumes original receipts, measured eight arms and independently bound full Start', async () => {
  const {files,artifact} = fixtures(); const p = payload(files);
  const result = await validateFresh(p,plan,artifact);
  assert.equal(result.sourceVersion,version('ffffffff'));
  assert.equal(result.trials.length,8); assert.equal(result.arms,8);
  assert.deepEqual(result.files,files); assert.deepEqual(result.primary.before,originalStatus(version('ffffffff')));
  await validateFresh(p,{...plan,publishedVersion:version('ffffffff')},artifact);
  await assert.rejects(validateFresh(p,{...plan,publishedVersion:version('other')},artifact),/wrong publication/);
});

test('fresh validator rejects missing originals, wrong nonce, failure exits, stderr and stale untouched source', async () => {
  for (const mutate of [f => { delete f['capture/help.exit']; },f => { f['runtime/nonce'] = 'wrong\n'; },
    f => { f['runtime/execution-help.exit'] = '127\n'; },f => { f['runtime/execution-status.stderr'] = 'failure'; },
    f => { f['untouched.head.stdout'] = plan.previousRevision + '\n'; },f => { f['runtime/after.status.stdout'] = '?? changed\n'; },
    f => { f['runtime/helper.sha256'] = 'bad\n'; },f => { f['runtime/execution-help.stdout'] = '{}'; },
    f => { f['runtime/execution-status.stdout'] = '{"error":"failed"}'; },
    f => { const p = JSON.parse(f['environment_status.json']); p.structuredContent.source_config_version_id = plan.previousVersion;
      f['environment_status.json'] = JSON.stringify(p); },
    f => { const p = JSON.parse(f['capture/trials.stdout']); p.report.cases[0].runs.candidate.accepted = false; f['capture/trials.stdout'] = JSON.stringify(p); }]) {
    const {files,artifact} = fixtures(); mutate(files);
    await assert.rejects(validateFresh(payload(files),plan,artifact));
  }
});

test('fresh validator rejects summary-only Start and wrong task/nonce/content/control identity', async () => {
  for (const mutate of [a => { delete a.startText; },a => { a.task = 'other'; },a => { a.nonce = 'other'; },
    a => { a.startText = 'other'; },a => { a.applyDisabled = false; },a => { a.footer = 'No pending edits'; }]) {
    const {files,artifact} = fixtures(); mutate(artifact);
    await assert.rejects(validateFresh(payload(files),plan,artifact),/primary Start|authenticated UI task/);
  }
});

test('bounded archive rejects hash changes, path escapes, duplicate keys and decompression overflow', async () => {
  const {files,artifact} = fixtures();
  const reject=async(p,pattern)=>{
    artifact.native=nativeFixture(p,originalStatus(version('ffffffff')));
    await assert.rejects(validateFresh(p,plan,artifact),pattern);
  };
  const changed = payload(files); changed.archiveSha256 = '0'.repeat(64);
  await reject(changed,/hash/);
  await reject(payload({...files,'../escape':'bad'}),/Unsafe/);
  await reject(payload(files,Buffer.from('{"x":"first","x":"second"}')),/duplicate/);
  await reject(payload(files,Buffer.from(' '.repeat(8_388_609))));
});
