import test from 'node:test';
import assert from 'node:assert/strict';
import { allowedPlan, tick } from '../scripts/promotion/controller.mjs';

const targets=[{id:'agent-os:launcher',path:'~/.local/bin/agent-os'}];
const policy={targets,limit:1};
const plan={operations:[{...targets[0],status:'update'}],conflicts:0,planDigest:'a'.repeat(64)};
function fixture() {
  const state={quarantine:{}};
  let active='old',saved;

  const io={ liveRoot:()=>'/previous',stopped:()=>false,current:()=>active,head:()=>'new',stage:()=>({}),authorize:()=>({url:'ci',attempt:1,sequence:2}),
    preview:()=>plan,
    save:s=>{saved=structuredClone(s);},apply:()=>{assert.ok(saved.pending); active='new';},
    verify:r=>assert.equal(active,r),recover:()=>{active='old';}};
  return {io,state,run:()=>tick(io,state,policy)};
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
  f.io.verify=r=>assert.equal(r,'fixed');
  assert.equal(await f.run(),'promoted');
});
