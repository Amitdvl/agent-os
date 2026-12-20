import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {buildProbe, validateProbe, buildFreshVerification, validateFresh} from './probes.mjs';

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
  for (const [name, command] of Object.entries({resolve:'command -v agent-os ',
    'execution-help':'agent-os execution help ','execution-status':'agent-os execution status '})) files['runtime/' + name + '.command'] = command + '\n';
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
  return {files,artifact};
}

function payload(files, bytes) {
  bytes ??= Buffer.from(JSON.stringify(Object.fromEntries(Object.entries(files).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0))));
  const gzip = gzipSync(bytes,{level:9,mtime:0});
  return {nonce,kind:'fresh',task,archiveBase64:gzip.toString('base64'),archiveSha256:sha(gzip)};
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
  assert.ok(fresh.includes('temporary file ' + plan.revision));
  assert.ok(fresh.includes('Do not fetch'));
  assert.ok(fresh.includes('mtime=0'));
});

test('source-carried helper reduces prompt bytes while requiring exact bytes before copying', () => {
  const embedded = buildFreshVerification(plan,nonce);
  const compact = buildFreshVerification({...plan,helperInSource:true},nonce);
  const helper = readFileSync(new URL('./verify-runtime.sh',import.meta.url),'utf8').replace(/\r/g,'');
  assert.ok(Buffer.byteLength(embedded)-Buffer.byteLength(compact)>2000);
  assert.ok(compact.includes(sha(helper)));
  assert.ok(compact.includes('sha256sum -c - || exit 1\ncp '));
  assert.ok(!compact.includes(helper));
  assert.ok(compact.includes('untouched.head/origin/branch/status'));
  assert.ok(compact.includes('Do not fetch'));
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
    await assert.rejects(validateFresh(payload(files),plan,artifact),/primary Start/);
  }
});

test('bounded archive rejects hash changes, path escapes, duplicate keys and decompression overflow', async () => {
  const {files,artifact} = fixtures();
  const changed = payload(files); changed.archiveSha256 = '0'.repeat(64);
  await assert.rejects(validateFresh(changed,plan,artifact),/hash/);
  await assert.rejects(validateFresh(payload({...files,'../escape':'bad'}),plan,artifact),/Unsafe/);
  await assert.rejects(validateFresh(payload(files,Buffer.from('{"x":"first","x":"second"}')),plan,artifact),/duplicate/);
  await assert.rejects(validateFresh(payload(files,Buffer.from(' '.repeat(8_388_609))),plan,artifact));
});
