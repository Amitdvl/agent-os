import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,writeFile,rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { profile, profileCommand } from '../scripts/codex-profile.mjs';
import { standardCredits } from '../scripts/codex-pricing.mjs';
import { execDelta } from '../scripts/context-evaluation.mjs';

const from='2026-01-01T00:00:00Z', until='2026-02-01T00:00:00Z';
const usage={input_tokens:100,cached_input_tokens:90,output_tokens:10,reasoning_output_tokens:7};
const meta={id:'private-thread',parent_thread_id:'parent-secret',cwd:'private-directory'};
const record={thread_id:meta.id,response_id:'private-response',root_turn_id:'private-root',usage,thread_token_usage:{total_tokens:110}};
const event=(type,payload,timestamp=from)=>({timestamp,type,payload});
const rows=[event('session_meta',meta),event('turn_context',{model:'gpt-6.1-sol',effort:'high'}),
  event('response_item',{type:'function_call',name:'wait',arguments:'secret-input'}),
  event('event_msg',{type:'token_count'}),event('token_usage_record',record),
  event('token_usage_record',{...record,root_turn_id:'outside'},until)];
async function fixture(t) {
  const sessions=await mkdtemp(join(tmpdir(),'profile-test-'));
  t.after(()=>rm(sessions,{recursive:true,force:true}));
  const put=async (name,data)=>{
    const path=join(sessions,name+'.jsonl');
    await writeFile(path,data.map(x=>JSON.stringify(x)).join('\n')+'\n');
    return path;
  };
  return {put,opts:{sessions,from,until,detail:true}};
}
test('finite ranges count response deltas once, redact identities, separate child and cache',async t=>{
  const {put,opts}=await fixture(t);
  await put('a',rows);
  const result=await profile(opts);
  assert.equal(result.total.responses,1);
  assert.equal(result.total.standardCredits,.003225);
  assert.equal(result.total.reasoningKnown,7);
  assert.equal(result.groups.speed[0].id,'unknown');
  assert.equal(result.sizes.child,1);
  assert.equal(result.coverage.waitCalls,1);
  assert.doesNotMatch(JSON.stringify(result),/private-|secret/);
  assert.equal(standardCredits('gpt-6.3-astra',result.total),.0129);
  assert.throws(()=>standardCredits('unsupported',result.total));
  assert.equal(result.accountUsage,null);
});
test('reject overlaps, foreign identities, invalid counters and malformed private inputs',async t=>{
  const {put,opts}=await fixture(t);
  for (const extra of [record,{...record,thread_id:'other'},{...record,response_id:'new',usage:{...usage,cached_input_tokens:101}}]){
    await put('a',[...rows,event('token_usage_record',extra)]);
    await assert.rejects(profile(opts));
  }
  await writeFile(await put('a',[]),'secret-fragment');
  await assert.rejects(profileCommand(['--sessions',opts.sessions,'--from',from,'--until',until]),
    e=>!e.message.includes('secret') && !e.message.includes(opts.sessions));
});
test('objective ledger charges failed work and withholds an incomplete denominator',async t=>{
  const {put,opts}=await fixture(t);
  const second={...record,response_id:'other',root_turn_id:'other',thread_token_usage:{total_tokens:220}};
  await put('a',[...rows,event('compacted',{}),event('token_usage_record',second)]);
  const x=await profile(opts);
  assert.equal(x.coverage.compactions,1);
  const objectives=x.groups.root.map(({id},i)=>({id:'objective-'+i,proof:'independent-'+i,roots:[id],accepted:i===0}));
  assert.equal((await profile({...opts,objectives})).outcomes.standardCreditsPerAccepted,.00645);
  assert.equal((await profile({...opts,objectives:objectives.slice(1)})).outcomes.standardCreditsPerAccepted,null);
  await assert.rejects(profile({...opts,objectives:[...objectives,{...objectives[0],id:'collision'}]}));
  await put('a',[...rows,event('token_usage_record',{...second,model:'unpriced-private'})]);
  const y=await profile({...opts,objectives});
  assert.equal(y.outcomes.standardCreditsPerAccepted,null);
  assert.equal(y.total.standardCredits,null);
  assert.doesNotMatch(JSON.stringify(y),/unpriced-private/);
});
test('incomplete boundary and legacy streams block accepted cost',async t=>{
  const {put,opts}=await fixture(t);
  await put('a',[event('session_meta',meta),
    event('token_usage_record',{...record,response_id:'earlier'},'2025-12-31T23:59:59Z'),
    event('token_usage_record',{...record,model:'gpt-6.1-sol',thread_token_usage:{total_tokens:330}})]);
  await put('b',[event('session_meta',meta),event('event_msg',{type:'token_count',info:{}})]);
  const x=await profile(opts);
  assert.equal(x.coverage.deltaGaps,1);
  assert.equal(x.coverage.partialRoots,1);
  assert.equal(x.coverage.unsupportedFiles,1);
  const objectives=[{id:'task',roots:[x.groups.root[0].id],accepted:true,proof:'report'}];
  assert.equal((await profile({...opts,objectives})).outcomes.standardCreditsPerAccepted,null);
});
test('resumed exec cumulative receipts subtract preparation exactly once',async t=>{
  const {put}=await fixture(t);
  const events=(u,thread_id='a')=>[{type:'thread.started',thread_id},{type:'turn.started'},{type:'turn.completed',usage:u}];
  const prior=await put('before',events(usage));
  const after=await put('after',events({...usage,input_tokens:150,cached_input_tokens:125,output_tokens:20,reasoning_output_tokens:8}));
  assert.deepEqual(await execDelta(after,prior),{uncachedInput:15,cachedInput:35,output:10,reasoning:1});
  await assert.rejects(execDelta(prior,after));
  await assert.rejects(execDelta(after,after));
  await assert.rejects(execDelta(after,await put('other',events(usage,'b'))));
});

test('duplicate session metadata rejects all totals and exposes only bounded file ordinals', async t => {
  const {put,opts}=await fixture(t);
  for (let i=0;i<7;i++) await put('private-'+i,[rows[0],event('session_meta',{id:'secret'})]);
  await assert.rejects(profileCommand(['--sessions',opts.sessions,'--from',from,'--until',until]),
    {message:'duplicate metadata in 7 file(s), first ordinals 1,2,3,4,5'});
});

test('a falsy session header cannot hide a second identity', async t => {
  const {put,opts}=await fixture(t);
  await put('invalid',[event('session_meta',null),...rows]);
  await assert.rejects(profile(opts), /duplicate metadata in 1 file/);
});
