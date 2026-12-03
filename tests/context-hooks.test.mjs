import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { codexUsage, claudeUsage, ingest } from '../templates/hooks/context-efficiency/usage.mjs';
import { project } from '../templates/hooks/context-efficiency/status.mjs';

const tool = 'mcp__codex_app__read_thread';
const make = () => ({ hook_event_name:'PostToolUse', tool_name:tool, tool_input:{threadId:'worker',includeTurns:false}, tool_response:{content:[{type:'text',text:JSON.stringify({thread:{id:'worker',status:'running',title:'Worker',preview:'z'.repeat(9000)},turns:[]})}]} });
const event = () => ({hook_event_name:'PostModelRequest',session_id:'private-session',turn_id:'private-turn',agent_id:'private-agent',status:'completed',error:'private-error',cwd:'private-path',prompt:'private-prompt',token_usage:{input_tokens:100,cached_input_tokens:25,output_tokens:30,reasoning_output_tokens:10,total_tokens:130}});
test('only documented metadata is pseudonymized and written to an opt-in private store', async t => {
  const dir = await mkdtemp(join(tmpdir(),'hook-usage-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  assert.equal(await ingest(event(), undefined), false);
  assert.equal(await ingest(event(), dir), true);
  const files = await readdir(dir), name = files.find(n=>n.startsWith('usage-'));
  const text = await readFile(join(dir,name),'utf8'), record=JSON.parse(text);
  assert.doesNotMatch(text, /private|prompt|cwd|error/);
  assert.equal(record.usage.cached_input_tokens,25);
  assert.match(record.aggregation,/do-not-sum/);
  assert.equal(record.session.length,64);
  assert.equal(codexUsage({...event(),token_usage:{input_tokens:1,cached_input_tokens:2,output_tokens:1,reasoning_output_tokens:0,total_tokens:2}},Buffer.alloc(32)),null);
  assert.equal(claudeUsage({input_tokens:2,cache_creation_input_tokens:1,cache_read_input_tokens:3,output_tokens:4}).output_tokens,4);
  assert.equal(claudeUsage({input_tokens:2,output_tokens:4}),null);
});
test('metadata hook stdin protocol emits no private data and no stdout', () => {
  const env = {...process.env}; delete env.AGENT_CONTEXT_USAGE_STORE;
  const p=spawnSync(process.execPath,[resolve('templates/hooks/context-efficiency/usage.mjs')],{input:JSON.stringify(event()),encoding:'utf8',env});
  assert.equal(p.status,0); assert.equal(p.stdout,''); assert.equal(p.stderr,'');
});
test('known narrowed status call produces the two documented host output formats', () => {
  const e=make();
  const c=project(e,'codex',tool); assert.equal(c.decision,'block'); assert.equal(JSON.parse(c.reason).thread.id,'worker');
  const a=project(e,'claude',tool); assert.equal(a.hookSpecificOutput.hookEventName,'PostToolUse'); assert.equal(JSON.parse(a.hookSpecificOutput.updatedToolOutput[0].text).thread.id,'worker');
  assert.ok(Buffer.byteLength(c.reason)<Buffer.byteLength(e.tool_response.content[0].text));
});
test('only explicit status intent and known successful payloads can be projected', () => {
  const variants=[
    e=>{delete e.tool_input.includeTurns}, e=>{e.tool_input.includeTurns=true}, e=>{e.tool_input.itemCursor='x'},
    e=>{e.tool_response.isError=true}, e=>{e.tool_response.content.push({type:'image'})},
    e=>{e.tool_response.content[0].text='not-json'}, e=>{e.tool_name='Bash'},
    e=>{const b=JSON.parse(e.tool_response.content[0].text); b.thread.error='failure'; e.tool_response.content[0].text=JSON.stringify(b)},
    e=>{const b=JSON.parse(e.tool_response.content[0].text); b.thread.status='failed'; e.tool_response.content[0].text=JSON.stringify(b)},
    e=>{const b=JSON.parse(e.tool_response.content[0].text); b.thread.unrecognized='important'; e.tool_response.content[0].text=JSON.stringify(b)},
    e=>{const b=JSON.parse(e.tool_response.content[0].text); b.turns=[{items:[]}]; e.tool_response.content[0].text=JSON.stringify(b)},
  ];
  for(const change of variants) {const e=make();change(e);assert.equal(project(e,'codex',tool),null);}
  assert.equal(project(make(),'codex',undefined),null);
});
test('status hook CLI passes through unconfigured events with empty output', () => {
  const env={...process.env}; delete env.AGENT_CONTEXT_STATUS_TOOL;
  const p=spawnSync(process.execPath,[resolve('templates/hooks/context-efficiency/status.mjs'),'codex'],{input:JSON.stringify(make()),encoding:'utf8',env});
  assert.equal(p.status,0); assert.equal(p.stdout,'');
});
import { ingestClaude } from '../templates/hooks/context-efficiency/usage.mjs';
test('explicit Claude usage ingestion requires an attempt ID and deduplicates it', async t => {
  const dir = await mkdtemp(join(tmpdir(),'hook-claude-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const item = { session_id:'private-session', turn_id:'private-turn', attempt_id:'private-attempt', usage:{input_tokens:2,cache_creation_input_tokens:1,cache_read_input_tokens:3,output_tokens:4}, prompt:'private-prompt' };
  assert.equal(await ingestClaude(item,dir),true);
  assert.equal(await ingestClaude(item,dir),false);
  const files = (await readdir(dir)).filter(n=>n.startsWith('usage-'));
  assert.equal(files.length,1);
  const text = await readFile(join(dir,files[0]),'utf8');
  assert.doesNotMatch(text,/private|prompt/);
  assert.equal(JSON.parse(text).usage.output_tokens,4);
});
test('usage storage inside a Git checkout is rejected', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'hook-usage-repo-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const git = spawnSync('git', ['init', '--quiet', dir], { encoding: 'utf8' });
  assert.equal(git.status, 0, git.stderr);
  await assert.rejects(ingest(event(), dir), /store inside git/);
});
test('status hook command emits the selected host protocol only when opted in', () => {
  const env={...process.env,AGENT_CONTEXT_STATUS_TOOL:tool};
  for (const host of ['codex','claude']) {
    const p=spawnSync(process.execPath,[resolve('templates/hooks/context-efficiency/status.mjs'),host],{input:JSON.stringify(make()),encoding:'utf8',env});
    assert.equal(p.status,0); const output=JSON.parse(p.stdout);
    if(host==='codex') assert.equal(output.decision,'block');
    else assert.ok(output.hookSpecificOutput.updatedToolOutput);
  }
});
