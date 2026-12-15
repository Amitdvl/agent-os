import '../scripts/cloud-publication/bridge.test.mjs';
import '../scripts/cloud-publication/clearance.test.mjs';
import '../scripts/cloud-publication/editor.test.mjs';
import '../scripts/cloud-publication/task.test.mjs';
import {checkShell} from '../scripts/cloud-publication/shell.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

test('fresh shell requires the pinned checkout, successful help and every trial arm',()=>{
  const revision='a'.repeat(40);
  const run=()=>({accepted:true,failures:[]});
  const cases=['action','code','research','handoff'].map(id=>({id,runs:{baseline:run(),candidate:run()}}));
  const result=()=>[revision,'/workspace/agent-os/bin/agent-os','v24.22.3','help=0',
    JSON.stringify({report:{version:1,mode:'measured',cases}}),revision].join('\n');
  assert.equal(checkShell(result(),revision).arms,8);
  for(const broken of [result().replace('help=0','help=1'),result()+'b',result().replace(revision,'stale'),
    result().replace('v24','v18'),result().replace('agent-os/bin','wrong/bin')])
    assert.throws(()=>checkShell(broken,revision));
  cases[2].runs.candidate.accepted=false;
  assert.throws(()=>checkShell(result(),revision));
  cases[2].runs.candidate.accepted=true;
  cases[1].runs.baseline.failures.push('error');
  assert.throws(()=>checkShell(result(),revision));
});
