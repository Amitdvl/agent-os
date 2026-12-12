import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimate } from '../scripts/thread-economics.mjs';
const usage = (uncachedInput,cachedInput=0) => ({uncachedInput,cachedInput,output:0});
test('floating point ties cannot trigger a fresh-thread recommendation',()=>{
  const result=estimate({...plan,carry:{setup:usage(0),perCall:usage(8000)},
    fresh:{setup:usage(6000),perCall:usage(6000)}});
  assert.equal(result.firstStrictSavingCallWhenFreshStepCheaper,4);
  assert.equal(result.screen,'test-continuation');
});
const plan = {model:'gpt-6.1-sol',remainingCalls:3,independent:true,verifiedHandoff:true,
  carry:{setup:usage(0),perCall:usage(0,400000)},
  fresh:{setup:usage(25000),perCall:usage(0,50000)}};
test('charge transfer and require recoverable independent work',()=>{
  assert.equal(estimate(plan).firstStrictSavingCallWhenFreshStepCheaper,2);
  assert.equal(estimate(plan).screen,'test-fresh');
  assert.equal(estimate({...plan,remainingCalls:1}).screen,'test-continuation');
  assert.equal(estimate({...plan,independent:false}).screen,'preserve-continuity');
  assert.equal(estimate({...plan,verifiedHandoff:false}).screen,'verify-handoff');
  assert.equal(estimate({...plan,fresh:plan.carry}).firstStrictSavingCallWhenFreshStepCheaper,null);
  assert.throws(()=>estimate({...plan,remainingCalls:-1}));
});
