import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm, realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {requestBrowser} from './bridge.mjs';

test('bridge rejects an unrelated accepted revision or tree before queuing any browser operation',async t=>{
  const bridge=await realpath(await mkdtemp(join(tmpdir(),'cloud-exact-review-')));
  t.after(()=>rm(bridge,{recursive:true,force:true}));
  const setupUrl='https://chatgpt.com/local/11111111-1111-1111-1111-111111111111';
  const reviewFile=join(bridge,'review.json'),config={bridge,setupUrl,stateDirectory:bridge,sourceConfig:'cfg',reviewFile};
  await writeFile(join(bridge,'binding.json'),JSON.stringify({task:setupUrl,stateDirectory:bridge,stopPath:join(bridge,'STOP'),sourceConfig:'cfg',reviewer:'peer'}));
  const plan={revision:'a'.repeat(40),tree:'b'.repeat(40)};
  for(const mismatch of [{revision:'c'.repeat(40),tree:plan.tree},{revision:plan.revision,tree:'d'.repeat(40)}]){
    await writeFile(reviewFile,JSON.stringify({decision:'ACCEPT',independent:true,reviewer:'peer',...mismatch}));
    await assert.rejects(requestBrowser(config,'publish',plan),/exact revision\/tree review/);
    await assert.rejects(readFile(join(bridge,'job.json')),e=>e.code==='ENOENT');
  }
});
