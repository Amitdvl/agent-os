import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { operations, validateDelivery, inbox } from '../scripts/workflow-templates/operations.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
function config() {
  return { schemaVersion: 1, charter: { objective: 'Deliver the complete useful product', beneficiary: 'User', journey: 'Exercise the ordinary journey', nonGoals: [], specification: 'spec.md', acceptanceOwner: 'lead', finalAudit: 'final', acceptance: [
    { id: 'focused', description: 'Affected behavior', scope: 'focused', independent: false, verification: ['check'] },
    { id: 'final', description: 'Independent complete journey', scope: 'final', independent: true, verification: ['check'] }] },
  team: { ceiling: 2, integrationOwner: 'lead', testingOwner: 'peer', reviewOwner: 'peer', roles: [
    { id: 'lead', kind: 'integrator', domains: [], continuing: true, nativeGoalRequired: false, model: { name: 'test-model', effort: 'high' }, authority: ['dispatch'] },
    { id: 'worker', kind: 'domain', domains: ['feature'], continuing: true, nativeGoalRequired: true, model: { name: 'test-model', effort: 'high' }, authority: [] },
    { id: 'peer', kind: 'reviewer', domains: [], continuing: true, nativeGoalRequired: false, model: { name: 'test-model', effort: 'high' }, authority: ['dispatch', 'acceptance'] }] },
  domains: [{ id: 'feature', objective: 'Deliver the whole feature', owner: 'worker', acceptance: ['focused'], sources: ['spec.md'] }], skills: [],
  ledger: { kind: 'worker-flow', entrypoint: 'scripts/worker.py' }, verification: [{ id: 'check', argv: ['node', 'check.mjs'], scope: 'combined', materials: ['spec.md'], environment: [], skipPolicy: 'No required skips' }] };
}
async function fixture(run, customize = value => value) {
  const folder = await mkdtemp(join(tmpdir(), 'delivery-operations-')), project = join(folder, 'project'), root = join(folder, 'agent-os');
  await mkdir(project); await mkdir(root); git(project, 'init', '-q'); git(project, 'config', 'user.email', 'fixture@example.invalid'); git(project, 'config', 'user.name', 'Fixture');
  await writeFile(join(project, 'spec.md'), 'Full project specification\n'); git(project, 'add', '.'); git(project, 'commit', '-qm', 'Fixture source');
  const configuration = customize(config()), input = join(folder, 'setup.json'); await writeFile(input, JSON.stringify(configuration));
  const call = (verb, ...args) => operations(root, [verb, '--project', project, ...args]);
  const preview = await call('setup', '--input', input); await call('setup', '--input', input, '--apply', '--plan-digest', preview.planDigest);
  git(project, 'add', '.'); git(project, 'commit', '-qm', 'Project delivery charter');
  let serial = 0;
  const payload = async data => { const file = join(folder, `input-${++serial}.json`); await writeFile(file, JSON.stringify(data)); return file; };
  const evidence = async (kind = 'behavior', value = 'Actual fixture outcome\n') => { const file = join(folder, `evidence-${++serial}.txt`); await writeFile(file, value); return { file, sha256: hash(value), kind }; };
  const record = async (type, value, by = value.owner) => call('record', '--type', type, '--by', by, '--input', await payload(value), '--apply');
  const transition = async (type, id, value, by = 'lead') => call('transition', '--type', type, '--id', id, '--by', by, '--input', await payload({ note: 'Fixture transition', ...value }), '--apply');
  const base = (id, owner = 'worker') => ({ id, owner, note: 'Recorded actual fixture relationship' });
  const observation = () => ({ observedAt: new Date().toISOString(), validForSeconds: 3600, provenance: 'host-tool', tool: 'declared-fixture', toolRevision: '1' });
  try { await run({ folder, root, project, configuration, call, payload, evidence, record, transition, base, observation }); }
  finally { await rm(folder, { recursive: true, force: true }); }
}

test('configuration rejects unknown fields and preserves ten identities above ceiling without creating allocations', async () => {
  const bad = config(); bad.secret = true; assert.throws(() => validateDelivery(bad), /unknown field/);
  await fixture(async f => {
    const view = await f.call('bootstrap'); assert.equal(view.automaticDispatch, false); assert.equal(view.counts.configuredDelegatedRoles, 10); assert.equal(view.counts.allocatedDelegatedRoles, 0);
    for (let i = 0; i < 10; i++) {
      const owner = `worker-${i}`;
      await f.record('assignment', { ...f.base(`assignment-${i}`, owner), role: owner, objective: 'project', domains: [], status: 'unknown', identity: `context-${i}`, host: 'fixture' });
      await f.record('turn', { ...f.base(`turn-${i}`, owner), assignment: `assignment-${i}`, status: 'idle', identity: `context-${i}`, host: 'fixture', ...f.observation(), evidence: [await f.evidence('host-readback')] });
    }
    const health = await f.call('health'); assert.equal(health.counts.observedDelegatedContexts, 10); assert.equal(health.counts.allocatedDelegatedRoles, 0); assert(health.issues.some(item => item.kind === 'observed-context-capacity')); assert(health.issues.some(item => item.kind === 'allocation-unestablished'));
  }, value => { value.team.ceiling = 9; value.team.roles = [value.team.roles[0], ...Array.from({ length: 10 }, (_, i) => ({ ...value.team.roles[1], id: `worker-${i}`, domains: [], nativeGoalRequired: false }))]; value.team.testingOwner = value.team.reviewOwner = 'lead'; value.domains = []; return value; });
});

test('lost dispatch result prevents duplicate creation and unsupported capability never authorizes a tool', async () => fixture(async f => {
  await f.record('capability', { ...f.base('host', 'lead'), host: 'fixture', operations: { 'thread.create': 'supported', 'goal.create': 'supported', 'goal.read': 'unknown' }, capacity: 2, ...f.observation(), evidence: [await f.evidence('host-readback')] });
  const request = { ...f.base('dispatch'), role: 'worker', objective: 'domain-feature', operation: 'thread.create', capability: 'host', status: 'intent' };
  await f.record('dispatch', request, 'lead'); await f.transition('dispatch', 'dispatch', { status: 'unknown', result: 'Tool result lost' });
  await assert.rejects(f.record('dispatch', { ...request, id: 'duplicate' }, 'lead'), /reconciled/);
  await f.record('objective', { ...f.base('next-milestone'), parent: 'domain-feature', scope: 'milestone', text: 'Next persistent domain outcome', acceptance: ['focused'], status: 'active' });
  await assert.rejects(f.record('dispatch', { ...request, id: 'other-objective', objective: 'next-milestone' }, 'lead'), /creation cannot switch/);
  await f.transition('dispatch', 'dispatch', { status: 'succeeded', identity: 'existing-context', evidence: [await f.evidence('host-readback')] });
  await assert.rejects(f.record('dispatch', { ...request, id: 'other-operation', objective: 'next-milestone', operation: 'goal.create', context: 'wrong-context' }, 'lead'), /existing verified context/);
  const health = await f.call('health'); assert.equal(health.unresolvedDispatches.length, 0); assert.equal(health.observations.capabilities[0].reported, true);
}));

test('a same-chat message cannot fulfill a request and unresolved deferrals stay open', async () => fixture(async f => {
  await f.record('dependency', { ...f.base('dependency'), objective: 'domain-feature', description: 'Await behavior', producer: 'worker', consumer: 'peer', next: 'worker', status: 'open', dependsOn: [] });
  await f.record('request', { ...f.base('request'), objective: 'domain-feature', from: 'lead', description: 'Fix actual behavior', status: 'deferred', dependencies: ['dependency'], next: 'worker', nextActor: 'peer' });
  await assert.rejects(f.transition('request', 'request', { status: 'fulfilled', outcome: 'Messaged again', evidence: [await f.evidence('communication')] }), /not request fulfillment/);
  await assert.rejects(f.transition('request', 'request', { status: 'fulfilled', outcome: 'Claims done', evidence: [await f.evidence()] }), /dependencies remain/);
  const health = await f.call('health'); assert.equal(health.requests[0].sendsNotification, false); assert.equal(health.requests[0].route, 'owner-or-direct-peer');
  await f.transition('dependency', 'dependency', { status: 'resolved', outcome: 'Behavior landed', evidence: [await f.evidence()] });
  await f.transition('request', 'request', { status: 'fulfilled', outcome: 'Actual requested behavior verified', evidence: [await f.evidence()] });
  assert.equal((await f.call('health')).requests.length, 0);
}));

test('project human stops block descendant work and cannot be resumed with inherited or replayed authority', async () => fixture(async f => {
  const stop = await f.evidence('scope', 'Human explicitly stops project\n');
  await f.transition('objective', 'project', { status: 'stopped', cause: 'human', authorityReference: 'human-stop-1', evidence: [stop] });
  await assert.rejects(f.record('assignment', { ...f.base('assignment'), objective: 'domain-feature', role: 'worker', domains: ['feature'], status: 'allocated' }), /ancestor/);
  await assert.rejects(f.transition('objective', 'project', { status: 'active' }), /new explicit authority/);
  await assert.rejects(f.transition('objective', 'project', { status: 'active', cause: 'human', authorityReference: 'human-stop-1', evidence: [stop] }), /new explicit authority/);
  await f.transition('objective', 'project', { status: 'active', cause: 'human', authorityReference: 'human-resume-2', evidence: [await f.evidence('scope', 'Human explicitly resumes project\n')] });
  await f.record('assignment', { ...f.base('assignment'), objective: 'domain-feature', role: 'worker', domains: ['feature'], status: 'allocated' });
}));

test('assignment or turn completion never completes the continuing goal', async () => fixture(async f => {
  await f.record('assignment', { ...f.base('assignment'), objective: 'domain-feature', role: 'worker', domains: ['feature'], status: 'complete', batch: 'batch' });
  assert.equal((await f.call('show', '--type', 'objective', '--id', 'domain-feature')).status, 'active');
  await assert.rejects(f.transition('objective', 'domain-feature', { status: 'complete' }), /Use complete/);
  await assert.rejects(f.call('complete', '--id', 'domain-feature', '--by', 'lead', '--apply'), /Current accepted evidence/);
}));

test('acceptance requires actual exit, clean source, no skips and independent current final review', async () => fixture(async f => {
  const row = { ...f.base('focused', 'worker'), objective: 'domain-feature', criterion: 'focused', command: 'check', status: 'passed', exit: 0, runtime: 'Node fixture', skips: [], outcome: 'Behavior passed', evidence: [await f.evidence('test')] };
  await assert.rejects(f.record('acceptance', { ...row, exit: 1 }), /exit/);
  await assert.rejects(f.record('acceptance', { ...row, skips: ['case'], skipJustification: 'Convenience' }), /Skipped cases/);
  await writeFile(join(f.project, 'new-source.mjs'), 'export const changed = true;');
  await assert.rejects(f.record('acceptance', row), /clean committed source/); await rm(join(f.project, 'new-source.mjs'));
  await f.record('acceptance', row); await f.call('complete', '--id', 'domain-feature', '--by', 'worker', '--apply');
  const projectRow = { ...row, id: 'project-focused', owner: 'lead', objective: 'project' }; await f.record('acceptance', projectRow);
  await assert.rejects(f.record('acceptance', { ...projectRow, id: 'self-final', criterion: 'final' }), /independently assigned/);
  await f.record('acceptance', { ...projectRow, id: 'peer-final', owner: 'peer', criterion: 'final' }, 'peer');
  await assert.rejects(f.call('complete', '--id', 'project', '--by', 'worker', '--apply'), /configured outcome acceptance owner/);
  await f.call('complete', '--id', 'project', '--by', 'lead', '--apply');
  assert.equal((await f.call('show', '--type', 'objective', '--id', 'project')).status, 'complete');
}));

test('changed evidence and source invalidate acceptance rather than reusing a historical green result', async () => fixture(async f => {
  const proof = await f.evidence('test');
  await f.record('acceptance', { ...f.base('pass'), objective: 'domain-feature', criterion: 'focused', command: 'check', status: 'passed', exit: 0, runtime: 'Node fixture', skips: [], outcome: 'Verified', evidence: [proof] });
  await writeFile(proof.file, 'Changed receipt');
  await assert.rejects(f.call('complete', '--id', 'domain-feature', '--by', 'lead', '--apply'), /Current accepted evidence/);
  await writeFile(join(f.project, 'spec.md'), 'Changed source material'); git(f.project, 'add', '.'); git(f.project, 'commit', '-qm', 'Changed material');
  await assert.rejects(f.call('complete', '--id', 'domain-feature', '--by', 'lead', '--apply'), /Current accepted evidence/);
}));

test('skill composition normalizes line endings while stale observations remain explicitly reported', async () => fixture(async f => {
  await writeFile(join(f.root, 'skill.md'), 'Skill contract\r\n');
  let health = await f.call('health'); assert.equal(health.skills[0].state, 'matching');
  await writeFile(join(f.root, 'skill.md'), 'Changed contract\n');
  await f.record('capability', { ...f.base('stale', 'lead'), host: 'fixture', operations: { 'goal.read': 'unsupported' }, ...f.observation(), observedAt: '2020-01-01T00:00:00Z', evidence: [await f.evidence('host-readback')] });
  health = await f.call('health'); assert.equal(health.skills[0].state, 'changed'); assert(health.issues.some(item => item.kind === 'stale-observation')); assert.equal(health.observations.capabilities[0].reported, true);
}, value => { value.skills = [{ id: 'skill', reference: 'skill.md', revision: 'a'.repeat(40), sha256: hash('Skill contract\n') }]; return value; }));

test('human-authorized configuration amendment and rollback preserve pauses and requests without dispatching', async () => fixture(async f => {
  await f.transition('objective', 'domain-feature', { status: 'paused', cause: 'human', authorityReference: 'pause', evidence: [await f.evidence('scope', 'Pause feature\n')] });
  await f.record('request', { ...f.base('pending'), objective: 'domain-feature', from: 'lead', description: 'Outstanding actual request', status: 'accepted', dependencies: [] });
  const amended = structuredClone(f.configuration); amended.team.ceiling = 3; const input = await f.payload(amended), authority = (await f.evidence('scope', 'Human approves capacity amendment\n')).file;
  let preview = await f.call('amend-config', '--input', input, '--authority', authority, '--by', 'lead');
  await assert.rejects(f.call('amend-config', '--input', input, '--authority', authority, '--by', 'lead', '--apply', '--plan-digest', '0'.repeat(64)), /plan changed/);
  const applied = await f.call('amend-config', '--input', input, '--authority', authority, '--by', 'lead', '--apply', '--plan-digest', preview.planDigest); assert.equal(applied.automaticDispatch, false);
  assert.equal((await f.call('show', '--type', 'objective', '--id', 'domain-feature')).status, 'paused'); assert.equal((await f.call('show', '--type', 'request', '--id', 'pending')).status, 'accepted');
  preview = await f.call('rollback-config', '--id', applied.id, '--authority', authority, '--by', 'lead');
  await f.call('rollback-config', '--id', applied.id, '--authority', authority, '--by', 'lead', '--apply', '--plan-digest', preview.planDigest);
  assert.equal((await f.call('health')).counts.authorizedCeiling, 2); assert.equal((await f.call('show', '--type', 'objective', '--id', 'domain-feature')).status, 'paused');
  assert.equal((await f.call('history')).events.filter(event => event.type === 'configuration').length, 2);
}));

test('integration can bind a registered linked branch without moving the anchor or losing evidence', async () => fixture(async f => {
  const revision = git(f.project, 'rev-parse', 'HEAD');
  const checkout = join(f.folder, 'integration with spaces');
  git(f.project, 'worktree', 'add', '-q', '-b', 'receiving', checkout, revision);
  git(checkout, 'commit', '--allow-empty', '-qm', 'Receive selected batch');
  const landed = git(checkout, 'rev-parse', 'HEAD');
  const receiving = { checkout, ref: 'refs/heads/receiving', revision: landed };
  const proof = await f.evidence('test');
  const ledger = join(f.project, '.git', 'worker-flow');
  await mkdir(ledger, { recursive: true });
  const batch = { owner: 'worker', head: revision, status: 'integrated', landed, proofs: { focused: proof } };
  const fixtureStage = value => execFileSync(process.platform === 'win32' ? 'python' : 'python3', ['-I', '-S', '-c',
    'import sqlite3,sys; db=sqlite3.connect(sys.argv[1]); db.execute("CREATE TABLE IF NOT EXISTS work(id TEXT PRIMARY KEY,body TEXT)"); db.execute("INSERT OR REPLACE INTO work VALUES(?,?)", ("linked",sys.argv[2])); db.commit(); db.close()',
    join(ledger, 'work.sqlite'), JSON.stringify(value)], { windowsHide: true });
  fixtureStage(batch);
  await f.record('handoff', { ...f.base('linked'), batch: 'linked', revision, receiver: 'lead', objective: 'domain-feature', status: 'submitted' });
  const update = { status: 'integrated', landed, consumers: ['peer'], outcome: 'Reviewed integration', evidence: [await f.evidence('integration')] };
  const receive = (patch, by) => f.transition('handoff', 'linked', { ...update, ...patch }, by);
  await assert.rejects(receive({}), /not contained/);
  await assert.rejects(receive({ receiving }, 'worker'), /actual receiver/);
  await assert.rejects(receive({ receiving, landed: revision }), /landed commit/);
  await assert.rejects(receive({ receiving, revision: landed }), /identity changed/);
  const other = join(f.folder, 'same-history');
  git(f.project, 'clone', '-q', '--branch', 'receiving', checkout, other);
  await assert.rejects(receive({ receiving: { ...receiving, checkout: other } }), /not registered/);
  await assert.rejects(receive({ receiving: { ...receiving, ref: 'refs/heads/wrong' } }), /not registered/);
  await assert.rejects(receive({ receiving: { ...receiving, revision } }), /revision changed/);
  git(checkout, 'switch', '-q', '-c', 'unrelated', revision);
  await assert.rejects(receive({ receiving: { checkout, ref: 'refs/heads/unrelated', revision } }), /not contained/);
  git(checkout, 'switch', '-q', 'receiving');
  const read = async () => (await f.call('status')).handoffs.find(item => item.id === 'linked');
  assert.equal((await read()).status, 'submitted');
  await receive({ receiving });
  assert.deepEqual((await read()).receiving, receiving);
  git(checkout, 'commit', '--allow-empty', '-qm', 'Later integration');
  assert.equal((await read()).current, true);
  git(checkout, 'switch', '-q', '-c', 'different-branch-same-tip');
  assert.equal((await read()).current, false);
  git(checkout, 'switch', '-q', '--detach', landed);
  assert.equal((await read()).current, false);
  git(checkout, 'switch', '-q', 'receiving');
  await writeFile(update.evidence[0].file, 'changed integration evidence');
  assert.equal((await read()).current, false);
  await writeFile(update.evidence[0].file, 'Actual fixture outcome\n');
  assert.equal((await read()).current, true);
  await writeFile(proof.file, 'stale proof');
  assert.equal((await read()).current, false);
  fixtureStage({ ...batch, status: 'working', proofs: {} });
  await f.transition('handoff', 'linked', { status: 'correction', correction: 'Fix edge case', evidence: [await f.evidence('review')] });
  assert.equal((await read()).receiving, undefined);
  const corrected = git(checkout, 'rev-parse', 'HEAD');
  fixtureStage({ ...batch, status: 'submitted', head: corrected, proofs: {} });
  await f.transition('handoff', 'linked', { status: 'submitted', revision: corrected, evidence: [await f.evidence('source')] }, 'worker');
  const current = await read();
  assert.equal(current.revision, corrected);
  assert.equal(current.landed, undefined);
  const history = await f.call('history', '--type', 'handoff', '--id', 'linked');
  assert.deepEqual(history.events.find(event => event.record.status === 'integrated').record.receiving, receiving);
  assert.equal(git(f.project, 'rev-parse', 'HEAD'), revision);
}));

test('nonexistent batch references cannot become accepted handoffs', async () => fixture(async f => {
  const revision = git(f.project, 'rev-parse', 'HEAD');
  await assert.rejects(f.record('handoff', { ...f.base('handoff'), objective: 'domain-feature', batch: 'nonexistent', revision, receiver: 'lead', status: 'accepted', landed: revision, consumers: [], outcome: 'Claimed', evidence: [await f.evidence('integration'), await f.evidence('review')] }, 'lead'), /batch ledger/);
}));

test('known native pauses survive unknown observations and block replacement until explicitly reconciled', async () => fixture(async f => {
  await f.record('capability', { ...f.base('host', 'lead'), host: 'fixture', operations: { 'thread.create': 'supported', 'goal.read': 'supported' }, capacity: 2, ...f.observation(), evidence: [await f.evidence('host-readback')] });
  await f.record('native-goal', { ...f.base('goal'), objective: 'domain-feature', host: 'fixture', identity: 'actual-current-thread-goal', status: 'paused', capability: 'host', ...f.observation(), evidence: [await f.evidence('host-readback', 'Actual paused readback')] });
  await f.transition('native-goal', 'goal', { status: 'unknown', ...f.observation(), evidence: [await f.evidence('host-readback', 'Read unavailable')] });
  const dispatch = { ...f.base('dispatch'), role: 'worker', objective: 'domain-feature', operation: 'thread.create', capability: 'host', status: 'intent' };
  await assert.rejects(f.record('dispatch', dispatch, 'lead'), /native pause/);
  await assert.rejects(f.transition('native-goal', 'goal', { status: 'active' }, 'worker'), /resume authority/);
  await f.transition('native-goal', 'goal', { status: 'active', resumeAuthorityReference: 'human-resume-new', ...f.observation(), evidence: [await f.evidence('scope', 'Human authorizes resumed goal'), await f.evidence('host-readback', 'New actual active readback')] }, 'worker');
  await f.record('dispatch', dispatch, 'lead');
}));

test('manual protocols accept behavioral verdicts and reject startup-only test evidence', async () => fixture(async f => {
  const pass = { ...f.base('manual'), objective: 'domain-feature', criterion: 'focused', command: 'check', status: 'passed', exit: 0, runtime: 'Documented browser protocol / actual fixture environment', skips: [], outcome: 'Ordinary journey reviewed', evidence: [await f.evidence('test')] };
  await assert.rejects(f.record('acceptance', pass), /Manual acceptance/);
  await f.record('acceptance', { ...pass, evidence: [await f.evidence('behavior')] });
}, value => { value.verification[0] = { ...value.verification[0], method: 'manual', argv: [], protocol: 'spec.md#acceptance' }; return value; }));

test('cycles and incomplete custody disposal refuse atomically and unchanged negative searches are reused', async () => fixture(async f => {
  await f.record('dependency', { ...f.base('dependency'), objective: 'domain-feature', description: 'Dependency', producer: 'worker', consumer: 'peer', next: 'worker', status: 'open', dependsOn: [] });
  await assert.rejects(f.transition('dependency', 'dependency', { dependsOn: ['dependency'] }), /Cyclic/);
  assert.deepEqual((await f.call('show', '--type', 'dependency', '--id', 'dependency')).dependsOn, []);
  await assert.rejects(f.record('custody', { ...f.base('custody'), objective: 'domain-feature', kind: 'checkout', reference: 'Private task-owned checkout', status: 'retired', reason: 'Complete', inspection: { untracked: true }, evidence: [await f.evidence('custody')] }), /complete custody/);
  const negative = { ...f.base('negative'), objective: 'domain-feature', question: 'Does specimen contain the behavior?', corpus: 'Declared finite corpus', revision: 'fixture revision', method: 'Exact bounded search', outcome: 'negative', reopenWhen: 'New evidence or changed corpus', hypothesis: 'Original hypothesis', evidence: [await f.evidence('negative-search')] };
  await f.record('search', negative); await assert.rejects(f.record('search', { ...negative, id: 'again' }), /Reuse its record/);
}));

test('redirected evidence paths are refused instead of following a symlink', async () => fixture(async f => {
  const target = await f.evidence('behavior'), link = join(f.folder, 'redirected.txt');
  await symlink(target.file, link);
  await assert.rejects(f.record('request', { ...f.base('request'), objective: 'domain-feature', from: 'lead', description: 'Actual request', status: 'fulfilled', dependencies: [], outcome: 'Claimed', evidence: [{ ...target, file: link }] }), /Redirected path/);
}));

test('declared runtime environment identity cannot silently remain absent', async () => fixture(async f => {
  await assert.rejects(f.record('acceptance', { ...f.base('pass'), objective: 'domain-feature', criterion: 'focused', command: 'check', status: 'passed', exit: 0, runtime: 'Fixture runtime', skips: [], outcome: 'Actual fixture result', evidence: [await f.evidence('test')] }), /environment identity is missing/);
}, value => { value.verification[0].environment = ['AUTONOMOUS_DELIVERY_FIXTURE_REQUIRED_IDENTITY']; return value; }));

test('latest failed result overrides an old green, including requests and already completed child goals', async () => fixture(async f => {
  const pass = { ...f.base('pass'), objective: 'domain-feature', criterion: 'focused', command: 'check', status: 'passed', exit: 0, runtime: 'Fixture actual runtime', skips: [], outcome: 'Earlier passing result', evidence: [await f.evidence('test')] };
  await f.record('acceptance', pass); await f.call('complete', '--id', 'domain-feature', '--by', 'lead', '--apply');
  await f.record('acceptance', { ...pass, id: 'later-failure', status: 'failed', exit: 7, outcome: 'Actual later failure', evidence: [await f.evidence('test', 'Actual later failed occurrence')] });
  await assert.rejects(f.record('request', { ...f.base('request'), objective: 'domain-feature', from: 'lead', description: 'Requested behavior', dependencies: [], status: 'fulfilled', outcome: 'Old passing receipt', acceptance: 'pass', evidence: [await f.evidence('behavior')] }), /Current accepted evidence/);
  await f.record('acceptance', { ...pass, id: 'project-pass', owner: 'lead', objective: 'project' });
  await f.record('acceptance', { ...pass, id: 'project-final', owner: 'peer', objective: 'project', criterion: 'final' });
  await assert.rejects(f.call('complete', '--id', 'project', '--by', 'lead', '--apply'), /Current accepted evidence/);
  assert((await f.call('health')).issues.some(item => item.kind === 'completed-objective-unqualified' && item.id === 'domain-feature'));
}));

test('approved acceptance-contract amendment invalidates completed goals and old acceptance without losing a pause', async () => fixture(async f => {
  const pass = { ...f.base('pass'), objective: 'domain-feature', criterion: 'focused', command: 'check', status: 'passed', exit: 0, runtime: 'Fixture actual runtime', skips: [], outcome: 'Earlier passing result', evidence: [await f.evidence('test')] };
  await f.record('acceptance', pass); await f.call('complete', '--id', 'domain-feature', '--by', 'lead', '--apply');
  await f.record('objective', { ...f.base('paused'), parent: 'project', scope: 'milestone', text: 'Explicit paused useful outcome', acceptance: ['focused'], status: 'paused', cause: 'human', authorityReference: 'pause', evidence: [await f.evidence('scope', 'Human pause remains in force')] });
  const amended = structuredClone(f.configuration); amended.charter.acceptance[0].description = 'Additional actual behavior and faults are required';
  const input = await f.payload(amended), authority = (await f.evidence('scope', 'Human approves additional acceptance requirements')).file;
  const plan = await f.call('amend-config', '--input', input, '--authority', authority, '--by', 'lead');
  await f.call('amend-config', '--input', input, '--authority', authority, '--by', 'lead', '--apply', '--plan-digest', plan.planDigest);
  assert.equal((await f.call('show', '--type', 'objective', '--id', 'domain-feature')).status, 'active');
  assert.equal((await f.call('show', '--type', 'objective', '--id', 'paused')).status, 'paused');
  await assert.rejects(f.call('complete', '--id', 'domain-feature', '--by', 'lead', '--apply'), /Current accepted evidence/);
}));

test('request and verification identities cannot be retargeted to revive an old green or rewrite an outstanding ask', async () => fixture(async f => {
  const pass = { ...f.base('pass'), objective: 'domain-feature', criterion: 'focused', command: 'check', status: 'passed', exit: 0, runtime: 'Fixture actual runtime', skips: [], outcome: 'Actual passed occurrence', evidence: [await f.evidence('test')] };
  await f.record('acceptance', pass);
  await f.record('acceptance', { ...pass, id: 'failure', status: 'failed', exit: 5, outcome: 'Actual failed occurrence' });
  await assert.rejects(f.transition('acceptance', 'failure', { objective: 'project' }), /Acceptance.*immutable/);
  await assert.rejects(f.transition('acceptance', 'failure', { criterion: 'final' }), /Acceptance.*immutable/);
  assert.equal((await f.call('show', '--type', 'acceptance', '--id', 'failure')).objective, 'domain-feature');
  await assert.rejects(f.call('complete', '--id', 'domain-feature', '--by', 'lead', '--apply'), /Current accepted evidence/);
  await f.record('request', { ...f.base('request'), objective: 'domain-feature', from: 'lead', description: 'Original actual ask', status: 'accepted', dependencies: [] });
  for (const change of [{ objective: 'project' }, { from: 'peer' }, { description: 'Unrelated replacement ask' }]) await assert.rejects(f.transition('request', 'request', { ...change, status: 'fulfilled', outcome: 'Claimed unrelated result', evidence: [await f.evidence('behavior')] }), /original request scope is immutable/);
  assert.equal((await f.call('show', '--type', 'request', '--id', 'request')).description, 'Original actual ask');
}));

test('dependency and native-goal provenance cannot move away from the original outstanding work or pause', async () => fixture(async f => {
  await f.record('dependency', { ...f.base('dependency'), objective: 'domain-feature', description: 'Actual dependency', producer: 'worker', consumer: 'peer', next: 'worker', status: 'open', dependsOn: [] });
  for (const change of [{ objective: 'project' }, { description: 'Changed obligation' }, { producer: 'lead' }, { consumer: 'lead' }]) await assert.rejects(f.transition('dependency', 'dependency', change), /Dependency.*immutable/);
  await f.record('capability', { ...f.base('host', 'lead'), host: 'fixture', operations: { 'goal.read': 'supported' }, ...f.observation(), evidence: [await f.evidence('host-readback')] });
  await f.record('native-goal', { ...f.base('goal'), objective: 'domain-feature', host: 'fixture', identity: 'original-native-goal', status: 'paused', capability: 'host', ...f.observation(), evidence: [await f.evidence('host-readback')] });
  for (const change of [{ objective: 'project' }, { identity: 'replacement-goal' }]) await assert.rejects(f.transition('native-goal', 'goal', change), /identity and objective are immutable/);
  await assert.rejects(f.transition('native-goal', 'goal', { host: 'other-host' }), /capability|immutable/);
  assert.equal((await f.call('show', '--type', 'native-goal', '--id', 'goal')).status, 'paused');
}));

test('health derives current, stale, failed and unestablished acceptance without rewriting historical goal status', async () => fixture(async f => {
  const proof = await f.evidence('test');
  const pass = { ...f.base('pass'), objective: 'domain-feature', criterion: 'focused', command: 'check', status: 'passed', exit: 0, runtime: 'Fixture actual runtime', skips: [], outcome: 'Actual passing occurrence', evidence: [proof] };
  await f.record('acceptance', pass); await f.call('complete', '--id', 'domain-feature', '--by', 'lead', '--apply');
  let view = await f.call('health'); assert.equal(view.acceptance.find(item => item.latest === 'pass').currentness, 'current');
  await writeFile(proof.file, 'Changed actual evidence');
  view = await f.call('health'); assert(view.issues.some(item => item.kind === 'acceptance-stale' && item.latest === 'pass')); assert(view.issues.some(item => item.kind === 'completed-objective-unqualified'));
  assert.equal(view.objectives.find(item => item.id === 'domain-feature').status, 'complete');
  await f.record('acceptance', { ...pass, id: 'failure', status: 'failed', exit: 5, outcome: 'Later actual failure', evidence: [await f.evidence('test', 'Later failed occurrence')] });
  view = await f.call('health'); assert(view.issues.some(item => item.kind === 'acceptance-failed' && item.latest === 'failure' && item.current));
  await writeFile(join(f.project, 'untracked-source.mjs'), 'export const changed = true;');
  view = await f.call('health'); assert(view.issues.some(item => item.kind === 'acceptance-unverified' && item.latest === 'failure' && item.currentness === 'unknown'));
}));

test('domain owners record fresh human resumption without acquiring project-wide or observer authority', async () => fixture(async f => {
  const pause = await f.evidence('scope', 'Human pauses this specific domain');
  await f.transition('objective', 'domain-feature', { status: 'paused', cause: 'human', authorityReference: 'domain-pause', evidence: [pause] }, 'worker');
  await assert.rejects(f.transition('objective', 'domain-feature', { status: 'active' }, 'worker'), /new explicit authority/);
  await assert.rejects(f.transition('objective', 'domain-feature', { status: 'active', cause: 'human', authorityReference: 'domain-pause', evidence: [pause] }, 'worker'), /new explicit authority/);
  await f.transition('objective', 'domain-feature', { status: 'active', cause: 'human', authorityReference: 'domain-resume', evidence: [await f.evidence('scope', 'Human explicitly resumes this domain')] }, 'worker');
  assert.equal((await f.call('show', '--type', 'objective', '--id', 'domain-feature')).status, 'active');
  await f.transition('objective', 'project', { status: 'paused', cause: 'human', authorityReference: 'project-pause', evidence: [await f.evidence('scope', 'Human pauses the whole project')] }, 'worker');
  await assert.rejects(f.transition('objective', 'project', { status: 'active', cause: 'human', authorityReference: 'project-resume', evidence: [await f.evidence('scope', 'Fresh whole-project authority')] }, 'worker'), /new explicit authority/);
  await assert.rejects(f.record('assignment', { ...f.base('assignment'), objective: 'domain-feature', role: 'worker', domains: ['feature'], status: 'allocated' }), /ancestor/);
  await f.record('capability', { ...f.base('host', 'lead'), host: 'fixture', operations: { 'goal.read': 'supported' }, ...f.observation(), evidence: [await f.evidence('host-readback')] });
  await f.record('native-goal', { ...f.base('observer-goal', 'peer'), objective: 'domain-feature', host: 'fixture', identity: 'observed-domain-goal', status: 'paused', capability: 'host', ...f.observation(), evidence: [await f.evidence('host-readback', 'Actually paused observer readback')] });
  await assert.rejects(f.transition('native-goal', 'observer-goal', { status: 'active', resumeAuthorityReference: 'new-observer-authority', ...f.observation(), evidence: [await f.evidence('scope', 'Fresh scope evidence'), await f.evidence('host-readback', 'Fresh active observation')] }, 'peer'), /resume authority/);
  await f.record('native-goal', { ...f.base('project-goal'), objective: 'project', host: 'fixture', identity: 'observed-project-goal', status: 'paused', capability: 'host', ...f.observation(), evidence: [await f.evidence('host-readback', 'Actually paused project readback')] });
  await assert.rejects(f.transition('native-goal', 'project-goal', { status: 'active', resumeAuthorityReference: 'new-project-authority', ...f.observation(), evidence: [await f.evidence('scope', 'Fresh project scope'), await f.evidence('host-readback', 'Fresh project active observation')] }, 'worker'), /resume authority/);
}, value => { value.charter.acceptanceOwner = 'worker'; return value; }));

test('bootstrap creates the initial goal only in the verified owner context and refuses unresolved, wrong and repeated creation', async () => fixture(async f => {
  await f.record('capability', { ...f.base('host', 'lead'), host: 'fixture', operations: { 'thread.create': 'supported', 'goal.create': 'supported' }, capacity: 2, ...f.observation(), evidence: [await f.evidence('host-readback')] });
  const thread = { ...f.base('thread'), role: 'worker', objective: 'domain-feature', operation: 'thread.create', capability: 'host', status: 'intent' };
  const goal = { ...thread, id: 'initial-goal', operation: 'goal.create', context: 'verified-context' };
  await f.record('dispatch', thread, 'lead');
  await assert.rejects(f.record('dispatch', goal, 'lead'), /unresolved dispatch/);
  await f.transition('dispatch', 'thread', { status: 'unknown', result: 'No returned result yet' });
  await assert.rejects(f.record('dispatch', goal, 'lead'), /unresolved dispatch/);
  await f.transition('dispatch', 'thread', { status: 'succeeded', identity: 'verified-context', evidence: [await f.evidence('host-readback', 'Actual created context readback')] });
  await assert.rejects(f.record('dispatch', { ...goal, context: 'wrong-context' }, 'lead'), /existing verified context/);
  await f.record('dispatch', goal, 'lead');
  await assert.rejects(f.transition('dispatch', 'initial-goal', { context: 'retargeted-context', status: 'succeeded', identity: 'native-goal', evidence: [await f.evidence('host-readback')] }), /context are immutable/);
  await f.transition('dispatch', 'initial-goal', { status: 'succeeded', identity: 'native-goal', evidence: [await f.evidence('host-readback', 'Actual initial goal readback')] });
  await f.record('objective', { ...f.base('next-milestone'), parent: 'domain-feature', text: 'Next useful outcome', acceptance: ['focused'], scope: 'milestone', status: 'active' });
  await assert.rejects(f.record('dispatch', { ...goal, id: 'repeated-goal', objective: 'next-milestone' }, 'lead'), /successful creation must be reused/);
  await assert.rejects(f.record('dispatch', { ...thread, id: 'replacement-thread', objective: 'next-milestone' }, 'lead'), /successful creation must be reused|known existing owner/);
}));

test('existing assignment context can receive its initial goal without creating another owner', async () => fixture(async f => {
  await f.record('capability', { ...f.base('host', 'lead'), host: 'fixture', operations: { 'thread.create': 'supported', 'goal.create': 'supported' }, capacity: 2, ...f.observation(), evidence: [await f.evidence('host-readback')] });
  await f.record('assignment', { ...f.base('assignment'), objective: 'domain-feature', role: 'worker', domains: ['feature'], status: 'unknown', host: 'fixture', identity: 'existing-context', evidence: [await f.evidence('host-readback', 'Actual existing owner identity')] });
  const intent = { ...f.base('initial-goal'), role: 'worker', objective: 'domain-feature', operation: 'goal.create', capability: 'host', status: 'intent', context: 'existing-context' };
  await assert.rejects(f.record('dispatch', { ...intent, id: 'replacement', operation: 'thread.create' }, 'lead'), /known existing owner/);
  await assert.rejects(f.record('dispatch', intent, 'lead'), /existing verified context/);
  await f.record('turn', { ...f.base('readback'), assignment: 'assignment', host: 'fixture', identity: 'existing-context', status: 'idle', ...f.observation(), evidence: [await f.evidence('host-readback', 'Actual fresh owner context readback')] });
  await f.record('capability', { ...f.base('other-host', 'lead'), host: 'different-host', operations: { 'goal.create': 'supported' }, ...f.observation(), evidence: [await f.evidence('host-readback', 'Actual other host capabilities')] });
  await assert.rejects(f.record('dispatch', { ...intent, capability: 'other-host' }, 'lead'), /same host/);
  await f.record('dispatch', intent, 'lead');
}));


test('inbox uses configured roles, real journal revisions and read-only cursors', async () => fixture(async f => {
  const view = who => f.call('inbox', '--by', who);
  await f.record('request', { ...f.base('fix'), objective: 'domain-feature', from: 'lead',
    description: 'Fix actual behavior', status: 'accepted', dependencies: [], nextActor: 'peer' });
  const first = await view('peer');
  assert.deepEqual(first.batches.map(b => b.id), ['fix']);
  assert.equal((await view('lead')).batches.length, 0);
  await f.transition('request', 'fix', { decisionOwner: 'lead', note: 'Urgent shared design conflict' });
  assert.equal((await view('lead')).batches[0].current.note, 'Urgent shared design conflict');
  const changed = await f.call('inbox', '--by', 'peer', '--since', String(first.revision));
  assert.equal(changed.batches[0].events.length, 1);
  assert.equal((await view('peer')).revision, changed.revision);
  await assert.rejects(view('unknown'), /Unknown configured role/);
  for (const invalid of ['-1', '1.1', '7e2', '999999']) {
    await assert.rejects(f.call('inbox', '--by', 'peer', '--since', invalid), /cursor/);
  }
  await assert.rejects(f.call('inbox', '--by', 'peer', '--apply'), /Read-only/);
}));

test('repeated matched relay scenarios retain failures, decisions, corrections and final submissions', () => {
  for (const size of [1, 3, 7]) {
    const state = { revision: 0, journal: [], records: { request: {}, handoff: {}, dependency: {} } };
    const put = (type, id, fields) => {
      const record = { id, owner: 'maker', ...fields };
      state.records[type][id] = record;
      state.journal.push({ sequence: ++state.revision, type, id, record });
    };
    const read = (role, cursor = 0) => inbox(state, role, cursor);
    let relays = 0;
    for (let i = 0; i < size; i++) {
      for (const note of ['review accepted', 'review accepted', 'parse failure', 'caller mismatch', 'corrected']) {
        put('request', 'review-' + i, { nextActor: 'peer', status: 'accepted', note });
        relays++;
      }
      put('dependency', 'slot-' + i, { status: 'open', producer: 'custodian', consumer: 'maker' });
      put('handoff', 'patch-' + i, { status: 'correction', receiver: 'peer', correction: 'Recheck inputs' });
    }
    const lead = read('lead');
    assert.ok(lead.batches.length <= relays * 0.25);
    const peer = read('peer');
    assert.equal(peer.batches.length, size);
    assert.deepEqual(peer.batches.flatMap(b => b.events.map(e => state.journal[e.sequence - 1].record.note)),
      Array(size).fill(['review accepted', 'review accepted', 'parse failure', 'caller mismatch', 'corrected']).flat());
    assert.equal(read('peer', peer.revision).batches.length, 0);
    assert.equal(read('maker').batches.length, 3 * size);
    assert.equal(read('custodian').batches.length, size);
    put('request', 'stop', { decisionOwner: 'lead', status: 'accepted', note: 'Urgent stop' });
    const urgent = read('lead', lead.revision);
    assert.deepEqual(urgent.batches.map(b => b.id), ['stop']);
    for (let i = 0; i < size; i++) put('handoff', 'patch-' + i, { receiver: 'lead', status: 'submitted' });
    const final = read('lead', urgent.revision);
    assert.equal(final.batches.length, size);
    assert.ok(final.batches.every(b => b.current.status === 'submitted'));
    assert.equal(final.sendsNotification, false);
  }
});

test('bootstrap profiles and the new handbook preserve the same delivery rules', async () => {
  const { readFile } = await import('node:fs/promises');
  const files = ['policies/orchestration.md', 'templates/instructions/compact-coordination.md',
    'templates/instructions/windows-suite.md', 'templates/instructions/cloud-start.md',
    'templates/workflows/autonomous-delivery/2.1.0/workflow.md',
    'skills/orchestration/references/communication.md'];
  const rules = await Promise.all(files.map(async file => {
    const text = await readFile(new URL('../' + file, import.meta.url), 'utf8');
    const block = text.replaceAll('\r\n', '\n').match(/^- Own the authorized outcome.*\n- Route findings.*\n- Immediately alert.*/m)?.[0];
    assert.ok(block?.includes('Immediately alert affected owners') && block.includes('Confirm delivery'), file);
    return block;
  }));
  assert.equal(new Set(rules).size, 1);
});


test('consumed receivers see reassignment, closure and correction after their cursor', () => {
  const state = { revision: 1, journal: [], records: { request: {} } };
  const put = (sequence, fields) => {
    const record = { id: 'fix', owner: 'maker', from: 'lead', status: 'accepted', ...fields };
    state.revision = sequence; state.records.request.fix = record;
    state.journal.push({ sequence, type: 'request', id: 'fix', record });
  };
  put(1, { nextActor: 'peer-a' });
  put(2, { nextActor: 'peer-b', note: 'Reassigned' });
  assert.equal(inbox(state, 'peer-a', 1).batches[0].events[0].sequence, 2);
  put(3, { nextActor: 'peer-b', note: 'Failed correction' });
  assert.equal(inbox(state, 'peer-b', 2).batches[0].current.note, 'Failed correction');
  put(4, { status: 'fulfilled', outcome: 'Corrected and submitted' });
  assert.equal(inbox(state, 'peer-b', 3).batches[0].events[0].sequence, 4);
  assert.equal(inbox(state, 'unrelated', 0).batches.length, 0);
});

 test('released 2.0 core requires exact reviewed explicit update to 2.1', async t => {
  const { lifecycle, readAdoption } = await import('../scripts/workflow-templates/lifecycle.mjs');
  const { readFile } = await import('node:fs/promises');
  const { fileURLToPath } = await import('node:url');
  const root = fileURLToPath(new URL('../', import.meta.url));
  const project = await mkdtemp(join(tmpdir(), 'delivery-migration-'));
  t.after(() => rm(project, {recursive:true, force:true}));
  const run = (verb, ...args) => lifecycle(root, [verb, '--project', project, '--template', 'autonomous-delivery', ...args]);
  const adopt = await run('adopt', '--version', '2.0.0', '--channel', 'compatible');
  await run('adopt', '--version', '2.0.0', '--channel', 'compatible', '--apply', '--plan-digest', adopt.planDigest);
  const held = await run('sync');
  assert.ok(held.conflicts.some(s => s.includes('Semantic contract')));
  const plan = await run('update', '--version', '2.1.0');
  assert.equal(plan.migration.explicitReviewRequired, true);
  await assert.rejects(run('update', '--version', '2.1.0', '--apply', '--plan-digest', 'wrong'), /digest/);
  const result = await run('update', '--version', '2.1.0', '--apply', '--plan-digest', plan.planDigest);
  assert.equal(result.applied, true);
  assert.equal((await readAdoption(root, project)).templateVersion, '2.1.0');
  assert.equal(await readFile(join(project, '.agents/workflows/autonomous-delivery/workflow.md'), 'utf8'), (await readFile(join(root, 'templates/workflows/autonomous-delivery/2.1.0/workflow.md'), 'utf8')).replaceAll('{{projectName}}', 'this project'));
});
