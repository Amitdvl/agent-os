import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, readdir, rm, writeFile, realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {spawnSync} from 'node:child_process';
import {mkdtempSync, rmSync, realpathSync, mkdirSync, writeFileSync, existsSync, symlinkSync, renameSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {buildProbeCommand, buildEmbeddedProbeCommand, probeSourceChain, correlateProbeNative, createAttemptHostPin} from './probe-command.mjs';
import {runProbe} from './run-probe.mjs';

const nonce = '12345678-1234-1234-1234-123456789abc';
const taskId = '11111111-2222-3333-4444-555555555555';
const turnId = '22222222-2222-3333-4444-555555555555';
const callId = index => `exec-0000000${index}-2222-3333-4444-555555555555`;
const sha = value => createHash('sha256').update(value).digest('hex');
const copy = value => structuredClone(value);

// Well-framed deterministic public fixture keys are sufficient for fingerprint
// verification. No private key is generated, read, scanned or used in these tests.
function publicKey(byte = 7) {
  const field = value => {
    const bytes = Buffer.from(value), length = Buffer.alloc(4); length.writeUInt32BE(bytes.length);
    return Buffer.concat([length, bytes]);
  };
  const blob = Buffer.concat([field('ssh-ed25519'), field(Buffer.alloc(32, byte))]);
  return {username: 'agent', port: 22, publicKey: 'ssh-ed25519 ' + blob.toString('base64') + ' fixture-public',
    fingerprint: 'SHA256:' + createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')};
}

function fixture(key = publicKey()) {
  const plan = {nonce, sourceConfig: 'fixture-saved-config', previousVersion: 'fixture-version',
    previousRevision: 'a'.repeat(40), revision: 'b'.repeat(40), previousStartHash: sha('existing full Start'),
    settings: {private: true, repository: 'Amitdvl/agent-os', branch: 'main'},
    draftSettings: {name: 'agent-os', network_policy: {type: 'unrestricted'}, repositories: [{ref: 'main', mount_path: 'agent-os'}],
      runtime_requirements: [], pending_runtime_requirements: [], secrets: []},
    task: {id: taskId, runtimeId: 'ccarenv_fixture'}};
  const status = {environment_id: 'ccarenv_fixture', source_config_id: plan.sourceConfig,
    source_config_version_id: plan.previousVersion, latest_published_config_version_id: plan.previousVersion,
    spec_revision: '9', observed_spec_revision: '9', observations_current: true, connectivity: 'connected',
    desired_phase: 'running', observed_phase: 'running', failure: null, network_policy: {mode: 'unrestricted', state: 'enforced'},
    repository_access: 'default', runtime_variables: [], secrets: [], outbound_identities: [], portals: [{port: 22, protocol: 'ssh'}]};
  const draft = {draft_id: 'fixture-draft', revision: 1, base_version_id: plan.previousVersion,
    start_skill: 'existing full Start\n', install_script: '', ...copy(plan.draftSettings)};
  const source = {revision: plan.previousRevision, branch: 'work', origin: 'https://github.com/Amitdvl/agent-os.git', porcelain: ''};
  const command = buildProbeCommand(plan, nonce);
  // Fixture argv come from the reviewed literal program; independent execution
  // tests below verify the program actually emits each original stream and exit.
  const queries = JSON.parse(JSON.parse(command.match(/^queries = json.loads\((.*)\)$/m)[1]));
  const stdout = {root: '/workspace/agent-os\n', revision: source.revision + '\n', branch: 'work\n', origin: source.origin + '\n',
    porcelain: '', username: 'agent\n', publicKey: key.publicKey + '\n', fingerprint: '256 ' + key.fingerprint + ' fixture-public (ED25519)\n'};
  const execution = {session: 'cloud-probe-' + nonce, receiptDirectory: '/tmp/agent-os-probe.Fixture123', contractCreated: true, state: 'verified'};
  const row = (version, complete = false, closed = null) => ({version, complete, closed, root: '/workspace/agent-os', tier: 'tracked', owner: 'probe-reader'});
  const cliQuery = (name, action, value, ...args) => ({name: 'execution-' + name,
    argv: ['/workspace/agent-os/bin/agent-os', 'execution', action, '--session', execution.session, ...args],
    exitCode: 0, stdout: JSON.stringify(value) + '\n', stderr: ''});
  const reads = prefix => queries.map(query => ({name: prefix + query.name, argv: query.argv, exitCode: 0, stdout: stdout[query.name], stderr: ''}));
  const output = {nonce, source: copy(source), ssh: copy(key), errors: [], runnerExit: 0, execution,
    commands: [...reads(''), cliQuery('status', 'status', {status: 'untracked'}),
      cliQuery('create', 'create', row(1), '--input', execution.receiptDirectory + '/execution-contract.json'),
      cliQuery('start', 'record', row(2), '--version', '1', '--input', execution.receiptDirectory + '/execution-start-input.json'),
      ...reads('after.'), cliQuery('next', 'next', row(2)),
      cliQuery('verify', 'record', row(3, true), '--version', '2', '--input', execution.receiptDirectory + '/execution-verify-input.json'),
      cliQuery('next-complete', 'next', row(3, true)), cliQuery('finish', 'finish', row(4, true, 'verified'), '--version', '3'),
      cliQuery('final-status', 'status', row(4, true, 'verified'))]};
  const records = ['status', 'draft', 'commands'].map((kind, index) => {
    const record = {kind, taskId, turnId, callId: callId(index + 1), groupCallIds: [callId(index + 1)],
      groupKey: 'activity-agent-activity-group:' + JSON.stringify([taskId, turnId, callId(index + 1)])};
    if (kind === 'commands') return {...record, command, commandLogicalText: command,
      output: JSON.stringify(output) + '\n', outputLogicalText: JSON.stringify(output) + '\n', success: true};
    const tool = kind === 'status' ? 'cloud_environment.environment_status' : 'cloud_environment_onboarding.read_environment_config_draft';
    const value = kind === 'status' ? status : draft;
    const envelope = {callId: record.callId, invocation: {server: 'codex_apps', tool, arguments: {}}, durationMs: 20,
      result: {type: 'success', structuredContent: copy(value), content: [{type: 'text', text: JSON.stringify(value)}],
        raw: {structuredContent: copy(value), content: [{type: 'text', text: JSON.stringify(value)}]}}};
    return {...record, envelope, rawText: JSON.stringify(envelope), logicalText: JSON.stringify(envelope),
      dialogTitle: 'Raw codex_apps.' + tool + ' tool call output'};
  });
  const native = {taskId, turnId, expected: {status: 1, draft: 1, commands: 1}, records};
  const payload = {nonce, kind: 'probe', task: taskId, status: copy(status), draft: copy(draft), source: copy(source), ssh: copy(key)};
  const config = {sourceConfig: plan.sourceConfig, previousVersion: plan.previousVersion,
    setupUrl: 'https://chatgpt.com/local/' + taskId, expectedRuntimeId: status.environment_id,
    expectedSshFingerprint: key.fingerprint, sshHostKeyAlias: 'fixture-owned-runtime'};
  const updateOutput = mutate => {
    const value = JSON.parse(native.records[2].output); mutate(value);
    native.records[2].output = native.records[2].outputLogicalText = JSON.stringify(value) + '\n';
  };
  const updateTool = (index, mutate) => {
    const record = native.records[index], value = copy(record.envelope.result.structuredContent); mutate(value);
    record.envelope.result = {type: 'success', structuredContent: copy(value), content: [{type: 'text', text: JSON.stringify(value)}],
      raw: {structuredContent: copy(value), content: [{type: 'text', text: JSON.stringify(value)}]}};
    record.rawText = record.logicalText = JSON.stringify(record.envelope);
    payload[index === 0 ? 'status' : 'draft'] = copy(value);
  };
  return {plan, native, payload, config, output, stdout, queries, updateOutput, updateTool};
}

test('command is deterministic, nonce-bound and contains only the fixed read-only queries', () => {
  const f = fixture(), command = buildProbeCommand(f.plan, nonce);
  assert.equal(command, buildProbeCommand({...f.plan, unrelated: 'ignored'}, nonce));
  assert.match(command, /^cd \/workspace\/agent-os && export PATH="\$PWD\/bin:\$PATH" && python3 -I - <</);
  assert.match(command, /host_key\.pub/);
  assert.doesNotMatch(command, /ssh-keyscan|os\.environ|printenv|git.*(?:fetch|checkout|reset)|host_key["']/);
  assert.throws(() => buildProbeCommand(f.plan, nonce + "'"), /nonce/);
  assert.throws(() => buildProbeCommand(f.plan, 'other-nonce-value'), /nonce/);
});

// Execute the exact generated Python program with an isolated fixture transport.
// Every subprocess is intercepted; this never queries or changes the real host.
function executeProgram(f, failure, suppliedCommand = buildProbeCommand(f.plan, nonce)) {
  const program = suppliedCommand.split("<<'AGENT_OS_READ_ONLY_PROBE'\n")[1].split('\nAGENT_OS_READ_ONLY_PROBE')[0];
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'probe-script-fixture-')));
  const wrapper = `import json, pathlib, subprocess, tempfile, types
rows = json.loads(${JSON.stringify(JSON.stringify(f.output.commands.slice(0, 8)))})
private_root = ${JSON.stringify(directory)}
tempfile.mkdtemp = lambda **kwargs: private_root
state = None
reads = 0
def reply(value):
    return types.SimpleNamespace(returncode=0, stdout=(json.dumps(value) + "\\n").encode(), stderr=b"")
def fake(argv, **kwargs):
    global state, reads
    assert kwargs['cwd'] == '/workspace/agent-os' and kwargs['check'] is False and kwargs['timeout'] == 30
    if argv[0] == '/workspace/agent-os/bin/agent-os':
        assert argv[1] == 'execution' and argv[3:5] == ['--session', 'cloud-probe-' + ${JSON.stringify(nonce)}]
        action = argv[2]
        if action == 'status': return reply(state if state else dict(status='untracked'))
        if action == 'create':
            contract = json.loads(pathlib.Path(argv[-1]).read_text())
            assert contract['tier'] == 'tracked' and contract['tasks'][0]['id'] == 'read'
            state = dict(version=1, complete=False, closed=None, root='/workspace/agent-os', tier='tracked', owner='probe-reader')
        elif action == 'record':
            assert argv[5:7] == ['--version', str(state['version'])]
            event = json.loads(pathlib.Path(argv[-1]).read_text())
            if event['type'] == 'verify':
                assert event['exitCode'] == 0
                for name in event['files'][1:]:
                    original = json.loads(pathlib.Path(name).read_text())
                    assert original['exitCode'] == 0 and original['stderr'] == ''
                state['complete'] = True
            elif event['type'] == 'block': state['complete'] = False
            else: assert event == dict(type='start', id='read')
            state['version'] += 1
        elif action == 'finish':
            assert state['complete'] and argv[5:7] == ['--version', str(state['version'])]
            state['closed'] = 'verified'
            state['version'] += 1
        else: assert action == 'next'
        return reply(state)
    row = next(row for row in rows if row['argv'] == argv)
    reads += 1
    ${failure === 'missing' ? "if reads == 3: raise FileNotFoundError('fixture binary missing')" : failure === 'timeout' ? "if reads == 3: raise subprocess.TimeoutExpired(argv, 30, output=b'partial', stderr=b'original stderr')" : 'pass'}
    output = row['stdout']
    ${failure === 'rotated' ? "if reads == 15: output = 'changed runtime public key\\n'" : 'pass'}
    return types.SimpleNamespace(returncode=row['exitCode'], stdout=output.encode(), stderr=row['stderr'].encode())
subprocess.run = fake
exec(compile(${JSON.stringify(program)}, '<exact-probe-program>', 'exec'))
`;
  try {
    return spawnSync(process.platform === 'win32' ? 'python' : 'python3', ['-I', '-c', wrapper],
      {encoding: 'utf8', timeout: 10000, windowsHide: true});
  } finally { rmSync(directory, {recursive: true, force: true}); }
}

test('compact command checks the complete source chain and reduces command characters by at least 80 percent', () => {
  const f=fixture(),embedded=buildProbeCommand(f.plan,nonce),compact=buildProbeCommand({...f.plan,probeHelperInSource:true},nonce);
  assert.equal(embedded,buildEmbeddedProbeCommand(f.plan,nonce));
  assert(compact.length<=embedded.length*0.2);
  for(const file of probeSourceChain()) {
    assert(compact.includes(file.sha256));
    assert(compact.includes(file.path.split('/').at(-1)));
    assert.equal(sha(file.source),file.sha256);
  }
  assert.match(compact,/python3 -I -/);
  assert(!compact.includes('$PWD/bin'));
  assert(compact.startsWith('PATH=/usr/local/bin:/usr/bin:/bin:/opt/codex/runtimes/codex-primary-runtime/dependencies/node/bin; export PATH'));
  assert(!compact.includes('import subprocess'));
});

test('trusted bootstrap gates real pristine Git and regular physical source before any checkout JS',t=>{
  const trustedGit=realpathSync(spawnSync(process.platform==='win32'?'where.exe':'which',['git'],{encoding:'utf8',windowsHide:true}).stdout.trim().split(/\r?\n/)[0]);
  const outcomes=[];
  for(const defect of ['none','invalid-preload','dirty','revision','branch','origin','module','runner','nonregular-runner','redirected-root','redirected-source']) {
    // Node can preserve an 8.3 TEMP alias that the bootstrap's Python resolves.
    // Canonicalize only the owned base before creating any intentional redirects.
    const allocated=mkdtempSync(join(tmpdir(),'compact-trust-'));
    const canonical=spawnSync(process.platform==='win32'?'python':'python3',['-I','-c',
      'import json,pathlib,sys; print(json.dumps(str(pathlib.Path(sys.argv[1]).resolve(strict=True))))',allocated],
      {encoding:'utf8',windowsHide:true,timeout:10000});
    assert.equal(canonical.status,0,canonical.stderr);
    const root=JSON.parse(canonical.stdout),checkout=join(root,'checkout');
    t.after(()=>rmSync(root,{recursive:true,force:true}));
    mkdirSync(checkout);mkdirSync(join(checkout,'scripts/cloud-publication/unattended'),{recursive:true});mkdirSync(join(checkout,'bin'));
    const chain=probeSourceChain(),marker=join(root,'unchecked-binary-entered'),poison=join(root,'unverified-preload.cjs');
    writeFileSync(poison,"require('node:fs').writeFileSync("+JSON.stringify(marker)+",'BAD preload');throw Error('Unchecked preload executed');\n");
    for(const file of chain)writeFileSync(join(checkout,file.path),file.source);
    for(const tool of ['node','sha256sum'])writeFileSync(join(checkout,'bin',tool),'#!/bin/sh\necho BAD > '+JSON.stringify(marker)+'\n',{mode:0o700});
    const git=(...args)=>{
      const r=spawnSync(trustedGit,['-c','core.autocrlf=false','-c','commit.gpgsign=false',...args],{cwd:checkout,encoding:'utf8',windowsHide:true});
      assert.equal(r.status,0,r.stderr);return r.stdout.trim();
    };
    git('init','--initial-branch=work');git('add','.');git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','fixture');
    git('remote','add','origin','https://github.com/Amitdvl/agent-os.git');
    const revision=git('rev-parse','HEAD'),expected=defect==='revision'?'a'.repeat(40):revision;
    let target=checkout;
    if(defect==='dirty')writeFileSync(join(checkout,'untracked'),'dirty');
    if(defect==='branch')git('branch','-m','other');
    if(defect==='origin')git('remote','set-url','origin','https://example.invalid/other');
    if(defect==='nonregular-runner'){rmSync(join(checkout,chain[1].path));mkdirSync(join(checkout,chain[1].path));}
    if(defect==='module'||defect==='runner')writeFileSync(join(checkout,chain[defect==='module'?0:1].path),'changed bytes');
    if(defect==='redirected-root') {target=join(root,'alias');symlinkSync(checkout,target,process.platform==='win32'?'junction':'dir');}
    if(defect==='redirected-source') {
      const original=join(checkout,'scripts/cloud-publication/unattended'),redirect=join(root,'redirect');
      renameSync(original,redirect);symlinkSync(redirect,original,process.platform==='win32'?'junction':'dir');
    }
    const command=buildProbeCommand({currentRevision:expected,probeHelperInSource:true},nonce);
    const program=command.split("<<'AGENT_OS_PROBE_GUARD'\n")[1].split('\nAGENT_OS_PROBE_GUARD')[0]
      .replace('pathlib.Path("/workspace/agent-os")','pathlib.Path('+JSON.stringify(target)+')');
    // The exact bootstrap uses real files, hashes and Git. Only trusted tool
    // resolution and final exec are observed locally; no checkout JS is loaded.
    const wrapper=`import json,os,pathlib,shutil,subprocess,sys\noriginal_read=subprocess.check_output\ndef read(args,**kwargs):\n value=original_read(args,**kwargs)\n if os.name=='nt' and args[-2:]==['rev-parse','--show-toplevel']: value=(str(pathlib.Path(value.decode().strip()))+'\\n').encode()\n return value\nsubprocess.check_output=read\nsys.argv=['guard',${JSON.stringify(expected)},${JSON.stringify(nonce)}]\nos.environ['PATH']=${JSON.stringify(join(checkout,'bin'))}+os.pathsep+os.environ.get('PATH','')\ndef trusted(name):\n assert os.environ['PATH']=='/usr/local/bin:/usr/bin:/bin:/opt/codex/runtimes/codex-primary-runtime/dependencies/node/bin'\n return ${JSON.stringify(trustedGit)} if name=='git' else ${JSON.stringify(process.execPath)}\nshutil.which=trusted\nos.environ['NODE_OPTIONS']='--require '+${JSON.stringify(defect==='invalid-preload'?join(root,'missing-preload.cjs'):poison)}\nos.environ['NODE_PATH']=${JSON.stringify(join(checkout,'bin'))}\noriginal_exec=os.execv\ndef launch(file,args):\n assert file==${JSON.stringify(process.execPath)}\n assert 'NODE_OPTIONS' not in os.environ and 'NODE_PATH' not in os.environ\n result=subprocess.run([file,'-e','process.stdout.write(JSON.stringify({loaded:true}))'],stdout=subprocess.PIPE,stderr=subprocess.PIPE,check=False)\n sys.stdout.buffer.write(result.stdout);sys.stdout.buffer.flush()\n sys.stderr.buffer.write(result.stderr);sys.stderr.buffer.flush()\n assert result.returncode==0\nos.execv=launch\nexec(compile(${JSON.stringify(program)},'<exact-bootstrap>','exec'))\n`;
    const result=spawnSync(process.platform==='win32'?'python':'python3',['-I','-c',wrapper],{encoding:'utf8',windowsHide:true,timeout:15000});
    outcomes.push({defect,exitCode:result.status,stdout:result.stdout,stderr:result.stderr});
    if(['none','invalid-preload'].includes(defect)){assert.equal(result.status,0,result.stderr);assert.equal(JSON.parse(result.stdout).loaded,true);}
    else {assert.notEqual(result.status,0,defect);assert.equal(result.stdout,'',defect);}
    assert.equal(existsSync(marker),false,defect);
  }
  t.diagnostic(JSON.stringify(outcomes));
});

test('source runner preserves the same original program success and failure receipts in repeated matched fixtures', () => {
  const normalize=value=>{
    const row=JSON.parse(value),directory=row.execution.receiptDirectory;
    return JSON.parse(JSON.stringify(row).split(JSON.stringify(directory).slice(1,-1)).join('PRIVATE_RECEIPTS'));
  };
  for(let repeat=0;repeat<3;repeat++)for(const failure of [undefined,'missing','timeout','rotated']) {
    const f=fixture(),embedded=executeProgram(f,failure);let source;
    const exit=runProbe(f.plan.previousRevision,nonce,(file,args,options)=>{
      assert.equal(file,'bash');assert.deepEqual(args.slice(0,3),['--noprofile','--norc','-c']);
      assert.equal(args[3],buildEmbeddedProbeCommand(f.plan,nonce));assert.equal(options.stdio,'inherit');
      source=executeProgram(f,failure,args[3]);return {status:source.status};
    });
    assert.equal(exit,embedded.status);assert.equal(source.stderr,embedded.stderr);
    assert.deepEqual(normalize(source.stdout),normalize(embedded.stdout));
  }
});

test('the exact Python program emits all original streams and its nonce in one JSON line', () => {
  const f = fixture(), result = executeProgram(f);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout.trim().split('\n').length, 1);
  const observed = JSON.parse(result.stdout);
  assert.deepEqual(observed.source, f.output.source);
  assert.deepEqual(observed.ssh, f.output.ssh);
  assert.equal(observed.execution.state, 'verified');
  assert.equal(observed.commands.length, 24);
  assert.equal(observed.commands[8].name, 'execution-status');
  assert.deepEqual(observed.commands[8].argv, f.output.commands[8].argv);
  assert.equal(observed.commands.at(-1).name, 'execution-final-status');
});

test('the exact program retains missing-command and timeout failures without retrying or hiding later reads', () => {
  for (const [failure, code] of [['missing', 127], ['timeout', 124]]) {
    const f = fixture(), result = executeProgram(f, failure), output = JSON.parse(result.stdout);
    assert.equal(result.status, 1);
    assert.equal(output.commands.length, 8);
    assert.equal(output.commands[2].exitCode, code);
    assert.match(output.commands[2].stderr, failure === 'missing' ? /fixture binary missing/ : /original stderr.*\nprobe subprocess timed out/);
    if (failure === 'timeout') assert.equal(output.commands[2].stdout, 'partial');
    assert.equal(output.ssh.publicKey, f.payload.ssh.publicKey);
  }
});

test('the exact program reports a dirty or unexpected checkout rather than substituting expected source', () => {
  const f = fixture();
  f.output.commands.find(record => record.name === 'revision').stdout = 'c'.repeat(40) + '\n';
  f.output.commands.find(record => record.name === 'porcelain').stdout = '?? actual-untracked\n!! actual-ignored\n';
  const result = executeProgram(f), observed = JSON.parse(result.stdout);
  assert.equal(result.status, 1);
  assert.equal(observed.source.revision, 'c'.repeat(40));
  assert.equal(observed.source.porcelain, '?? actual-untracked\n!! actual-ignored\n');
  assert.equal(observed.execution.contractCreated, false);
  assert.equal(observed.commands.some(record => record.name.startsWith('execution-')), false);
});

test('the exact program blocks a created contract when the after/key recheck changes', () => {
  const f = fixture(), result = executeProgram(f, 'rotated'), observed = JSON.parse(result.stdout);
  assert.equal(result.status, 1, result.stderr);
  assert.equal(observed.execution.state, 'blocked');
  assert.match(observed.errors[0], /key changed/);
  assert.equal(observed.commands.some(record => record.name === 'execution-verify'), false);
  assert.deepEqual(observed.commands.slice(-3).map(record => record.name), ['execution-block-next', 'execution-block', 'execution-blocked-status']);
});

test('correlation preserves original native source/key values and deep-freezes provenance', () => {
  const f = fixture(), result = correlateProbeNative(f.native, f.plan, f.payload);
  assert.deepEqual(result.source, f.payload.source);
  assert.deepEqual(result.ssh, f.payload.ssh);
  assert.equal(result.runtimeId, f.config.expectedRuntimeId);
  assert.equal(result.provenance.commandSha256, sha(buildProbeCommand(f.plan, nonce)));
  assert.equal(result.provenance.nativeSha256, sha(JSON.stringify(f.native)));
  assert.throws(() => { result.ssh.fingerprint = 'changed'; }, TypeError);
  assert.notEqual(result.native, f.native);
  assert.deepEqual(result.payload, f.payload);
});

test('compact native command retains the same exact original status/source/key correlation',()=>{
  const f=fixture();f.plan.probeHelperInSource=true;
  const record=f.native.records.find(row=>row.kind==='commands');
  record.command=record.commandLogicalText=buildProbeCommand(f.plan,nonce);
  assert.deepEqual(correlateProbeNative(f.native,f.plan,{nonce,kind:'probe',task:taskId}).payload,f.payload);
  record.command+='\n# unrelated command';
  assert.throws(()=>correlateProbeNative(f.native,f.plan,{nonce,kind:'probe',task:taskId}),/command\/text mismatch/);
});

test('compact metadata derives canonical observations only from original native tool and command results', () => {
  const f = fixture(), compact = {nonce, kind: 'probe'};
  const result = correlateProbeNative(f.native, f.plan, compact);
  assert.deepEqual(result.payload, f.payload);
  assert.deepEqual(compact, {nonce, kind: 'probe'});
  assert.throws(() => correlateProbeNative(f.native, f.plan, {...compact, task: turnId}), /binding/);
  const foreign=fixture();foreign.native.taskId=turnId;
  assert.throws(() => correlateProbeNative(foreign.native,foreign.plan,compact), /binding/);
  const legacy = copy(f.payload); delete legacy.task;
  assert.deepEqual(correlateProbeNative(f.native, f.plan, legacy).payload, f.payload);
  assert.throws(() => correlateProbeNative(f.native, f.plan, {...compact, ssh: null}), /values differ/);
});

test('copied assistant status, draft, source or key cannot replace original native values', () => {
  for (const mutate of [f => { f.payload.source.revision = 'c'.repeat(40); }, f => { f.payload.ssh = publicKey(8); },
    f => { f.payload.status.environment_id = 'ccarenv_foreign'; }, f => { f.payload.draft.revision = 2; }]) {
    const f = fixture(); mutate(f);
    assert.throws(() => correlateProbeNative(f.native, f.plan, f.payload), /values differ/);
  }
});

test('foreign task/turn/call/group, wrong counts and changed command refuse correlation', () => {
  const mutations = [f => { f.native.taskId = turnId; }, f => { f.native.records[0].turnId = taskId; },
    f => { f.native.records[0].groupCallIds = [callId(9)]; },
    f => { f.native.records[0].groupKey = 'activity-agent-activity-group:' + JSON.stringify([taskId, taskId, callId(1)]); },
    f => { f.native.records[1].callId = callId(1); }, f => { f.native.expected.commands = 2; },
    f => { f.native.records[2].command += '\nid -un'; }, f => { f.native.records[2].success = false; },
    f => { f.native.records[0].groupKey = 'activity-agent-activity-group:' + JSON.stringify([taskId, turnId, callId(9)]); }];
  for (const mutate of mutations) {
    const f = fixture(); mutate(f);
    assert.throws(() => correlateProbeNative(f.native, f.plan, f.payload), /binding|attribution|activity|command|first call/);
  }
});

test('native envelope, invocation and each original representation must agree', () => {
  for (const mutate of [f => { f.native.records[0].rawText = '{}'; },
    f => { f.native.records[0].envelope.invocation.arguments = {expanded: true}; },
    f => { const r = f.native.records[0]; r.envelope.result.raw.structuredContent = {}; r.rawText = r.logicalText = JSON.stringify(r.envelope); },
    f => { f.native.records[0].logicalText = 'truncated'; }]) {
    const f = fixture(); mutate(f);
    assert.throws(() => correlateProbeNative(f.native, f.plan, f.payload), /native|invocation/);
  }
});

test('failed subprocess, dirty source and internally inconsistent public key refuse correlation', () => {
  const mutations = [f => f.updateOutput(out => { out.commands[0].exitCode = 1; }),
    f => f.updateOutput(out => { out.commands[4].stdout = '?? untracked-private-file\n'; out.source.porcelain = out.commands[4].stdout; }),
    f => f.updateOutput(out => { out.ssh.fingerprint = 'SHA256:' + 'A'.repeat(43); }),
    f => f.updateOutput(out => { out.commands[0].argv.push('--unexpected'); })];
  for (const mutate of mutations) {
    const f = fixture(); mutate(f);
    assert.throws(() => correlateProbeNative(f.native, f.plan, f.payload), /subprocess|values differ|query order or after\/key recheck/);
  }
  const wrongKey = fixture(); wrongKey.updateOutput(out => {
    out.ssh.fingerprint = 'SHA256:' + 'A'.repeat(43);
    for (const record of out.commands.filter(record => ['fingerprint', 'after.fingerprint'].includes(record.name))) record.stdout = '256 ' + out.ssh.fingerprint + ' fixture\n';
  });
  wrongKey.payload.ssh.fingerprint = 'SHA256:' + 'A'.repeat(43);
  assert.throws(() => correlateProbeNative(wrongKey.native, wrongKey.plan, wrongKey.payload), /fingerprint mismatch/);
});

test('unknown runtime, stale config/version, unconverged state and draft/settings drift are refused', () => {
  for (const mutate of [f => f.updateTool(0, status => { status.environment_id = 'ccarenv_other'; }),
    f => f.updateTool(0, status => { status.latest_published_config_version_id = 'newer'; }),
    f => f.updateTool(0, status => { status.observed_spec_revision = 9; }),
    f => f.updateTool(0, status => { status.network_policy.state = 'unknown'; }),
    f => f.updateTool(1, draft => { draft.install_script = 'new'; }),
    f => f.updateTool(1, draft => { draft.start_skill = 'different'; }),
    f => f.updateTool(1, draft => { draft.repositories[0].ref = 'other'; })]) {
    const f = fixture(); mutate(f);
    assert.throws(() => correlateProbeNative(f.native, f.plan, f.payload), /runtime\/config|draft\/Start/);
  }
  const f = fixture();
  delete f.plan.task; f.plan.setupUrl = f.config.setupUrl; f.plan.expectedRuntimeId = 'ccarenv_other';
  assert.throws(() => correlateProbeNative(f.native, f.plan, f.payload), /runtime\/config/);
});

test('a complete original public-key file without a final newline remains valid', () => {
  const f = fixture();
  f.updateOutput(output => { for (const record of output.commands.filter(record => ['publicKey', 'after.publicKey'].includes(record.name))) record.stdout = f.payload.ssh.publicKey; });
  assert.equal(correlateProbeNative(f.native, f.plan, f.payload).ssh.publicKey, f.payload.ssh.publicKey);
});

test('real checkout CLI status-first contracts close verified only with successful original evidence and retain blocks', async t => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'probe-real-execution-')));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const cli = fileURLToPath(new URL('../../../bootstrap/cli.mjs', import.meta.url));
  const run = (session, action, args = [], input, expectedExit = 0) => {
    const result = spawnSync(process.execPath, [cli, 'execution', action, '--session', session, ...args], {
      cwd: directory, env: {...process.env, HOME: directory, USERPROFILE: directory},
      input: input === undefined ? undefined : JSON.stringify(input), encoding: 'utf8', timeout: 15000, windowsHide: true
    });
    assert.equal(result.status, expectedExit, result.stderr + result.stdout);
    return JSON.parse(result.stdout);
  };
  const contract = {request: 'Verify this disposable original read-only preflight evidence only.', owner: 'probe-reader', tier: 'tracked',
    requirements: [{id: 'preflight', outcome: 'The original read-only preflight command passed.'}],
    tasks: [{id: 'read', title: 'Check original evidence', owner: 'probe-reader', requires: ['preflight'], deps: []}]};
  const evidence = join(directory, 'original-read.json');
  await writeFile(evidence, JSON.stringify({argv: ['fixture-read'], stdout: 'original', stderr: '', exitCode: 0}));
  const session = 'cloud-probe-' + nonce;
  assert.deepEqual(run(session, 'status'), {status: 'untracked'});
  let row = run(session, 'create', ['--input', '-'], contract);
  row = run(session, 'record', ['--version', String(row.version), '--input', '-'], {type: 'start', id: 'read'});
  row = run(session, 'next');
  row = run(session, 'record', ['--version', String(row.version), '--input', '-'],
    {type: 'verify', id: 'read', exitCode: 0, summary: 'Actual fixture command evidence passed.', files: [evidence]});
  row = run(session, 'next'); assert.equal(row.complete, true);
  run(session, 'finish', ['--version', String(row.version)]);
  assert.equal(run(session, 'status').closed, 'verified');
  const blocked = session + '-failure';
  assert.deepEqual(run(blocked, 'status'), {status: 'untracked'});
  row = run(blocked, 'create', ['--input', '-'], contract);
  row = run(blocked, 'record', ['--version', String(row.version), '--input', '-'], {type: 'start', id: 'read'});
  row = run(blocked, 'record', ['--version', String(row.version), '--input', '-'], {type: 'block', id: 'read',
    owner: 'probe-reader', reason: 'Original fixture failed.', attempts: 'One read.', proof: 'Failure retained.',
    condition: 'Owner reviews the actual failure.', next: 'Return the original failure without verification.'});
  assert.equal(run(blocked, 'next').complete, false);
  assert.equal(run(blocked, 'finish', ['--version', String(row.version)], undefined, 2).complete, false);
  assert.notEqual(run(blocked, 'status').closed, 'verified');
});

test('same-key pin is exclusively new and never changes original trust or config', async t => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'agent-os-probe-pin-'))); t.after(() => rm(directory, {recursive: true, force: true}));
  const f = fixture(), prior = join(directory, 'original-known-hosts'); await writeFile(prior, 'immutable original\n');
  const config = {...f.config, knownHostsFile: prior}, before = JSON.stringify(config);
  const correlated = correlateProbeNative(f.native, f.plan, f.payload);
  const pin = await createAttemptHostPin(config, correlated, directory);
  assert.equal(pin.changed, false);
  assert.equal(await readFile(prior, 'utf8'), 'immutable original\n');
  assert.equal(JSON.stringify(config), before);
  assert.notEqual(pin.knownHostsFile, prior);
  const parts = f.payload.ssh.publicKey.split(' ');
  assert.equal(await readFile(pin.knownHostsFile, 'utf8'), f.config.sshHostKeyAlias + ' ' + parts[0] + ' ' + parts[1] + '\n');
  const second = await createAttemptHostPin(config, correlated, directory);
  assert.notEqual(second.knownHostsFile, pin.knownHostsFile);
});

test('a rotated same-runtime key needs explicit policy and original correlated provenance', async t => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'agent-os-probe-rotation-'))); t.after(() => rm(directory, {recursive: true, force: true}));
  const f = fixture(publicKey(8)), correlated = correlateProbeNative(f.native, f.plan, f.payload);
  const config = {...f.config, expectedSshFingerprint: publicKey(7).fingerprint};
  await assert.rejects(createAttemptHostPin(config, correlated, directory), /pending explicit same-runtime policy/);
  assert.deepEqual(await readdir(directory), []);
  await assert.rejects(createAttemptHostPin({...config, runtimeKeyRefresh: 'authenticated-same-runtime'}, copy(correlated), directory), /original correlated native provenance/);
  const pin = await createAttemptHostPin({...config, runtimeKeyRefresh: 'authenticated-same-runtime'}, correlated, directory);
  assert.equal(pin.changed, true);
  assert.equal(pin.fingerprint, f.payload.ssh.fingerprint);
  assert.equal(pin.previousFingerprint, publicKey(7).fingerprint);
});

test('unknown runtime/config/task or unsafe alias cannot create a host pin even with key-refresh policy', async t => {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'agent-os-probe-refusal-'))); t.after(() => rm(directory, {recursive: true, force: true}));
  const f = fixture(), correlated = correlateProbeNative(f.native, f.plan, f.payload);
  for (const override of [{expectedRuntimeId: 'ccarenv_other'}, {sourceConfig: 'other'}, {previousVersion: 'other'},
    {setupUrl: 'https://chatgpt.com/local/' + turnId}, {sshHostKeyAlias: '*.wildcard'}, {sshHostKeyAlias: 'line\nbreak'}]) {
    await assert.rejects(createAttemptHostPin({...f.config, runtimeKeyRefresh: 'authenticated-same-runtime', ...override}, correlated, directory), /runtime\/config\/task\/alias/);
  }
  assert.deepEqual(await readdir(directory), []);
});
