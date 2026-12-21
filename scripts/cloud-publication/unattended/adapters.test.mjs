import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, mkdir, writeFile, readFile, readdir, rm, realpath} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash,randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { createAdapters } from './adapters.mjs';
import { runLifecycle } from './driver.mjs';
import { defaultSettingsSelectors } from './setup.js';
import {probeSourceChain} from './probe-command.mjs';
import {buildProbe} from './probes.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const previous = 'a'.repeat(40), revision = 'b'.repeat(40), tree = 'c'.repeat(40);
const setupId = '00000000-0000-4000-8000-000000000001';
const freshId = '00000000-0000-4000-8000-000000000002';
const start = 'new complete Start', oldStart = 'previous complete Start';

// Fixtures use no network or browser; the real adapter validation, evidence writes and driver run locally.
async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'cloud-adapters-')));
  t.after(() => rm(root, { recursive: true, force: true }));
  const paths = { stateDirectory: join(root, 'private'), reviewDirectory: join(root, 'reviews'),
    sourceRepository: join(root, 'source'), checkoutRoot: join(root, 'candidates'),
    promotionEnrollment: join(root, 'enrollment.json'), sshConfig: join(root, 'setup.ssh'), knownHostsFile: join(root, 'known_hosts') };
  for (const path of [paths.stateDirectory, paths.reviewDirectory, paths.sourceRepository, join(paths.checkoutRoot, revision)]) {
    await mkdir(path, { recursive: true });
  }
  const semantic = { description: 'Existing private agent-os', branch: 'main', privacy: 'Only me', install: 'Not set',
    publicInternet: true, packageDomains: false, packageDomainsDisabled: true, gitLimitation: false,
    gitLimitationDisabled: true, ssh: true, extraDomains: [], httpPorts: [], secrets: [], variables: [] };
  assert.deepEqual(Object.keys(semantic), Object.keys(defaultSettingsSelectors));
  const algorithm = Buffer.from('ssh-ed25519');
  const key = Buffer.alloc(4 + algorithm.length + 4 + 32);
  key.writeUInt32BE(algorithm.length); algorithm.copy(key, 4); key.writeUInt32BE(32, algorithm.length + 4); key.fill(7, algorithm.length + 8);
  const publicKey = 'ssh-ed25519 ' + key.toString('base64');
  const fingerprint = 'SHA256:' + createHash('sha256').update(key).digest('base64').replace(/=+$/, '');
  const config = { ...paths, repository: 'Amitdvl/agent-os', branch: 'main', operator: 'publisher', reviewer: 'independent-reviewer',
    settings: { ...semantic, private: true, repository: 'Amitdvl/agent-os' }, settingsHash: hash(JSON.stringify(semantic)),
    setupUrl: 'https://chatgpt.com/local/' + setupId, sourceConfig: 'existing-private-config',
    previousRevision: previous, previousVersion: 'v1', previousStartHash: hash(oldStart),
    expectedRuntimeId: 'ccarenv_test', expectedSshFingerprint: fingerprint, sshHostKeyAlias: 'bound-runtime', sshAlias: 'owned-setup',
    bridge: join(root, 'bridge') };
  config.publisherBuildId='e'.repeat(64);
  config.draftSettings = { name: 'agent-os', repositories: [{ full_name: 'Amitdvl/agent-os', branch: 'main' }],
    network_policy: { mode: 'unrestricted' }, pending_runtime_requirements: [], runtime_requirements: {}, secrets: [] };
  const review = { revision, tree, decision: 'ACCEPT', independent: true, reviewer: config.reviewer, receipt: 'original-review.json' };
  await writeFile(join(paths.reviewDirectory, revision + '.json'), JSON.stringify(review));
  await writeFile(paths.promotionEnrollment, JSON.stringify({ repo: 'Amitdvl/agent-os', policy: { mode: 'verified-main', workflowBlob: 'd'.repeat(40) } }));
  await writeFile(paths.sshConfig, 'Owner existing configuration');
  await writeFile(paths.knownHostsFile, 'bound-runtime ' + publicKey + '\n');
  const state = { remote: previous, hash: hash(oldStart), footer: 'All changes saved', time: 1000000,
    main: revision, runtimeId: config.expectedRuntimeId, fingerprint, publicKey, freshVersion: 'v2',observedSetupUrl:config.setupUrl };
  const calls = [], commands = [], proofs = [], correlations = [];
  const ok = stdout => ({ exitCode: 0, stdout, stderr: '' });
  const command = async (file, args, options = {}) => {
    commands.push({ file, args: [...args], options: { ...options } });
    if (file === 'git') {
      const argv = args.slice(3);
      if (argv[0] === 'remote') return ok('https://github.com/Amitdvl/agent-os.git\n');
      if (argv[0] === 'fetch') return ok('');
      if (argv[0] === 'rev-parse') {
        if (argv[1] === 'FETCH_HEAD') return ok(state.main + '\n');
        if (argv[1] === 'HEAD') return ok(revision + '\n');
        if (argv[1] === 'HEAD^{tree}') return ok(tree + '\n');
        if (argv[1] === '--abbrev-ref') return ok('HEAD\n');
        if (argv[1] === revision + '^') return ok(previous + '\n');
      }
      if (argv[0] === 'ls-remote') return ok(state.main + '\trefs/heads/main\n');
      if (argv.includes('status')) return ok('');
      if (argv[0] === 'ls-tree') return ok(''); // This predecessor predates the portable helper.
      if (argv[0] === 'show') return argv[1].endsWith(':scripts/cloud-publication/stage.sh')
        ? ok('set -euo pipefail\n# exact reviewed fixture helper\nprintf "%s\\n" "$1"\n')
        : ok((argv[1].startsWith(previous + ':') ? oldStart : start) + '\n');
      throw Error('Unexpected fixture git command ' + argv.join(' '));
    }
    if (file === 'gh') {
      const endpoint = args.at(-1);
      if (endpoint.endsWith('/git/ref/heads/main')) return ok(JSON.stringify({ object: { sha: state.main } }));
      if (endpoint.includes('/jobs?')) return ok(JSON.stringify({ jobs: ['windows-latest', 'macos-15'].map(platform => ({
        name: 'Validate and test on ' + platform, head_sha: revision, conclusion: 'success', steps: [{ conclusion: 'success' }] })) }));
      return ok(JSON.stringify({ head_sha: revision, head_branch: 'main', event: 'push', conclusion: 'success',
        actor: { login: 'Amitdvl' }, triggering_actor: { login: 'Amitdvl' } }));
    }
    if (file === 'ssh-keygen') return ok('# Host bound-runtime found: line 1\nbound-runtime ' + publicKey + '\n');
    if (file === 'ssh') {
      if (args.includes('apply')) { state.remote = revision; return ok(revision + '\n'); }
      return ok([state.remote, 'work', 'https://github.com/Amitdvl/agent-os.git', '/workspace/agent-os', ''].join('\n'));
    }
    throw Error('Unexpected fixture executable ' + file);
  };
  const status = () => ({ environment_id: state.runtimeId, source_config_id: config.sourceConfig,
    source_config_version_id: 'v1', latest_published_config_version_id: 'v1', spec_revision: 1, observed_spec_revision: 1,
    observations_current: true, connectivity: 'connected', desired_phase: 'running', observed_phase: 'running', failure: null,
    network_policy: { mode: 'unrestricted', state: 'enforced' }, repository_access: 'default',
    runtime_variables: [], secrets: [], outbound_identities: [], portals: [{ port: 22, protocol: 'ssh' }] });
  const ui = () => ({ task: config.setupUrl, hash: state.hash, startText: state.hash === hash(start) ? start : oldStart,
    observedTaskUrl:state.observedSetupUrl,
    settings: structuredClone(semantic), settingsHash: config.settingsHash, footer: state.footer,
    applyDisabled: true, saveDisabled: false });
  const envelope = (plan, payload, fresh) => ({ rawResponse: 'BEGIN_AGENT_OS_' + plan.nonce + '\n' + JSON.stringify(payload) + '\nEND_AGENT_OS_' + plan.nonce,
    payload, task: fresh ? freshId : setupId, taskUrl: 'https://chatgpt.com/local/' + (fresh ? freshId : setupId),
    observedTaskUrl:fresh?'https://chatgpt.com/local/'+freshId:state.observedSetupUrl,turn: 'actual-turn', responseId: 'actual-response' });
  const archive = gzipSync(Buffer.from('{}'), { mtime: 0 });
  let latestResponse, latestProbe,freshOwnership;
  const browser = async (_config, operation, plan, control) => {
    const jobId=randomUUID();
    calls.push(operation);
    assert.equal(Object.hasOwn(plan, 'sshConfig'), false);
    assert.equal(Object.hasOwn(plan, 'knownHostsFile'), false);
    assert.equal(Object.hasOwn(plan, 'reviewDirectory'), false);
    await control?.assertActive?.();
    let result;
    if (operation === 'inspect') result = ui();
    else if (operation === 'probe') {
      // The final assistant item carries only metadata. Observations belong to
      // the independent native fixture records returned by read-primary below.
      latestProbe = { nonce: plan.nonce, kind: 'probe', task: setupId, status: status(),
        draft: { draft_id: 'actual-draft', revision: 1, base_version_id: 'v1',
          start_skill: state.hash === hash(start) ? start : oldStart, install_script: '', ...structuredClone(config.draftSettings) },
        source: { revision: state.remote, branch: 'work', origin: 'https://github.com/Amitdvl/agent-os.git', porcelain: '' },
        ssh: { username: 'agent', port: 22, publicKey: state.publicKey, fingerprint: state.fingerprint } };
      result = envelope(plan, {nonce: plan.nonce, kind: 'probe'}, false);
    }
    else if (operation === 'apply-start') { state.hash = plan.hash; result = ui(); }
    else if (operation === 'publish') {
      state.footer = 'Published';
      result = { ...ui(), witness: { published: true, saveDisabled: true, applyDisabled: true } };
    } else if (operation === 'verify-fresh') result = { ...envelope(plan, { nonce: plan.nonce, kind: 'fresh' }, true),
      startText: start, startHash: hash(start), startedFrom: 'agent-os', applyDisabled: true };
    else if(operation==='read-primary') {
      const record=(kind,value,index)=>{
        const callId='exec-'+index,tool=kind==='status'?'cloud_environment.environment_status':'cloud_environment_onboarding.read_environment_config_draft';
        const content=[{type:'text',text:JSON.stringify(value)}];
        const original={callId,invocation:{server:'codex_apps',tool,arguments:{}},durationMs:1,
          result:{type:'success',structuredContent:value,content,raw:{structuredContent:value,content}}};
        return {kind,taskId:plan.primaryTaskId,turnId:plan.primaryTurnId,callId,groupCallIds:[callId],rawText:JSON.stringify(original),envelope:original};
      };
      result={taskId:plan.primaryTaskId,turnId:plan.primaryTurnId,expected:plan.primaryExpected,coverage:{complete:true},
        records:plan.primaryExpected.draft?[record('status',latestProbe.status,1),record('draft',latestProbe.draft,2),
          {kind:'commands',taskId:plan.primaryTaskId,turnId:plan.primaryTurnId,callId:'exec-3',success:true,
            output:JSON.stringify({nonce:latestProbe.nonce,source:latestProbe.source,ssh:latestProbe.ssh})+'\n'}]:[
          {kind:'commands',output:'BEGIN_AGENT_OS_ARCHIVE_'+latestResponse.payload.nonce+'\n'+JSON.stringify({nonce:latestResponse.payload.nonce,runnerExit:0,archiveBase64:archive.toString('base64'),archiveSha256:hash(archive)})+'\nEND_AGENT_OS_ARCHIVE_'+latestResponse.payload.nonce+'\n'}]};
    }
    else if(operation==='retire-fresh')result={status:'closed',removeCalls:1,modelTurns:0,ownership:plan.retirement.ownership};
    else throw Error('Unexpected fixture browser operation');
    if(operation==='verify-fresh'){
      freshOwnership={tabId:99,workerInstanceId:randomUUID(),buildId:config.publisherBuildId,attemptNonce:plan.attemptNonce,
        freshNonce:plan.nonce,verificationJobId:jobId,url:result.taskUrl,task:result.task,turn:result.turn};
      result.ownership=structuredClone(freshOwnership);
    }
    if(operation==='read-primary'&&!plan.primaryExpected.draft)result.ownership={...freshOwnership,primaryJobId:jobId};
    if(operation==='probe'||operation==='verify-fresh')latestResponse=result;
    const browserReceipt=join(root,'native-'+jobId+'.json');await writeFile(browserReceipt,JSON.stringify({id:jobId,type:'result',ok:true,result}));
    return { ...result, browserReceipt,browserReceiptSha256:hash(await readFile(browserReceipt)),browserJobId:jobId };
  };
  const dependencies = { command, browser, now: () => state.time,
    proof: async value => { proofs.push(value); return { tree, runId: 123, attempt: 1, workflowBlob: 'd'.repeat(40) }; },
    // This is an explicit unit-test boundary, not production correlation proof.
    // The actual original-envelope/command/key correlation is exercised by the
    // separate probe-command.test.mjs suite, included in the root aggregator.
    correlateProbeNative: (native, plan, metadata) => {
      assert.deepEqual(native.expected, {status:1,draft:1,commands:1});
      assert.equal(native.taskId, setupId);
      assert.equal(native.turnId, latestResponse.turn);
      assert.deepEqual(metadata, {nonce:plan.nonce,kind:'probe'});
      assert.equal(plan.nonce, latestProbe.nonce);
      assert.deepEqual(native.records.map(record=>record.kind), ['status','draft','commands']);
      for(const record of native.records) {
        assert.equal(record.taskId,native.taskId);
        assert.equal(record.turnId,native.turnId);
      }
      const [statusRecord,draftRecord,commandRecord]=native.records;
      const originalCommand=JSON.parse(commandRecord.output);
      assert.equal(commandRecord.success,true);
      assert.equal(originalCommand.nonce,plan.nonce);
      correlations.push({taskId:native.taskId,turnId:native.turnId,nonce:plan.nonce,expected:structuredClone(native.expected)});
      return {payload:{...metadata,task:native.taskId,status:structuredClone(statusRecord.envelope.result.structuredContent),
        draft:structuredClone(draftRecord.envelope.result.structuredContent),source:originalCommand.source,ssh:originalCommand.ssh},
        provenance:{kind:'explicit-adapter-unit-correlator-stub',taskId:native.taskId,turnId:native.turnId,nonce:plan.nonce}};
    },
    validateFresh: async (payload, plan, primaryUI) => {
      assert.equal(primaryUI.task, payload.task);
      assert.equal(primaryUI.startHash, plan.startHash);
      assert.equal(primaryUI.startText, start);
      assert.equal(primaryUI.footer, 'Started from agent-os');
      assert.equal(primaryUI.nonce, payload.nonce);
      return { nonce: plan.nonce, task: payload.task, sourceConfig: plan.sourceConfig, sourceVersion: state.freshVersion,
        latestVersion: state.freshVersion, revision: plan.revision, startHash: plan.startHash, arms: 8,
        trials: Array.from({ length: 8 }, (_, i) => ({ id: 'arm-' + i, accepted: true, exitCode: 0 })), clean: true,
        pristine: true, primary: { before: { original: true }, after: { original: true } }, executionHelp: true,
        executionStatus: true, contextHelp: true, checkoutCli: true, connected: true, current: true,
        beforeRevision: plan.revision, afterRevision: plan.revision, beforeClean: true, afterClean: true,
        files: { 'original.stdout': 'fixture original\n' }, primaryArtifact: primaryUI };
    } };
  const make = () => createAdapters(config, dependencies);
  const makePlan = discovered => ({ ...config, ...discovered, nonce: '00000000-0000-4000-8000-000000000003',
    task: { id: setupId }, sourceConfig: config.sourceConfig, previousVersion: config.previousVersion,
    previousRevision: config.previousRevision, previousStartHash: config.previousStartHash });
  return { root, config, state, calls, commands, proofs, correlations, dependencies, make, makePlan, review, archive };
}

test('production adapters complete one driver lifecycle with two setup probes and one immutable fresh task', async t => {
  const f = await fixture(t);
  const adapters = f.make();
  const result = await runLifecycle(f.config, adapters);
  assert.equal(result.status, 'verified', JSON.stringify(result));
  assert.equal(result.publicationVersion, 'v2');
  assert.equal(f.calls.filter(op => op === 'probe').length, 2);
  assert.equal(f.calls.filter(op => op === 'publish').length, 1);
  assert.equal(f.calls.filter(op => op === 'verify-fresh').length, 1);
  assert.equal(f.correlations.length,2);
  assert(f.correlations.every(row=>row.taskId===setupId&&row.nonce&&row.turnId==='actual-turn'));
  const journal = JSON.parse(await readFile(join(f.config.stateDirectory, 'journal.json')));
  const beforeCalls = f.calls.length;
  const fresh = await adapters.verifyFresh({ ...journal.plan, publication: journal.publication });
  assert.equal(fresh.primary, true);
  assert.equal(fresh.attemptNonce, journal.nonce);
  assert.equal(f.calls.length, beforeCalls);
  const full = JSON.parse(await readFile(fresh.receipt));
  assert.deepEqual(full.primary.before, { original: true });
  const archiveNames = (await readdir(adapters.evidenceDirectory)).filter(name => name.endsWith('.gz'));
  assert.equal(archiveNames.length, 1);
  assert.deepEqual(await readFile(join(adapters.evidenceDirectory, archiveNames[0])), f.archive);
});

test('an original fresh native receipt changed during primary collection prevents retirement',async t=>{
  const f=await fixture(t),original=f.dependencies.browser;let verificationReceipt;
  f.dependencies.browser=async(...args)=>{
    if(args[1]==='read-primary'&&verificationReceipt)await writeFile(verificationReceipt,'{"incorrect":true}');
    const value=await original(...args);
    if(args[1]==='verify-fresh')verificationReceipt=value.browserReceipt;
    return value;
  };
  const result=await runLifecycle(f.config,f.make());
  assert.equal(result.status,'pending');assert.equal(f.calls.filter(name=>name==='retire-fresh').length,0);
  assert.equal(await readFile(verificationReceipt,'utf8'),'{"incorrect":true}');
});

test('late cleanup evidence drift preserves the already accepted publication and original hashes',async t=>{
  const f=await fixture(t),adapters=f.make(),original=adapters.retireFresh;let acceptance,originalBytes;
  adapters.retireFresh=async(plan,control)=>{
    acceptance=plan.acceptance.path;originalBytes=await readFile(acceptance);
    await writeFile(plan.fresh.retirement.evidence[4].path,'changed after acceptance');
    return original(plan,control);
  };
  const result=await runLifecycle(f.config,adapters);
  assert.equal(result.status,'verified');assert.equal(result.retirement.status,'pending');
  assert.equal(f.calls.filter(name=>name==='retire-fresh').length,0);
  assert.deepEqual(await readFile(acceptance),originalBytes);
});

test('minimal fresh marker binds controller-known page identity without a model task ID',async t=>{
  const f=await fixture(t),browser=f.dependencies.browser;let marker;
  f.dependencies.browser=async(...args)=>{
    const result=await browser(...args);
    if(args[1]==='verify-fresh') {marker=structuredClone(result.payload);assert.equal(result.task,freshId);}
    return result;
  };
  const result=await runLifecycle(f.config,f.make());
  assert.equal(result.status,'verified');assert.equal(marker.kind,'fresh');
  assert.deepEqual(Object.keys(marker).sort(),['kind','nonce']);
});

test('forged model task and mismatched actual fresh native task cannot receive publication credit',async t=>{
  for(const defect of ['model-task','native-task']) {
    const f=await fixture(t),browser=f.dependencies.browser;
    f.dependencies.browser=async(...args)=>{
      const result=await browser(...args);
      if(defect==='model-task'&&args[1]==='verify-fresh') {
        result.payload.task=setupId;
        result.rawResponse='BEGIN_AGENT_OS_'+result.payload.nonce+'\n'+JSON.stringify(result.payload)+'\nEND_AGENT_OS_'+result.payload.nonce;
      }
      if(defect==='native-task'&&args[1]==='read-primary'&&args[2].primaryExpected.status===2)result.taskId=setupId;
      return result;
    };
    const result=await runLifecycle(f.config,f.make());
    assert.equal(result.status,'pending',defect);assert.equal(f.calls.filter(op=>op==='publish').length,1);
    assert.equal(f.calls.filter(op=>op==='verify-fresh').length,1);
  }
});

test('fresh DOM and strict SSH occur each inspect while bounded primary probes are cached for at most five minutes', async t => {
  const f = await fixture(t), adapters = f.make();
  await adapters.discover();
  await adapters.inspect();
  await adapters.inspect();
  assert.deepEqual(f.calls, ['inspect', 'probe', 'read-primary', 'inspect']);
  assert.equal(f.commands.filter(command => command.file === 'ssh').length, 2);
  f.state.time += 300000;
  await adapters.inspect();
  assert.equal(f.calls.filter(op => op === 'probe').length, 2);
  for (const command of f.commands.filter(command => command.file === 'ssh')) {
    assert(command.args.includes('StrictHostKeyChecking=yes'));
    assert(command.args.includes('UserKnownHostsFile=' + f.config.knownHostsFile));
    assert(command.args.includes('HostKeyAlias=' + f.config.sshHostKeyAlias));
    assert(command.args.includes('UpdateHostKeys=no'));
    assert(command.args.includes('GlobalKnownHostsFile=none'));
    assert.equal(command.options.timeout, 120000);
  }
});

test('approved local setup query keeps observed provenance through probe and canonical primary collection',async t=>{
  for(const rawRoute of [false,true]){
    const f=await fixture(t);f.state.observedSetupUrl=f.config.setupUrl+'?hostId=local';
    const original=f.dependencies.browser,primaryPlans=[];
    f.dependencies.browser=async(...args)=>{
      if(args[1]==='read-primary'){
        assert.equal(f.commands.some(command=>command.file==='ssh'),false);
        primaryPlans.push(structuredClone(args[2]));
      }
      const result=await original(...args);
      if(rawRoute&&args[1]==='probe')result.taskUrl=f.state.observedSetupUrl;
      return result;
    };
    const adapters=f.make();await adapters.discover();const current=await adapters.inspect();
    assert.deepEqual(f.calls,['inspect','probe','read-primary']);assert.equal(f.correlations.length,1);
    assert.equal(primaryPlans.length,1);assert.equal(primaryPlans[0].readTaskUrl,f.config.setupUrl);
    assert.equal(primaryPlans[0].primaryTaskId,setupId);assert.equal(primaryPlans[0].primaryTurnId,'actual-turn');
    assert.equal(current.task.url,f.config.setupUrl);assert.equal(f.commands.filter(command=>command.file==='ssh').length,1);
    const leaf=(await readdir(adapters.evidenceDirectory)).find(name=>name.endsWith('browser-probe.json'));
    const receipt=JSON.parse(await readFile(join(adapters.evidenceDirectory,leaf)));
    assert.equal(receipt.observedTaskUrl,f.state.observedSetupUrl);
    assert.equal(receipt.taskUrl,rawRoute?f.state.observedSetupUrl:f.config.setupUrl);
  }
});

test('unsupported setup queries or fragments fail before any probe, primary collection or SSH',async t=>{
  for(const suffix of ['?hostId=foreign','?hostId=local&extra=1','?hostId=local#extra','#extra','?other=1']){
    const f=await fixture(t);f.state.observedSetupUrl=f.config.setupUrl+suffix;
    const adapters=f.make();await adapters.discover();
    await assert.rejects(adapters.inspect(),/Visible setup task/);
    assert.deepEqual(f.calls,['inspect']);assert.equal(f.correlations.length,0);
    assert.equal(f.commands.some(command=>command.file==='ssh'),false);
  }
});

test('probe URL provenance is independently checked before raw primary collection or SSH',async t=>{
  for(const suffix of ['?other=1','#extra','?hostId=local#extra']){
    const f=await fixture(t),original=f.dependencies.browser;
    f.dependencies.browser=async(...args)=>{
      const result=await original(...args);
      if(args[1]==='probe')result.observedTaskUrl=f.config.setupUrl+suffix;
      return result;
    };
    const adapters=f.make();await adapters.discover();
    await assert.rejects(adapters.inspect(),/response\/task\/turn identity/);
    assert.deepEqual(f.calls,['inspect','probe']);assert.equal(f.correlations.length,0);
    assert.equal(f.commands.some(command=>command.file==='ssh'),false);
  }
});

test('fresh ordinary task URLs remain canonical and cannot inherit the setup query exception',async t=>{
  const f=await fixture(t),original=f.dependencies.browser;
  f.dependencies.browser=async(...args)=>{
    const result=await original(...args);
    if(args[1]==='verify-fresh')result.observedTaskUrl=result.taskUrl+'?hostId=local';
    return result;
  };
  const result=await runLifecycle(f.config,f.make());
  assert.equal(result.status,'pending');assert.equal(f.calls.filter(operation=>operation==='verify-fresh').length,1);
  assert.equal(f.calls.filter(operation=>operation==='read-primary').length,2);
});

test('an original-probe correlator refusal stops the adapter before any SSH connection', async t => {
  const f=await fixture(t);
  f.dependencies.correlateProbeNative=(native,plan,metadata)=>{
    assert.deepEqual(native.expected,{status:1,draft:1,commands:1});
    assert.equal(native.taskId,setupId);
    assert.equal(metadata.nonce,plan.nonce);
    throw Error('Original native probe correlation rejected this occurrence');
  };
  const adapters=f.make();await adapters.discover();
  await assert.rejects(adapters.inspect(),/Original native probe correlation rejected/);
  assert.equal(f.commands.some(command=>command.file==='ssh'),false);
  assert.equal(f.calls.includes('publish'),false);
});

test('single Start Apply invalidates the cached primary probe without launching another fresh task', async t => {
  const f = await fixture(t), adapters = f.make();
  const plan = f.makePlan(await adapters.discover());
  await adapters.inspect(); await adapters.sshStage(plan);
  await adapters.applyStart(plan);
  const current = await adapters.inspect();
  assert.equal(current.hash, hash(start));
  assert.equal(f.calls.filter(op => op === 'probe').length, 2);
  assert.equal(f.calls.filter(op => op === 'apply-start').length, 1);
  assert.equal(f.calls.includes('verify-fresh'), false);
});

test('compact probe availability follows current Git blobs before stage and after Apply, not target presence',async t=>{
  const f=await fixture(t),original=f.dependencies.command,observed=[];
  const chain=probeSourceChain();
  f.dependencies.command=async(file,args,options)=>{
    const argv=args.slice(3),entry=chain.find(row=>argv.at(-1)===row.path||argv.at(-1)?.endsWith(':'+row.path));
    if(file==='git'&&entry&&argv[0]==='ls-tree')return {exitCode:0,stderr:'',stdout:argv[1]===revision?'100644 blob '+'d'.repeat(40)+'\t'+entry.path+'\n':''};
    if(file==='git'&&entry&&argv[0]==='show')return {exitCode:0,stderr:'',stdout:entry.source};
    return original(file,args,options);
  };
  f.dependencies.buildProbe=(plan,nonce)=>{observed.push({revision:plan.currentRevision,compact:plan.probeHelperInSource});return buildProbe(plan,nonce);};
  const adapters=f.make(),plan=f.makePlan(await adapters.discover());
  await adapters.inspect();await adapters.sshStage(plan);await adapters.applyStart(plan);await adapters.inspect();
  assert.deepEqual(observed,[{revision:previous,compact:false},{revision,compact:true}]);
});

test('a missing, redirected or changed current helper-chain blob retains embedded probe fallback',async t=>{
  for(const defect of ['missing-runner','symlink-runner','changed-module']) {
    const f=await fixture(t),original=f.dependencies.command,chain=probeSourceChain();let selected;
    f.dependencies.command=async(file,args,options)=>{
      const argv=args.slice(3),entry=chain.find(row=>argv.at(-1)===row.path||argv.at(-1)?.endsWith(':'+row.path));
      if(file==='git'&&entry&&argv[0]==='ls-tree')return {exitCode:0,stderr:'',stdout:defect==='missing-runner'&&entry.path.endsWith('/run-probe.mjs')?'':(defect==='symlink-runner'&&entry.path.endsWith('/run-probe.mjs')?'120000':'100644')+' blob '+'d'.repeat(40)+'\t'+entry.path+'\n'};
      if(file==='git'&&entry&&argv[0]==='show')return {exitCode:0,stderr:'',stdout:defect==='changed-module'&&entry.path.endsWith('/probe-command.mjs')?entry.source+'\n// different blob\n':entry.source};
      return original(file,args,options);
    };
    f.dependencies.buildProbe=(plan,nonce)=>{selected=plan.probeHelperInSource;return buildProbe(plan,nonce);};
    const adapters=f.make();await adapters.discover();await adapters.inspect();assert.equal(selected,false,defect);
  }
});

test('revocation before a write prevents both browser publication and source staging effects', async t => {
  const f = await fixture(t), adapters = f.make();
  const plan = f.makePlan(await adapters.discover());
  await adapters.inspect();
  const control = { assertActive: async () => { throw Error('revoked'); } };
  await assert.rejects(adapters.sshStage(plan, control), /revoked/);
  assert.equal(f.state.remote, previous);
  assert.equal(f.calls.includes('publish'), false);
});

for (const [name, mutate] of [
  ['reviewer mismatch', f => { f.review.reviewer = 'other'; }],
  ['review tree mismatch', f => { f.review.tree = previous; }],
  ['review revision mismatch', f => { f.review.revision = previous; }],
  ['self-generated review', f => { f.review.independent = false; }],
  ['missing acceptance', f => { f.review.decision = 'HOLD'; }],
]) test(`discovery refuses ${name} before any browser or SSH operation`, async t => {
  const f = await fixture(t);
  mutate(f);
  await writeFile(join(f.config.reviewDirectory, revision + '.json'), JSON.stringify(f.review));
  await assert.rejects(f.make().discover(), /acceptance/);
  assert.equal(f.calls.length, 0);
  assert.equal(f.commands.some(command => command.file === 'ssh'), false);
});

test('an exact hosted proof mismatch is retained and cannot be relabeled as reviewed source', async t => {
  const f = await fixture(t);
  f.dependencies.proof = async () => ({ tree: previous, runId: 123, attempt: 1 });
  const adapters = f.make();
  await assert.rejects(adapters.discover(), /proof mismatch/);
  assert.equal(f.calls.length, 0);
});

test('failed strict SSH preserves full command streams/exit and does not scan, repin or publish', async t => {
  const f = await fixture(t), original = f.dependencies.command;
  f.dependencies.command = async (file, args, options) => file === 'ssh'
    ? { exitCode: 255, stdout: 'original ssh stdout', stderr: 'Host key verification failed.' } : original(file, args, options);
  const adapters = f.make(); await adapters.discover();
  await assert.rejects(adapters.inspect(), error => {
    assert.equal(error.exitCode, 255);
    assert.equal(error.stdout, 'original ssh stdout');
    assert.equal(error.stderr, 'Host key verification failed.');
    return true;
  });
  assert.equal(f.calls.includes('publish'), false);
  assert.equal(f.commands.some(command => command.file === 'ssh-keyscan'), false);
  assert.equal(await readFile(f.config.knownHostsFile, 'utf8'), 'bound-runtime ' + f.state.publicKey + '\n');
});

test('changed primary runtime identity fails before opening SSH', async t => {
  const f = await fixture(t), adapters = f.make();
  await adapters.discover(); f.state.runtimeId = 'ccarenv_other';
  await assert.rejects(adapters.inspect(), /Runtime\/key identity changed/);
  assert.equal(f.commands.some(command => command.file === 'ssh'), false);
});

test('changed primary host key is never silently trusted', async t => {
  const f = await fixture(t), adapters = f.make();
  await adapters.discover(); f.state.fingerprint = 'SHA256:' + 'A'.repeat(43);
  await assert.rejects(adapters.inspect(), /fingerprint/);
  assert.equal(f.commands.some(command => command.file === 'ssh'), false);
});

test('known-hosts or SSH-config drift within the operation causes pending without another connection', async t => {
  const f = await fixture(t), adapters = f.make();
  await adapters.discover(); await adapters.inspect();
  const beforeSsh = f.commands.filter(command => command.file === 'ssh').length;
  await writeFile(f.config.sshConfig, 'changed third-party configuration');
  await assert.rejects(adapters.inspect(), /trust changed/);
  assert.equal(f.commands.filter(command => command.file === 'ssh').length, beforeSsh);
});

test('uncontrolled remote advance is rejected instead of granting journal staging credit', async t => {
  const f = await fixture(t), adapters = f.make();
  await adapters.discover(); await adapters.inspect(); f.state.remote = revision;
  await assert.rejects(adapters.inspect(), /not journal-staged/);
});

test('snapshot/fresh failure cannot be retried on the same production adapter instance', async t => {
  const f = await fixture(t), original = f.dependencies.browser;
  f.dependencies.browser = async (config, operation, plan, control) => {
    if (operation === 'verify-fresh') throw Error('uncertain disconnected fresh verification');
    return original(config, operation, plan, control);
  };
  const adapters = f.make(), plan = f.makePlan(await adapters.discover());
  await adapters.inspect(); await adapters.sshStage(plan); await adapters.applyStart(plan); await adapters.inspect();
  await assert.rejects(adapters.snapshot(plan), /uncertain disconnected/);
  await assert.rejects(adapters.snapshot(plan), /already attempted/);
  assert.equal(f.calls.filter(op => op === 'publish').length, 1);
});

test('version advancement without matching actual fresh primary proof is rejected by the validator and never accepted', async t => {
  const f = await fixture(t);
  f.dependencies.validateFresh = async () => { throw Error('pristine source is stale'); };
  const adapters = f.make(), plan = f.makePlan(await adapters.discover());
  await adapters.inspect(); await adapters.sshStage(plan); await adapters.applyStart(plan); await adapters.inspect();
  await assert.rejects(adapters.snapshot(plan), /source is stale/);
  await assert.rejects(adapters.verifyFresh({ ...plan, publication: { version: 'v2' } }), /No matching/);
  assert.equal(f.calls.filter(op => op === 'verify-fresh').length, 1);
});

test('verifyFresh refuses changed original receipt bytes without launching another task', async t => {
  const f = await fixture(t), adapters = f.make(), plan = f.makePlan(await adapters.discover());
  await adapters.inspect(); await adapters.sshStage(plan); await adapters.applyStart(plan); await adapters.inspect();
  const publication = (await adapters.snapshot(plan)).witness;
  const proof = await adapters.verifyFresh({ ...plan, publication });
  await writeFile(proof.receipt, '{}');
  const count = f.calls.length;
  await assert.rejects(adapters.verifyFresh({ ...plan, publication }), /evidence changed/);
  assert.equal(f.calls.length, count);
});

test('semantic settings must be complete and exact before any adapter command can run', async t => {
  const f = await fixture(t);
  delete f.config.settings.packageDomainsDisabled;
  assert.throws(() => f.make(), /settings hash/);
  assert.equal(f.commands.length, 0);
});

test('idle discovery at the already accepted revision uses its exact parent only for trust replay, without opening a browser', async t => {
  const f = await fixture(t);
  f.config.previousRevision = revision;
  f.config.previousStartHash = hash(start);
  const result = await f.make().discover();
  assert.equal(result.revision, revision);
  assert.equal(f.proofs[0].previous, previous);
  assert.equal(f.calls.length, 0);
});

test('dirty candidate or main drift is refused before promotion trust or UI work', async t => {
  const f = await fixture(t), original = f.dependencies.command;
  f.dependencies.command = async (file, args, options) => file === 'git' && args.includes('status')
    ? { exitCode: 0, stdout: '?? unrelated-cache\n', stderr: '' } : original(file, args, options);
  await assert.rejects(f.make().discover(), /clean detached/);
  assert.equal(f.proofs.length, 0);
  assert.equal(f.calls.length, 0);
});

test('a substituted response payload cannot replace its original nonce-delimited model/tool response', async t => {
  const f = await fixture(t), original = f.dependencies.browser;
  f.dependencies.browser = async (...args) => {
    const value = await original(...args);
    if (args[1] === 'probe') value.payload.task = freshId;
    return value;
  };
  const adapters = f.make(); await adapters.discover();
  await assert.rejects(adapters.inspect(), /differs from supplied payload/);
  assert.equal(f.commands.some(command => command.file === 'ssh'), false);
});

test('the exact known-hosts key must match the primary complete public key, not just a configured fingerprint string', async t => {
  const f = await fixture(t), original = f.dependencies.command;
  f.dependencies.command = async (file, args, options) => file === 'ssh-keygen'
    ? { exitCode: 0, stdout: 'bound-runtime ssh-ed25519 unrelated-key\n', stderr: '' } : original(file, args, options);
  const adapters = f.make(); await adapters.discover();
  await assert.rejects(adapters.inspect(), /complete key/);
  assert.equal(f.commands.some(command => command.file === 'ssh'), false);
});

test('clock rollback invalidates the primary cache instead of extending its five-minute freshness', async t => {
  const f = await fixture(t), adapters = f.make();
  await adapters.discover(); await adapters.inspect();
  f.state.time -= 1000;
  await adapters.inspect();
  assert.equal(f.calls.filter(operation => operation === 'probe').length, 2);
});

test('revocation after the one save leaves the operation pending before any fresh task and cannot trigger a second save', async t => {
  const f = await fixture(t), original = f.dependencies.browser;
  let revoked = false;
  f.dependencies.browser = async (...args) => {
    const result = await original(...args);
    if (args[1] === 'publish') revoked = true;
    return result;
  };
  const adapters = f.make(), plan = f.makePlan(await adapters.discover());
  await adapters.inspect(); await adapters.sshStage(plan); await adapters.applyStart(plan); await adapters.inspect();
  const control = { assertActive: async () => { if (revoked) throw Error('revoked after publication'); } };
  await assert.rejects(adapters.snapshot(plan, control), /revoked after publication/);
  assert.equal(f.calls.filter(operation => operation === 'publish').length, 1);
  assert.equal(f.calls.includes('verify-fresh'), false);
  await assert.rejects(adapters.snapshot(plan, control), /already attempted/);
});

test('a second real source review is required if the independently stored review is changed between discoveries', async t => {
  const f = await fixture(t), adapters = f.make();
  await adapters.discover();
  await writeFile(join(f.config.reviewDirectory, revision + '.json'), JSON.stringify({ ...f.review, decision: 'HOLD' }));
  await assert.rejects(adapters.discover(), /acceptance/);
  assert.equal(f.calls.length, 0);
});

test('an additional key under the same host alias cannot widen the exact trusted runtime-key binding', async t => {
  const f = await fixture(t), original = f.dependencies.command;
  f.dependencies.command = async (file, args, options) => file === 'ssh-keygen'
    ? { exitCode: 0, stdout: 'bound-runtime ' + f.state.publicKey + '\nbound-runtime ssh-ed25519 other-key\n', stderr: '' }
    : original(file, args, options);
  const adapters = f.make(); await adapters.discover();
  await assert.rejects(adapters.inspect(), /complete key/);
  assert.equal(f.commands.some(command => command.file === 'ssh'), false);
});
