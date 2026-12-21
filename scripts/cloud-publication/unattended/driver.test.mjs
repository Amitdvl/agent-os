import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, writeFile, readdir, rm, mkdir, realpath} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { runLifecycle } from './driver.mjs';

const previous = 'a'.repeat(40);
const revision = 'b'.repeat(40);
const tree = 'c'.repeat(40);
const start = 'Exact new Start\n';
const digest = text => createHash('sha256').update(text).digest('hex');
const startHash = digest(start.slice(0, -1));
const previousStartHash = digest('Previous Start');
const taskId = '00000000-0000-4000-8000-000000000001';
const setupUrl = `https://chatgpt.com/local/${taskId}`;

// Each fixture owns only a disposable private state directory and deterministic primary adapter doubles.
async function fixture(t, options = {}) {
  const stateDirectory = await realpath(await mkdtemp(resolve(tmpdir(), 'cloud-lifecycle-test-')));
  t.after(() => rm(stateDirectory, { recursive: true, force: true }));
  const settings = { repository: 'Amitdvl/agent-os', branch: 'main', private: true, install: '', network: 'unchanged' };
  const config = { stateDirectory, repository: 'Amitdvl/agent-os', branch: 'main', setupUrl, settings,
    operator: 'publisher', sourceConfig: 'existing-private-config', previousRevision: previous, previousVersion: 'v1',
    previousStartHash, revision, ...options };
  const discovery = { revision, tree, checkout: { revision, tree, clean: true, detached: true },
    main: { repository: 'Amitdvl/agent-os', branch: 'main', revision },
    ci: { revision, conclusion: 'success', ownerVerified: true, workflowVerified: true, receipt: 'owner-main-ci.json',
      jobs: [{ platform: 'windows', conclusion: 'success' }, { platform: 'macos', conclusion: 'success' }] },
    review: { revision, tree, decision: 'ACCEPT', independent: true, reviewer: 'independent-reviewer', receipt: 'review.json' },
    reviewSha256: 'd'.repeat(64), start, startHash, previousStartHash };
  const state = { revision: previous, hash: previousStartHash, version: 'v1', freshVersion: 'v2' };
  const calls = [];
  const primary = () => ({ ready: true, hash: state.hash, settings: structuredClone(settings), task: { id: taskId, url: setupUrl,
    sourceConfig: config.sourceConfig, sourceVersion: state.version, latestVersion: state.version, baseVersion: state.version,
    runtimeId: 'bound-runtime', revision: state.revision, clean: true } });
  const adapters = {
    async discover() { calls.push('discover'); return structuredClone(discovery); },
    async inspect() { calls.push('inspect'); return primary(); },
    async sshStage(plan) {
      calls.push('sshStage'); state.revision = plan.revision;
      return { revision: state.revision, clean: true, exitCode: 0, receipt: 'stage.json' };
    },
    async applyStart(plan) {
      calls.push('applyStart'); state.hash = plan.startHash;
      return { applied: true, hash: state.hash };
    },
    async snapshot(plan) {
      calls.push('snapshot');
      return { published: true, hash: plan.startHash, task: { id: taskId }, witness: { attemptNonce: plan.nonce,
        taskId, sourceConfig: config.sourceConfig, previousVersion: plan.previousVersion, version: state.freshVersion, receipt: 'primary-publication.json' } };
    },
    async verifyFresh(plan) {
      calls.push('verifyFresh');
      return { task: 'independent-fresh-task', attemptNonce: plan.nonce, sourceConfig: config.sourceConfig,
        sourceVersion: state.freshVersion, latestVersion: state.freshVersion, revision: plan.revision,
        clean: true, startHash: plan.startHash, receipt: 'primary-fresh-receipts.json', arms: 8, executionHelp: true,
        trials: Array.from({ length: 8 }, (_, i) => ({ id: `case-${i}`, accepted: true, exitCode: 0 })),
        pristine: true, primary: true, executionStatus: true, contextHelp: true, checkoutCli: true, connected: true,
        current: true, beforeRevision: plan.revision, afterRevision: plan.revision, beforeClean: true, afterClean: true };
    },
    async retireFresh(plan){
      calls.push('retireFresh');
      const accepted=JSON.parse(await readFile(plan.acceptance.path));
      assert.equal(accepted.status,'verified');assert.equal(accepted.publication.version,state.freshVersion);
      assert.equal(accepted.retirement.status,'pending');assert.equal(accepted.retirement.recovery.acceptancePath,plan.acceptance.path);
      return {status:'closed',removeCalls:1,modelTurns:0};
    },
  };
  return { config, adapters, calls, state, discovery, primary, journal: async () => JSON.parse(await readFile(resolve(stateDirectory, 'journal.json'), 'utf8')) };
}

test('one attributable publication preserves durable generations and verified pinned repeats call no adapter', async t => {
  const f = await fixture(t);
  const result = await runLifecycle(f.config, f.adapters);
  assert.equal(result.status, 'verified');
  assert.equal(result.publicationVersion, 'v2');
  assert.equal(f.calls.filter(x => x === 'snapshot').length, 1);
  const journal = await f.journal();
  assert.equal(journal.snapshotAttempted, true);
  assert.equal(journal.plan.nonce, journal.nonce);
  assert.equal(journal.planSha256, digest(JSON.stringify(journal.plan, null, 2) + '\n'));
  for (const event of journal.events) assert.equal(digest(await readFile(event.path)), event.sha256);
  const generations = (await readdir(resolve(f.config.stateDirectory, 'attempts', journal.nonce))).filter(x => x.startsWith('journal-'));
  assert.equal(generations.length, journal.generation);
  f.calls.length = 0;
  assert.equal((await runLifecycle(f.config, f.adapters)).idempotent, true);
  assert.deepEqual(f.calls, []);
  assert.equal((await readdir(f.config.stateDirectory)).includes('writer.lock'), false);
});

test('cleanup uncertainty or STOP preserves the accepted publication and never replays cleanup or save',async t=>{
  for(const failure of ['uncertain-close','STOP']){
    const f=await fixture(t);let acceptedPath,acceptedBytes;
    f.adapters.retireFresh=async(plan,control)=>{
      f.calls.push('retireFresh');acceptedPath=plan.acceptance.path;acceptedBytes=await readFile(acceptedPath);
      assert.equal(JSON.parse(acceptedBytes).status,'verified');
      const accepted=JSON.parse(acceptedBytes);assert.equal(accepted.retirement.status,'pending');
      assert.equal(accepted.retirement.recovery.acceptancePath,acceptedPath);
      if(failure==='STOP'){await writeFile(resolve(f.config.stateDirectory,'STOP'),'Owner paused after acceptance');await control.assertActive();}
      throw Error('Close acknowledgement uncertain; original artifacts retained');
    };
    const result=await runLifecycle(f.config,f.adapters);
    assert.equal(result.status,'verified');assert.equal(result.retirement.status,'pending');
    assert.deepEqual(await readFile(acceptedPath),acceptedBytes);assert.equal((await f.journal()).status,'verified');
    if(failure==='STOP')await rm(resolve(f.config.stateDirectory,'STOP'));
    f.calls.length=0;const repeated=await runLifecycle(f.config,f.adapters);
    assert.equal(repeated.retirement.status,'pending');assert.deepEqual(f.calls,[]);
  }
});

test('an unpinned verified repeat uses one deterministic discovery and no UI, SSH or model adapter', async t => {
  const f = await fixture(t, { revision: undefined });
  assert.equal((await runLifecycle(f.config, f.adapters)).status, 'verified');
  f.calls.length = 0;
  assert.equal((await runLifecycle(f.config, f.adapters)).idempotent, true);
  assert.deepEqual(f.calls, ['discover']);
});

test('exclusive writer spans the pending snapshot and rejects a concurrent process without editing its journal', async t => {
  const f = await fixture(t);
  let release;
  let entered;
  const atSnapshot = new Promise(resolve => { entered = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  const original = f.adapters.snapshot;
  f.adapters.snapshot = async plan => { entered(); await gate; return original(plan); };
  const first = runLifecycle(f.config, f.adapters);
  await atSnapshot;
  const before = await readFile(resolve(f.config.stateDirectory, 'journal.json'));
  assert.equal((await runLifecycle(f.config, f.adapters)).status, 'busy');
  assert.deepEqual(await readFile(resolve(f.config.stateDirectory, 'journal.json')), before);
  release();
  assert.equal((await first).status, 'verified');
});

test('a retained process lock is never retired based on PID or age', async t => {
  const f = await fixture(t);
  await writeFile(resolve(f.config.stateDirectory, 'writer.lock'), '{"pid":0,"nonce":"old"}');
  assert.equal((await runLifecycle(f.config, f.adapters)).status, 'busy');
  assert.deepEqual(f.calls, []);
  assert.equal(await readFile(resolve(f.config.stateDirectory, 'writer.lock'), 'utf8'), '{"pid":0,"nonce":"old"}');
});

test('same revision with a different saved baseline Start remains a genuine pending failure', async t => {
  const f = await fixture(t, { previousRevision: revision });
  assert.equal((await runLifecycle(f.config, f.adapters)).status, 'pending');
  assert.equal(f.calls.includes('inspect'), false);
});

test('a qualified first idle baseline creates no publication journal and a later exact successor still completes', async t => {
  const f = await fixture(t, { revision: undefined });
  const successor = structuredClone(f.discovery);
  Object.assign(f.discovery, { revision: previous, start: 'Previous Start', startHash: previousStartHash });
  f.discovery.checkout.revision = previous;
  f.discovery.main.revision = previous;
  f.discovery.ci.revision = previous;
  f.discovery.review.revision = previous;
  for (let idlePoll = 0; idlePoll < 2; idlePoll++) {
    f.calls.length = 0;
    const current = await runLifecycle(f.config, f.adapters);
    assert.deepEqual(current, { status: 'current', phase: 'idle', revision: previous, idempotent: true,
      evidencePath: 'owner-main-ci.json' });
    assert.deepEqual(f.calls, ['discover']);
    assert.deepEqual(await readdir(f.config.stateDirectory), []);
  }
  Object.assign(f.discovery, successor);
  f.calls.length = 0;
  const published = await runLifecycle(f.config, f.adapters);
  assert.equal(published.status, 'verified');
  assert.equal(published.publicationVersion, 'v2');
  assert.equal(f.calls.filter(name => name === 'snapshot').length, 1);
  assert.equal(f.calls.filter(name => name === 'verifyFresh').length, 1);
  assert.equal((await f.journal()).predecessor, undefined);
});

test('an unqualified idle baseline remains pending and cannot silently unblock when main later advances', async t => {
  const f = await fixture(t, { revision: undefined });
  const successor = structuredClone(f.discovery);
  Object.assign(f.discovery, { revision: previous, start: 'Previous Start', startHash: previousStartHash });
  f.discovery.checkout.revision = previous;
  f.discovery.main.revision = previous;
  f.discovery.ci.revision = previous;
  f.discovery.review.revision = previous;
  f.discovery.review.decision = 'HOLD';
  assert.equal((await runLifecycle(f.config, f.adapters)).status, 'pending');
  const pendingBytes = await readFile(resolve(f.config.stateDirectory, 'journal.json'));
  Object.assign(f.discovery, successor);
  f.calls.length = 0;
  assert.equal((await runLifecycle(f.config, f.adapters)).status, 'pending');
  assert.deepEqual(f.calls, []);
  assert.deepEqual(await readFile(resolve(f.config.stateDirectory, 'journal.json')), pendingBytes);
});

for (const [name, corrupt] of [
  ['missing CI', value => { delete value.ci; }],
  ['wrong owner main', value => { value.main.revision = previous; }],
  ['wrong repository', value => { value.main.repository = 'other/repo'; }],
  ['missing macOS job', value => { value.ci.jobs.pop(); }],
  ['failed Windows job', value => { value.ci.jobs[0].conclusion = 'failure'; }],
  ['unverified workflow', value => { value.ci.workflowVerified = false; }],
  ['wrong tree review', value => { value.review.tree = previous; }],
  ['wrong revision review', value => { value.review.revision = previous; }],
  ['self-review', value => { value.review.reviewer = 'publisher'; }],
  ['unaccepted review', value => { value.review.decision = 'PENDING'; }],
  ['missing review hash', value => { delete value.reviewSha256; }],
  ['dirty local source', value => { value.checkout.clean = false; }],
  ['Start content drift', value => { value.start += 'wrong'; }],
]) test(`source gate rejects ${name} before any remote operation`, async t => {
  const f = await fixture(t);
  corrupt(f.discovery);
  const result = await runLifecycle(f.config, f.adapters);
  assert.equal(result.status, 'pending');
  assert.deepEqual(f.calls, ['discover']);
});

for (const [name, corrupt] of [
  ['stale base', value => { value.task.baseVersion = 'old'; }],
  ['latest drift', value => { value.task.latestVersion = 'newer'; }],
  ['different saved entry', value => { value.task.sourceConfig = 'other'; }],
  ['wrong task', value => { value.task.id = 'another-task'; }],
  ['preexisting target source', value => { value.task.revision = revision; }],
  ['unknown source', value => { value.task.revision = tree; }],
  ['dirty setup', value => { value.task.clean = false; }],
  ['unsaved settings', value => { value.ready = false; }],
  ['changed settings', value => { value.settings.install = 'new'; }],
]) test(`primary setup gate rejects ${name} without staging or saving`, async t => {
  const f = await fixture(t);
  f.adapters.inspect = async () => { const value = f.primary(); corrupt(value); return value; };
  assert.equal((await runLifecycle(f.config, f.adapters)).status, 'pending');
  assert.equal(f.calls.includes('sshStage'), false);
  assert.equal(f.calls.includes('snapshot'), false);
});

for (const adapter of ['sshStage', 'applyStart', 'snapshot', 'verifyFresh']) {
  test(`a ${adapter} exception retains its exit/full streams and never repeats the failed attempt`, async t => {
    const f = await fixture(t);
    f.adapters[adapter] = async () => {
      f.calls.push(adapter);
      throw Object.assign(new Error('bounded fixture failure'), { exitCode: 17, stdout: 'full original output', stderr: 'original failure', code: 'authentication-required' });
    };
    const first = await runLifecycle(f.config, f.adapters);
    assert.equal(first.status, 'pending');
    assert.equal(first.durable, true);
    const journal = await f.journal();
    assert.equal(journal.failure.exitCode, 17);
    assert.equal(journal.failure.stdout, 'full original output');
    assert.equal(journal.failure.stderr, 'original failure');
    assert.equal(journal.failure.adapterUncertain, true);
    if (adapter === 'snapshot' || adapter === 'verifyFresh') assert.equal(journal.snapshotAttempted, true);
    f.calls.length = 0;
    assert.equal((await runLifecycle(f.config, f.adapters)).status, 'pending');
    assert.deepEqual(f.calls, []);
  });
}

test('STOP is a durable pause before discovery and is not silently removed', async t => {
  const f = await fixture(t);
  await writeFile(resolve(f.config.stateDirectory, 'STOP'), 'Owner pause');
  assert.equal((await runLifecycle(f.config, f.adapters)).status, 'paused');
  assert.deepEqual(f.calls, []);
  assert.equal(await readFile(resolve(f.config.stateDirectory, 'STOP'), 'utf8'), 'Owner pause');
});

test('STOP arriving during SSH staging prevents Apply and snapshot', async t => {
  const f = await fixture(t);
  const original = f.adapters.sshStage;
  f.adapters.sshStage = async plan => {
    const result = await original(plan);
    await writeFile(resolve(f.config.stateDirectory, 'STOP'), 'revoked');
    return result;
  };
  assert.equal((await runLifecycle(f.config, f.adapters)).status, 'paused');
  assert.equal(f.calls.includes('snapshot'), false);
  assert.equal(f.calls.includes('applyStart'), false);
});

test('action-time revocation callback prevents a delayed snapshot effect', async t => {
  const f = await fixture(t);
  let effect = false;
  f.adapters.snapshot = async (_plan, control) => {
    await writeFile(resolve(f.config.stateDirectory, 'STOP'), 'revoked at final action boundary');
    await control.assertActive();
    effect = true;
  };
  assert.equal((await runLifecycle(f.config, f.adapters)).status, 'paused');
  assert.equal(effect, false);
  assert.equal((await f.journal()).snapshotAttempted, true);
});

test('source drift after staging prevents snapshot even when the prior stage passed', async t => {
  const f = await fixture(t);
  const original = f.adapters.sshStage;
  f.adapters.sshStage = async plan => { const result = await original(plan); f.discovery.main.revision = tree; return result; };
  assert.equal((await runLifecycle(f.config, f.adapters)).status, 'pending');
  assert.equal(f.calls.includes('snapshot'), false);
});

test('a runtime identity change after staging requires host-binding reconciliation before any write', async t => {
  const f = await fixture(t);
  f.adapters.inspect = async () => {
    const value = f.primary();
    if (f.state.revision === revision) value.task.runtimeId = 'new-unverified-runtime';
    return value;
  };
  assert.equal((await runLifecycle(f.config, f.adapters)).status, 'pending');
  assert.equal(f.calls.includes('snapshot'), false);
  assert.equal(f.calls.includes('applyStart'), false);
});

test('an accepted successor links immutable predecessor bytes and cannot erase the former release', async t => {
  const f = await fixture(t);
  const first = await runLifecycle(f.config, f.adapters);
  assert.equal(first.status, 'verified');
  const oldJournal = await f.journal();
  const nextRevision = 'e'.repeat(40);
  const nextTree = 'f'.repeat(40);
  f.state.version = 'v2';
  f.state.freshVersion = 'v3';
  Object.assign(f.discovery, { revision: nextRevision, tree: nextTree, start: 'Next Start', startHash: digest('Next Start'), previousStartHash: startHash });
  Object.assign(f.discovery.checkout, { revision: nextRevision, tree: nextTree });
  f.discovery.main.revision = nextRevision;
  f.discovery.ci.revision = nextRevision;
  Object.assign(f.discovery.review, { revision: nextRevision, tree: nextTree });
  const config = { ...f.config, revision: nextRevision, previousRevision: revision, previousVersion: 'v2', previousStartHash: startHash };
  const second = await runLifecycle(config, f.adapters);
  assert.equal(second.status, 'verified');
  const nextJournal = await f.journal();
  assert.notEqual(nextJournal.nonce, oldJournal.nonce);
  assert.equal(nextJournal.predecessor.nonce, oldJournal.nonce);
  assert.equal(digest(await readFile(nextJournal.predecessor.path)), nextJournal.predecessor.sha256);
  assert.deepEqual(JSON.parse(await readFile(nextJournal.predecessor.path, 'utf8')), oldJournal);
});

test('a rejected discovery retains the entire received nonsecret proof and its failure separately', async t => {
  const f = await fixture(t);
  f.discovery.review.decision = 'REJECT';
  assert.equal((await runLifecycle(f.config, f.adapters)).status, 'pending');
  const journal = await f.journal();
  const rejected = journal.events.find(event => event.name === 'discovery-rejected');
  assert.deepEqual(JSON.parse(await readFile(rejected.path, 'utf8')), f.discovery);
  assert.equal(journal.events.at(-1).name, 'failure');
});

test('same Start skips Apply but still requires snapshot and separate restoration', async t => {
  const f = await fixture(t, { previousStartHash: startHash });
  f.state.hash = startHash;
  f.discovery.previousStartHash = startHash;
  assert.equal((await runLifecycle(f.config, f.adapters)).status, 'verified');
  assert.equal(f.calls.includes('applyStart'), false);
  assert.equal(f.calls.includes('snapshot'), true);
  assert.equal(f.calls.includes('verifyFresh'), true);
});

for (const [name, corrupt] of [
  ['later correction nonce', value => { value.witness.attemptNonce = 'different-attempt'; }],
  ['wrong prior version', value => { value.witness.previousVersion = 'v0'; }],
  ['no new version', value => { value.witness.version = 'v1'; }],
  ['different setup task', value => { value.task.id = 'other'; }],
]) test(`snapshot gate refuses ${name} and retains an uncertain attempt`, async t => {
  const f = await fixture(t);
  const original = f.adapters.snapshot;
  f.adapters.snapshot = async plan => { const value = await original(plan); corrupt(value); return value; };
  assert.equal((await runLifecycle(f.config, f.adapters)).status, 'pending');
  assert.equal(f.calls.includes('verifyFresh'), false);
  assert.equal((await f.journal()).snapshotAttempted, true);
});

for (const [name, corrupt] of [
  ['stale saved version', value => { value.sourceVersion = 'v1'; }],
  ['wrong latest', value => { value.latestVersion = 'v3'; }],
  ['stale checkout', value => { value.revision = previous; }],
  ['setup reused as fresh task', value => { value.task = taskId; }],
  ['wrong attempt', value => { value.attemptNonce = 'other'; }],
  ['dirty after capture', value => { value.afterClean = false; }],
  ['missing primary source', value => { value.primary = false; }],
  ['no initialized execution help', value => { value.executionHelp = false; }],
  ['only seven arms', value => { value.trials.pop(); }],
  ['one failed arm', value => { value.trials[5].accepted = false; }],
  ['nonzero actual trial exit', value => { value.trials[5].exitCode = 1; }],
  ['duplicate arms', value => { value.trials[7].id = value.trials[0].id; }],
]) test(`fresh restoration rejects ${name} without retrying the successful save`, async t => {
  const f = await fixture(t);
  const original = f.adapters.verifyFresh;
  f.adapters.verifyFresh = async plan => { const value = await original(plan); corrupt(value); return value; };
  assert.equal((await runLifecycle(f.config, f.adapters)).status, 'pending');
  assert.equal(f.calls.filter(x => x === 'snapshot').length, 1);
  f.calls.length = 0;
  assert.equal((await runLifecycle(f.config, f.adapters)).status, 'pending');
  assert.deepEqual(f.calls, []);
});

test('malformed journal stays byte-identical and never invokes an adapter', async t => {
  const f = await fixture(t);
  const bytes = '{incomplete original state';
  await writeFile(resolve(f.config.stateDirectory, 'journal.json'), bytes);
  assert.equal((await runLifecycle(f.config, f.adapters)).reason, 'invalid-journal');
  assert.equal(await readFile(resolve(f.config.stateDirectory, 'journal.json'), 'utf8'), bytes);
  assert.deepEqual(f.calls, []);
});

test('a malformed primary adapter response is an uncertain retained operation, never a mistaken journal parse refusal', async t => {
  const f = await fixture(t);
  f.adapters.snapshot = async () => { throw new SyntaxError('malformed primary product response'); };
  const result = await runLifecycle(f.config, f.adapters);
  assert.equal(result.status, 'pending');
  assert.equal(result.durable, true);
  const journal = await f.journal();
  assert.equal(journal.failure.name, 'SyntaxError');
  assert.equal(journal.failure.adapterUncertain, true);
  assert.equal(journal.snapshotAttempted, true);
  f.calls.length = 0;
  assert.equal((await runLifecycle(f.config, f.adapters)).status, 'pending');
  assert.deepEqual(f.calls, []);
});

test('invalid parsed journal stays byte-identical instead of being overwritten', async t => {
  const f = await fixture(t);
  const bytes = '{"schemaVersion":1,"nonce":"../../unowned","events":[]}';
  await writeFile(resolve(f.config.stateDirectory, 'journal.json'), bytes);
  assert.equal((await runLifecycle(f.config, f.adapters)).reason, 'invalid-journal');
  assert.equal(await readFile(resolve(f.config.stateDirectory, 'journal.json'), 'utf8'), bytes);
  assert.deepEqual(f.calls, []);
});

test('unsafe journal file types are refused without recursive cleanup of the target', async t => {
  const f = await fixture(t);
  await mkdir(resolve(f.config.stateDirectory, 'journal.json'));
  const result = await runLifecycle(f.config, f.adapters);
  assert.equal(result.status, 'pending');
  assert.equal(result.durable, false);
  assert.deepEqual(f.calls, []);
});

test('a requested different source cannot reuse a prior successful release result', async t => {
  const f = await fixture(t);
  assert.equal((await runLifecycle(f.config, f.adapters)).status, 'verified');
  f.calls.length = 0;
  const result = await runLifecycle({ ...f.config, revision: tree }, f.adapters);
  assert.equal(result.status, 'pending');
  assert.deepEqual(f.calls, ['discover']);
});

test('idle STOP preserves absent or verified journals and resumes without poisoning the chain', async t => {
  const fresh = await fixture(t);
  await writeFile(resolve(fresh.config.stateDirectory,'STOP'),'paused');
  assert.deepEqual(fresh.calls,[]);
  assert.equal((await runLifecycle(fresh.config,fresh.adapters)).pending,false);
  await assert.rejects(readFile(resolve(fresh.config.stateDirectory,'journal.json')), {code:'ENOENT'});
  assert.deepEqual(fresh.calls,[]);
  await rm(resolve(fresh.config.stateDirectory,'STOP'));
  assert.equal((await runLifecycle(fresh.config,fresh.adapters)).status,'verified');
  const accepted=await readFile(resolve(fresh.config.stateDirectory,'journal.json'),'utf8');
  fresh.calls.length=0;
  await writeFile(resolve(fresh.config.stateDirectory,'STOP'),'paused');
  assert.equal((await runLifecycle(fresh.config,fresh.adapters)).pending,false);
  assert.equal(await readFile(resolve(fresh.config.stateDirectory,'journal.json'),'utf8'),accepted);
  assert.deepEqual(fresh.calls,[]);
  await rm(resolve(fresh.config.stateDirectory,'STOP'));
  assert.equal((await runLifecycle(fresh.config,fresh.adapters)).status,'verified');
});
