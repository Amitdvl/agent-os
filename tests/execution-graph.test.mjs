import assert from 'node:assert/strict';
import test from 'node:test';
import { create, change, evaluate } from '../bootstrap/execution/graph.mjs';

const task = (id, deps = [], requires = ['result']) => ({ id, title: `Deliver ${id}`, requires, deps, owner: 'builder' });
const input = (tier = 'managed') => ({ request: 'Deliver the requested result', tier, owner: 'lead',
  requirements: [{ id: 'result', outcome: 'The user can complete the journey' }],
  tasks: [task('build'), task('check', ['build'])] });
const evidence = { summary: 'Behavior exercised successfully', files: [{ path: 'proof.json', sha256: 'a'.repeat(64) }] };
const verify = (state, id) => change(state, { type: 'verify', id, evidence });
const finished = (tier = 'managed') => verify(verify(create(input(tier)), 'build'), 'check');

test('create preserves original scope and produces deterministic JSON without mutating the input', () => {
  const source = input();
  const before = structuredClone(source);
  const state = create(source);
  assert.deepEqual(source, before);
  assert.deepEqual(state.original, source);
  assert.deepEqual(JSON.parse(JSON.stringify(state)), state);
  assert.deepEqual(evaluate(state).ready, ['build']);
  source.tasks[0].title = 'changed outside engine';
  assert.equal(state.tasks[0].title, 'Deliver build');
});

test('all tiers require fresh evidence before completion', () => {
  for (const tier of ['tracked', 'managed', 'supervised']) {
    let state = create(input(tier));
    assert.equal(evaluate(state).complete, false);
    state = verify(state, 'build');
    assert.equal(evaluate(state).complete, false);
    state = verify(state, 'check');
    assert.equal(evaluate(state).status, tier === 'supervised' ? 'audit' : 'complete');
  }
});

test('invalid plans reject duplicate identities, unknown references, cycles and empty scope', () => {
  const cases = [
    { requirements: [] },
    { requirements: [input().requirements[0], input().requirements[0]] },
    { tasks: [task('build'), task('build')] },
    { tasks: [task('build', ['absent'])] },
    { tasks: [task('build', [], ['absent'])] },
    { tasks: [task('build', ['build'])] },
    { tasks: [task('build', ['check']), task('check', ['build'])] },
    { tasks: [task('build', [], [])] },
    { tasks: [task('build', [], ['result', 'result'])] },
    { tier: 'unknown' },
    { owner: '' },
  ];
  for (const override of cases) assert.throws(() => create({ ...input(), ...override }));
});

test('unplanned requirements remain visible and prevent an empty plan from completing', () => {
  const state = create({ ...input(), tasks: [] });
  assert.deepEqual(evaluate(state).uncovered, ['result']);
  assert.equal(evaluate(state).complete, false);
  assert.match(evaluate(state).next, /Expand/);
  assert.equal(evaluate(change(state, { type: 'expand', tasks: [task('deliver')] })).status, 'active');
});

test('start enforces dependencies and reports active work', () => {
  let state = create(input());
  assert.throws(() => change(state, { type: 'start', id: 'check' }), /not ready/);
  assert.throws(() => verify(state, 'check'), /dependencies/);
  state = change(state, { type: 'start', id: 'build' });
  assert.deepEqual(evaluate(state).active, ['build']);
  assert.equal(evaluate(state).status, 'active');
  assert.throws(() => change(state, { type: 'start', id: 'build' }), /not ready/);
});

test('verification rejects missing, malformed, duplicate and explicitly stale artifacts', () => {
  const state = create(input());
  for (const bad of [undefined, {}, { summary: 'ok', files: [] },
    { summary: '', files: evidence.files }, { summary: 'ok', files: [{ path: 'x', sha256: 'abc' }] },
    { ...evidence, files: [evidence.files[0], evidence.files[0]] },
    { ...evidence, generation: 8 }]) {
    assert.throws(() => change(state, { type: 'verify', id: 'build', evidence: bad }));
  }
  assert.equal(state.revision, 0);
  assert.equal(state.tasks[0].evidence, null);
});

test('invalidation propagates through transitive consumers and requires fresh correction evidence', () => {
  let state = create({ ...input(), tasks: [task('a'), task('b', ['a']), task('c', ['b']), task('independent')] });
  for (const id of ['a', 'b', 'c', 'independent']) state = verify(state, id);
  const prior = structuredClone(state);
  state = change(state, { type: 'invalidate', id: 'a', reason: 'artifact digest drift' });
  assert.deepEqual(state.tasks.map(item => item.status), ['pending', 'pending', 'pending', 'verified']);
  assert.deepEqual(state.tasks.map(item => item.generation), [1, 1, 1, 0]);
  assert.equal(evaluate(state).complete, false);
  assert.equal(prior.tasks[0].status, 'verified');
  assert.throws(() => change(state, { type: 'verify', id: 'a', evidence: { ...evidence, generation: 0 } }), /stale/);
  for (const id of ['a', 'b', 'c']) state = verify(state, id);
  assert.equal(evaluate(state).complete, true);
});

test('loaded verified states with missing or stale evidence cannot claim completion', () => {
  const bad = finished();
  bad.tasks[0].generation++;
  assert.throws(() => evaluate(bad), /stale or missing/);
  assert.throws(() => change(bad, { type: 'pause', reason: 'stop' }), /stale or missing/);
  const absent = finished();
  absent.tasks[1].evidence = null;
  assert.throws(() => evaluate(absent), /stale or missing/);
});

test('block and recovery retain actionable details and prevent verification shortcuts', () => {
  let state = create(input());
  assert.throws(() => change(state, { type: 'block', id: 'build', reason: 'missing permission' }), /owner/);
  state = change(state, { type: 'block', id: 'build', reason: 'permission missing', owner: 'lead', next: 'Request exact target approval' });
  assert.equal(evaluate(state).status, 'blocked');
  assert.deepEqual(evaluate(state).blocked, [{ id: 'build', reason: 'permission missing', owner: 'lead', next: 'Request exact target approval' }]);
  assert.throws(() => verify(state, 'build'), /recovery/);
  state = change(state, { type: 'recover', id: 'build', summary: 'Exact target authority confirmed' });
  assert.deepEqual(evaluate(state).ready, ['build']);
  assert.equal(state.history.at(-1).event.summary, 'Exact target authority confirmed');
  assert.throws(() => change(state, { type: 'recover', id: 'build', summary: 'again' }), /no hold/);
});

test('worker, recovery and dependency waits expose their owners and exit actions', () => {
  for (const kind of ['worker', 'recovery', 'dependency']) {
    let state = change(create(input()), { type: 'wait', id: 'build', kind,
      reason: 'Awaiting bounded result', owner: 'worker', next: 'Read the submitted evidence' });
    assert.equal(evaluate(state).status, 'waiting');
    assert.equal(evaluate(state).waiting[0].kind, kind);
    state = change(state, { type: 'recover', id: 'build', summary: 'Submission received' });
    assert.equal(evaluate(state).status, 'active');
  }
});

test('a hold does not hide available independent work', () => {
  const state = change(create({ ...input(), tasks: [task('build'), task('other')] }), {
    type: 'block', id: 'build', reason: 'Access', owner: 'lead', next: 'Resolve access' });
  assert.equal(evaluate(state).status, 'active');
  assert.deepEqual(evaluate(state).ready, ['other']);
  assert.equal(evaluate(state).blocked.length, 1);
});

test('pause holds execution until an explicit resume, including completed candidates', () => {
  let state = change(create(input()), { type: 'pause', reason: 'Human requested stop' });
  assert.equal(evaluate(state).status, 'paused');
  assert.deepEqual(evaluate(state).ready, []);
  assert.throws(() => verify(state, 'build'), /paused/);
  assert.throws(() => change(state, { type: 'expand', tasks: [task('other')] }), /paused/);
  state = change(state, { type: 'invalidate', id: 'build' });
  state = change(state, { type: 'resume' });
  assert.equal(evaluate(state).status, 'active');
  assert.throws(() => change(state, { type: 'resume' }), /not paused/);
  assert.equal(evaluate(change(finished(), { type: 'pause', reason: 'Do not close yet' })).complete, false);
});

test('plan expansion reopens completion without discarding existing evidence', () => {
  const initial = finished();
  const state = change(initial, { type: 'expand', tasks: [task('delivery', ['check'])] });
  assert.equal(evaluate(state).complete, false);
  assert.deepEqual(evaluate(state).ready, ['delivery']);
  assert.deepEqual(state.tasks[0].evidence, initial.tasks[0].evidence);
  assert.deepEqual(state.original, initial.original);
  assert.throws(() => change(state, { type: 'expand', tasks: [task('delivery')] }), /duplicate/);
});

test('scope amendments retain original and version history while preventing scope deletion', () => {
  let state = finished();
  const requirements = [...state.requirements, { id: 'delivery', outcome: 'The result reaches its destination' }];
  state = change(state, { type: 'amend', reason: 'Human added delivery', requirements });
  assert.equal(state.scopeVersions.length, 2);
  assert.equal(state.original.requirements.length, 1);
  assert.deepEqual(evaluate(state).uncovered, ['delivery']);
  assert.equal(evaluate(state).complete, false);
  assert.throws(() => change(state, { type: 'amend', reason: 'Drop new scope', requirements: state.original.requirements }), /drop/);
  assert.throws(() => change(state, { type: 'amend', reason: 'Rewrite', requirements: requirements.map(item => ({ ...item, outcome: 'easier' })) }), /rewrite/);
  state = change(state, { type: 'expand', tasks: [task('ship', ['check'], ['delivery'])] });
  assert.equal(evaluate(verify(state, 'ship')).complete, true);
});

test('supervised audit requires independent review and a fully evidenced candidate', () => {
  const acceptance = { type: 'audit', reviewer: 'independent', result: 'accept', summary: 'Journey and scope independently checked' };
  assert.throws(() => change(create(input('supervised')), acceptance), /incomplete/);
  let state = finished('supervised');
  for (const reviewer of ['lead', 'builder']) assert.throws(() => change(state, { ...acceptance, reviewer }), /independent/);
  assert.equal(evaluate(state).status, 'audit');
  state = change(state, acceptance);
  assert.equal(evaluate(state).complete, true);
  assert.equal(state.audit.revision, state.revision);
  state = change(state, { type: 'expand', tasks: [task('ship', ['check'])] });
  assert.equal(state.audit, null);
  state = verify(state, 'ship');
  assert.equal(evaluate(state).status, 'audit');
});

test('audit rejection reopens affected work and its consumers for correction', () => {
  let state = finished('supervised');
  state = change(state, { type: 'audit', reviewer: 'independent', result: 'reject', summary: 'The journey fails under retry', ids: ['build'] });
  assert.deepEqual(state.tasks.map(item => item.status), ['pending', 'pending']);
  assert.equal(state.audit.result, 'reject');
  assert.equal(evaluate(state).complete, false);
  state = verify(verify(state, 'build'), 'check');
  assert.equal(evaluate(state).status, 'audit');
  assert.equal(state.tasks[0].correction, 'The journey fails under retry');
});

test('unknown events, unknown tasks and false completion events fail atomically', () => {
  const state = create(input());
  const snapshot = JSON.stringify(state);
  for (const event of [{ type: 'complete' }, { type: 'verify', id: 'absent', evidence },
    { type: 'audit', reviewer: 'reviewer', result: 'reject', summary: 'failure', ids: ['absent'] },
    { type: 'reopen', id: 'build', reason: '' }]) assert.throws(() => change(state, event));
  assert.equal(JSON.stringify(state), snapshot);
});

test('JSON round trips preserve graph behavior across process boundaries', () => {
  const state = JSON.parse(JSON.stringify(finished('supervised')));
  const accepted = change(state, { type: 'audit', reviewer: 'independent', result: 'accept', summary: 'Verified persisted candidate' });
  assert.equal(evaluate(JSON.parse(JSON.stringify(accepted))).complete, true);
  assert.deepEqual(evaluate(state), evaluate(JSON.parse(JSON.stringify(state))));
});

test('persisted snapshots cannot silently change original scope, tasks, tier or audit identity', () => {
  const accepted = change(finished('supervised'), {
    type: 'audit', reviewer: 'independent', result: 'accept', summary: 'Accepted independently' });
  for (const corrupt of [
    state => { state.tier = 'tracked'; },
    state => { state.request = 'An easier request'; },
    state => { state.owner = 'different owner'; },
    state => { state.tasks.pop(); },
    state => { state.tasks[1].requires = []; },
    state => { state.audit.reviewer = 'builder'; },
    state => { state.audit.reviewer = 'substituted independent reviewer'; },
    state => { state.audit.revision--; },
    state => { state.history.pop(); },
    state => { state.requirements[0].outcome = 'easier'; },
  ]) {
    const snapshot = structuredClone(accepted);
    corrupt(snapshot);
    assert.throws(() => evaluate(snapshot));
  }
  const expanded = change(finished(), { type: 'expand', tasks: [task('delivery')] });
  expanded.tasks.pop();
  assert.throws(() => evaluate(expanded), /dropped/);
});

test('evidence invalidation cannot implicitly recover a blocker or worker wait', () => {
  for (const type of ['block', 'wait']) {
    let state = change(create(input()), { type, id: 'build', kind: 'worker',
      reason: 'External dependency', owner: 'owner', next: 'Obtain the missing result' });
    state = change(state, { type: 'invalidate', id: 'build' });
    assert.equal(evaluate(state).status, type === 'block' ? 'blocked' : 'waiting');
    assert.throws(() => verify(state, 'build'), /recovery/);
  }
});
