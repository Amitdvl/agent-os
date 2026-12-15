import test from 'node:test';
import assert from 'node:assert/strict';
import { allowedPlan, tick } from '../scripts/promotion/controller.mjs';

const targets=[{id:'agent-os:launcher',path:'~/.local/bin/agent-os'}];
const policy={targets,limit:1};
const plan={operations:[{...targets[0],status:'update'}],conflicts:0,planDigest:'a'.repeat(64)};
function fixture(config = policy) {
  const state={quarantine:{}};
  let active='old',saved;

  const io={ liveRoot:()=>'/previous',stopped:()=>false,current:()=>active,head:()=>'new',freshHead:()=>'new',stage:()=>({}),authorize:()=>({url:'ci',attempt:1,sequence:2}),
    preview:()=>plan,
    save:s=>{saved=structuredClone(s);},apply:()=>{assert.ok(saved.pending); active='new';},
    verify:r=>assert.equal(active,r),recover:()=>{active='old';}};
  return {io,state,run:()=>tick(io,state,config)};
}
test('no change, no staging, stale evidence does not mutate',async()=>{
  const f=fixture();
  f.io.head=()=> 'old';
  f.io.stage=()=>assert.fail();
  assert.equal(await f.run(),'current');
  const g=fixture();
  let attempt=0;
  g.io.authorize=()=>({attempt:++attempt});
  assert.equal(await g.run(),'stale');
  assert.equal(g.io.current(),'old');
});
test('scope requires exact targets and known operation kinds',()=>{
  assert.ok(allowedPlan(plan,targets,1));
  for(const item of [{status:'create'},{id:'new'},{path:'elsewhere'}])
    assert.ok(!allowedPlan({...plan,operations:[{...plan.operations[0],...item}]},targets,1));
  assert.ok(!allowedPlan({...plan,conflicts:1},targets,1));
});
test('success and offline catch-up do not repeat installation',async()=>{
  const f=fixture();
  f.io.head=()=>{throw Error('offline')};
  await assert.rejects(f.run,/offline/);
  assert.equal(f.io.current(),'old');
  f.io.head=()=> 'new';
  assert.equal(await f.run(),'promoted');
  f.io.apply=()=>assert.fail();
  assert.equal(await f.run(),'current');
});
test('a main advance after fresh proof prevents journaling or applying stale content',async()=>{
  const f=fixture();
  let applied=false;
  f.io.freshHead=()=>'newer';
  f.io.apply=()=>{applied=true;};
  assert.equal(await f.run(),'stale');
  assert.equal(applied,false);
  assert.equal(f.state.pending,undefined);
});
test('local release drift during the main lookup is checked before current or quarantine returns',async()=>{
  const current=fixture();
  current.io.head=()=>{current.io.current=()=>{throw Error('live drift');};return 'old';};
  await assert.rejects(current.run,/live drift/);
  const quarantined=fixture();
  quarantined.state.quarantine.new='prior-attempt';
  quarantined.io.head=()=>{quarantined.io.current=()=>{throw Error('live drift');};return 'new';};
  await assert.rejects(quarantined.run,/live drift/);
});
test('a stop raised during the main lookup pauses after the local release readback',async()=>{
  const f=fixture();
  f.io.head=()=>{f.io.stopped=()=>true;return 'old';};
  assert.equal(await f.run(),'paused');
});
test('crash recovery before networking or pause, do not lose conflict',async()=>{
  const f=fixture();
  f.state.pending={id:'tx',revision:'new',previous:'old'};
  f.io.stopped=()=>true;
  f.io.status=()=>assert.fail();
  f.io.recover=()=>{throw Error('local edit');};
  await assert.rejects(f.run,/local edit/);
  assert.ok(f.state.pending);
  f.io.recover=()=>{};
  assert.equal(await f.run(),'restored');
  assert.equal(await f.run(),'paused');
});
test('failed readback restores, quarantine survives until a new head',async()=>{
  const f=fixture();
  f.io.verify=r=>assert.equal(r,'old');
  assert.equal(await f.run(),'restored');
  assert.equal(f.io.current(),'old');
  assert.equal(await f.run(),'quarantined');
  f.io.head=()=> 'fixed';
  f.io.freshHead=()=> 'fixed';
  f.io.verify=r=>assert.equal(r,'fixed');
  assert.equal(await f.run(),'promoted');
});

const guided = {
  policy: { mode: 'verified-main' },
  targets: [
    ...targets,
    { id: 'codex:topic:implementation', path: '~/.codex/agent-os-topics/implementation.md' },
    { id: 'claude-code:topic:coordination', path: '~/.claude/agent-os-topics/coordination.md' },
  ],
  limit: 3,
};
const updates = guided.targets.map(target => ({ ...target, status: 'update' }));

test('only verified-main promotes enrolled guided topics and restores a failed readback', async () => {
  const preview = () => ({ ...plan, operations: updates });
  assert.equal(allowedPlan(preview(), guided.targets, guided.limit), false);
  const f = fixture(guided);
  f.io.preview = preview;
  assert.equal(await f.run(), 'promoted');
  assert.equal(f.state.expected, 'new');

  const failed = fixture(guided);
  failed.io.preview = preview;
  failed.io.verify = revision => assert.equal(revision, 'old');
  assert.equal(await failed.run(), 'restored');
  assert.equal(failed.io.current(), 'old');
  assert.equal(await failed.run(), 'quarantined');
});

test('verified-main still rejects drift, target changes and excess writes before journaling', async () => {
  for (const [change, limit = guided.limit] of [
    [{ retainedDrift: [{ id: 'codex:allow-rules' }] }],
    [{ conflicts: 1 }],
    [{ operations: updates.slice(1) }],
    [{ operations: [...updates, { id: 'codex:topic:extra', path: '~/extra', status: 'create' }] }],
    [{ operations: [updates[0], updates[1], updates[1]] }],
    [{ operations: updates.with(1, { ...updates[1], path: '~/elsewhere' }) }],
    [{ operations: updates.with(1, { ...updates[1], status: 'create' }) }],
    [{}, 2],
  ]) {
    const f = fixture({ ...guided, limit });
    f.io.preview = () => ({ ...plan, operations: updates, ...change });
    f.io.save = f.io.apply = () => assert.fail('unapproved transaction');
    await assert.rejects(f.run, /outside enrollment/);
    assert.equal(f.io.current(), 'old');
    assert.equal(f.state.pending, undefined);
  }
});

test('verified-main does not grant write access to enrolled execution allow rules', () => {
  const rules = { id: 'codex:allow-rules', path: '~/.codex/rules/agent-os.rules' };
  const enrolled = [...guided.targets, rules];
  for (const status of ['unchanged', 'update']) {
    const operations = [...updates, { ...rules, status }];
    assert.equal(allowedPlan({ ...plan, operations }, enrolled, 4, 'verified-main'), status === 'unchanged');
  }
});
