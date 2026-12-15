import '../scripts/cloud-publication/bridge.test.mjs';
import '../scripts/cloud-publication/clearance.test.mjs';
import '../scripts/cloud-publication/editor.test.mjs';
import '../scripts/cloud-publication/task.test.mjs';
import {checkShell} from '../scripts/cloud-publication/shell.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {checkPublication} from '../scripts/cloud-publication/provenance.mjs';

test('a manual correction or a later publication cannot qualify a failed browser attempt',()=>{
  const now=Date.now(), editUrl='edit', revision='b'.repeat(40), clearance='c'.repeat(64);
  const plan={editUrl,revision,sourceConfig:'cfg',priorVersion:'old'};
  const status={source_config_id:'cfg',source_config_version_id:'old',latest_published_config_version_id:'old',
    spec_revision:1,observed_spec_revision:1,connectivity:'connected',failure:null,environment_id:'task'};
  const base={editUrl,observedAt:now-1000,structuredContent:status};
  const attempt={editUrl,base,clearance,expires:now+20000,startedAt:new Date(now-900).toISOString()};
  const saved={editorId:'id',startSha256:'start',savedAt:new Date(now-500).toISOString()};
  const editor={revision,id:'id',published:true,hash:'start'};
  const receipt={editUrl,editorId:'id',revision,clearance,observedAt:now,exclusive:true,
    structuredContent:{...status,latest_published_config_version_id:'new'}};
  const check=(delta={},version='new',a=attempt)=>checkPublication(plan,a,saved,editor,{...receipt,...delta},version);
  check();
  assert.throws(()=>check({},'corrected'));
  assert.throws(()=>check({},'new',{...attempt,base:undefined}));
  assert.throws(()=>check({},'new',{...attempt,expires:now}));
  for(const delta of [{editorId:'other'},{exclusive:false},{observedAt:now-600},{clearance:'wrong'},
    {structuredContent:status},{structuredContent:{...receipt.structuredContent,environment_id:'other'}}])
    assert.throws(()=>check(delta));
});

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

import {verifyCapture} from '../scripts/cloud-publication/publish.mjs';

test('restoration requires a bound runtime, Node and measured passing trials', async()=>{
  const revision='a'.repeat(40), sourceConfig='test', version='a'.repeat(64)+'~cecfgver_1234';
  const status={source_config_id:sourceConfig,source_config_version_id:version,latest_published_config_version_id:version,
    environment_id:'runtime',spec_revision:1,observed_spec_revision:1,connectivity:'connected',failure:null};
  const run={accepted:true,failures:[]};
  const report={version:1,mode:'measured',cases:['code','action','handoff','research'].map(id=>({id,runs:{baseline:run,candidate:run}}))};
  const check=(delta={},extra={})=>verifyCapture(async name=>{
    if(name in extra)return extra[name];
    if(name.endsWith('.exit'))return '0';
    if(name.endsWith('environment_status.json'))return JSON.stringify({structuredContent:{...status,...delta}});
    if(name.endsWith('head.stdout'))return revision;
    if(name.endsWith('origin.stdout'))return 'https://github.com/Amitdvl/agent-os.git';
    if(name.endsWith('status.stdout'))return '';
    if(name==='resolve.stdout')return '/workspace/agent-os/bin/agent-os';
    if(name==='node.stdout')return 'v24.22.3';
    if(name==='trials.stdout')return JSON.stringify({report});
    throw Error('Unexpected receipt');
  },{revision,sourceConfig,priorVersion:'prior'});
  assert.equal(await check(),version);
  for(const delta of [{environment_id:undefined},{environment_id:' '},{spec_revision:undefined,observed_spec_revision:undefined},
    {observed_spec_revision:0},{latest_published_config_version_id:'other'}]) await assert.rejects(check(delta));
  for(const extra of [{'node.exit':'1'},{'node.stdout':''},{'node.stdout':'v18.1.0'},
    {'trials.stdout':JSON.stringify({report:{...report,mode:'simulated'}})}]) await assert.rejects(check({},extra));
});
