import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, writeFile, rm, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { query } from '../bootstrap/context/query.mjs';
import { checkpoint } from '../bootstrap/context/checkpoint.mjs';

const cli = fileURLToPath(new URL('../bootstrap/cli.mjs', import.meta.url));
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(),'agent-os-views-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  return root;
}

test('CLI and read-only MCP serve the same bounded row, errors and source reference', async t => {
  const dir = await fixture(t);
  await writeFile(join(dir,'rows.json'),JSON.stringify({rows:[{meta:true},{id:1,v:'right',private:'keep outside returned fields'},{id:2,v:'wrong'}]}));
  const args = { view:'json',path:'rows.json',pointer:'/rows',key:'/id',id:'1',fields:['/v'] };
  const run = spawnSync(process.execPath,[cli,'context','json','--root',dir,'--path','rows.json','--pointer','/rows','--key','/id','--id','1','--field','/v'],{encoding:'utf8'});
  assert.equal(run.status,0,run.stderr);
  const record = JSON.parse(run.stdout);
  assert.deepEqual(record.value,{'/v':'right'});
  const request = (id,method,params) => JSON.stringify({jsonrpc:'2.0',id,method,params});
  const lines = [
    request(1,'initialize',{protocolVersion:'2025-11-25'}),
    JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'}),
    request(2,'tools/list',{}),
    request(3,'tools/call',{name:'project_view',arguments:args}),
    request(4,'tools/call',{name:'project_view',arguments:{view:'file',path:'../outside'}}),
    request(5,'tools/call',{name:'project_view',arguments:{view:'action'}})
  ];
  const server = spawnSync(process.execPath,[cli,'context','serve','--root',dir],{input:lines.join('\n')+'\n',encoding:'utf8'});
  assert.equal(server.status,0,server.stderr);
  const answers = server.stdout.trim().split('\n').map(JSON.parse);
  assert.equal(answers[0].result.protocolVersion,'2025-11-25');
  assert.deepEqual(answers[1].result.tools.map(x=>x.name),['project_view']);
  assert.deepEqual(JSON.parse(answers[2].result.content[0].text),record);
  assert.equal(answers[3].result.isError,true);
  assert.equal(answers[4].result.isError,true);
  assert.doesNotMatch(server.stdout,/keep outside returned fields/);
});

test('UTF-8 pages preserve multibyte text and reject a changed source', async t => {
  const dir = await fixture(t), opts = {path:'a.txt',limit:5};
  const original = 'abcשלום world';
  await writeFile(join(dir,opts.path),original);
  let page = await query(dir,'file',opts);
  const at = page.snapshot;
  let combined = page.text;
  while (page.next !== null) {
    page = await query(dir,'file',{...opts,offset:page.next,at});
    combined += page.text;
  }
  assert.equal(combined,original);
  await writeFile(join(dir,opts.path),'changed');
  await assert.rejects(query(dir,'file',{...opts,at}),/changed/);
  await writeFile(join(dir,'large.json'),JSON.stringify({payload:'x'.repeat(17000)}));
  await assert.rejects(query(dir,'json',{path:'large.json'}),/Narrow/);
});

test('project routes stay declarative and inherit ordinary manifest discovery', async t => {
  const dir = await fixture(t);
  await writeFile(join(dir,'package.json'),'{}');
  assert.deepEqual((await query(dir,'project')).routes,['package.json']);
  const flow = {commands:['npm test'],rules:['record all exclusions'],inputs:['package.json']};
  await writeFile(join(dir,'.agent-context.json'),JSON.stringify({version:1,routes:{test:flow}}));
  assert.deepEqual((await query(dir,'project')).workflows,['test']);
  assert.deepEqual((await query(dir,'project',{route:'test'})).workflow,flow);
  await assert.rejects(query(dir,'project',{route:'unknown'}),/Unknown/);
  execFileSync('git',['-C',dir,'init','-q']);
  await mkdir(join(dir,'component'));
  await writeFile(join(dir,'AGENTS.md'),'project instructions');
  await writeFile(join(dir,'component','AGENTS.md'),'component instructions');
  const nested = spawnSync(process.execPath,[cli,'context','project'],{cwd:join(dir,'component'),encoding:'utf8'});
  assert.equal(nested.status,0,nested.stderr);
  const found = JSON.parse(nested.stdout);
  assert.deepEqual(found.routes.filter(p => p.endsWith('AGENTS.md')),['AGENTS.md','component/AGENTS.md']);
  assert.ok(found.projectRoot);
});

test('git pages are exact to their snapshot and preserve native failure status', async t => {
  const dir = await fixture(t);
  const git = (...args) => execFileSync('git',['-C',dir,...args],{stdio:'pipe'});
  git('init','-q');
  for (const path of ['a','b']) await writeFile(join(dir,path),'one\n');
  git('add','.');
  git('-c','user.name=Test','-c','user.email=test@example.test','commit','-qm','fixture');
  const a = await query(dir,'git',{mode:'files',limit:1});
  assert.deepEqual(a.rows,['a']);
  assert.deepEqual((await query(dir,'git',{mode:'files',limit:1,offset:1,at:a.digest})).rows,['b']);
  await writeFile(join(dir,'a'),'two\n');
  git('add','a');
  assert.match((await query(dir,'git',{mode:'changes'})).rows[0],/a$/);
  await writeFile(join(dir,'c'),'three'); git('add','c');
  await assert.rejects(query(dir,'git',{mode:'files',at:a.digest}),/changed/);
  const bad = spawnSync(process.execPath,[cli,'context','git','--root',dir,'--mode','changes','--base','1234567'],{encoding:'utf8'});
  assert.notEqual(bad.status,0);
  assert.equal(JSON.parse(bad.stderr).code,bad.status);
});

test('checkpoint generations reject a racing writer and preserve the verified handoff reference',async t=>{
  const dir = await fixture(t);
  const file = join(dir,'handoff.json');
  await writeFile(file,JSON.stringify({stage:'ready',owner:'reviewer',revision:'candidate',next:'verify integration',proof:['receipt-1'],open:['integration']}));
  const opts = {store:dir,id:'domain-a',after:'0',input:file};
  const saves = await Promise.allSettled([checkpoint('save',opts),checkpoint('save',opts)]);
  assert.equal(saves.filter(s=>s.status==='fulfilled').length,1);
  assert.deepEqual(await checkpoint('show',{store:dir,id:opts.id,after:1}),{id:'domain-a',generation:1,changed:false});
  const readback=await checkpoint('show',{store:dir,id:opts.id});
  assert.equal(readback.reported.stage,'ready');
  const record=JSON.parse(await readFile(file,'utf8'));
  await writeFile(file,JSON.stringify({...record,stage:'accepted'}));
  await assert.rejects(checkpoint('save',{...opts,after:1}),/unresolved/);
});

test('line reads recover exact CRLF and UTF-8 ranges, including a final unterminated line', async t => {
  const dir = await fixture(t);
  await writeFile(join(dir, 'rows.txt'), 'one\r\nשתיים\r\nlast');
  const second = await query(dir, 'lines', {path:'rows.txt', from:2, limit:1});
  assert.equal(second.text, 'שתיים\r\n');
  assert.equal(second.firstByte, 5);
  const last = await query(dir, 'lines', {path:'rows.txt', from:second.next, at:second.snapshot});
  assert.equal(last.text, 'last');
  assert.equal(last.next, null);
  await assert.rejects(query(dir, 'lines', {path:'rows.txt', from:9}),/past end/);
});

test('oversized file requests report the bound and a snapshot retry that reconstructs the source through the CLI', async t => {
  const dir = await fixture(t);
  const path = 'paged.txt';
  const original = 'abcשלום🙂\r\n'.repeat(1600);
  await writeFile(join(dir, path), original);
  const run = options => spawnSync(process.execPath, [cli, 'context', 'file', '--root', dir,
    ...Object.entries(options).flatMap(([key, value]) => ['--' + key, String(value)])], { encoding: 'utf8' });
  const failed = run({ path, offset: 0, limit: 12000 });
  assert.equal(failed.status, 1);
  assert.equal(failed.stdout, '');
  const error = JSON.parse(failed.stderr).error;
  assert.match(error, /4 to 8192 bytes/);
  const retry = JSON.parse(error.split('Retry options: ')[1]);
  assert.equal(retry.limit, 8192);
  assert.equal(retry.offset, 0);
  assert.match(retry.at, /^[a-f0-9]{64}$/);
  const pieces = [];
  let page;
  do {
    const result = run(retry);
    assert.equal(result.status, 0, result.stderr);
    page = JSON.parse(result.stdout);
    assert.equal(page.snapshot, retry.at);
    assert.ok(Buffer.byteLength(page.text) <= 8192);
    pieces.push(page.text);
    retry.offset = page.next;
  } while (page.next !== null);
  assert.equal(pieces.join(''), original);
  await writeFile(join(dir, path), original + 'changed');
  const stale = run({ ...retry, offset: 0 });
  assert.equal(stale.status, 1);
  assert.match(JSON.parse(stale.stderr).error, /changed/);
  for (const limit of [0, 3, 8193, 12000, 'bad']) {
    await assert.rejects(query(dir, 'file', { path, limit }), /4 to 8192/);
  }
});

test('context worker reads direct and wrapped item continuations, preserves failures and checks identity before unchanged suppression', async t => {
  const dir = await fixture(t), path = 'response.json';
  const older = { threadId: 'fixture', turnId: 't', items: [{ id: 'old', type: 'commandExecution', status: 'failed', exitCode: 17 }], nextItemCursor: null };
  const run = (...args) => spawnSync(process.execPath, [cli, 'context', 'worker', '--root', dir, '--path', path, ...args], { encoding: 'utf8' });
  for (const raw of [older, { content: [{ type: 'text', text: JSON.stringify(older) }] }]) {
    await writeFile(join(dir, path), JSON.stringify(raw));
    const good = run('--thread-id', 'fixture', '--turn-id', 't');
    assert.equal(good.status, 0, good.stderr);
    const result = JSON.parse(good.stdout);
    assert.equal(result.status.counts.failedStatuses, 1);
    assert.equal(result.status.counts.nonzeroExitCodes, 1);
    assert.equal(result.status.threads[0].itemPages[0].nextItemCursor, null);
    assert.equal(result.status.coverage.uninspectedHistory, true);
    const unchanged = run('--after', result.cursor, '--thread-id', 'fixture', '--turn-id', 't');
    assert.equal(JSON.parse(unchanged.stdout).changed, false);
    const wrong = run('--after', result.cursor, '--thread-id', 'other');
    assert.equal(wrong.status, 1);
    assert.match(JSON.parse(wrong.stderr).error, /identity/);
  }
  assert.equal(run('--turn-id', 't', '--turn-id', 'other').status, 1);
  await writeFile(join(dir, path), JSON.stringify({ thread: { id: 'fixture' }, page: { hasMore: false }, turns: [] }));
  const missing = run('--thread-id', 'fixture', '--turn-id', 't');
  assert.equal(missing.status, 1);
  assert.match(JSON.parse(missing.stderr).error, /unavailable/);
});

test('worker failure pages agree across CLI, query and MCP and reject a changed snapshot', async t => {
  const dir = await fixture(t), path = 'worker.json';
  const items = [7, 9].map(exitCode => ({ type: 'commandExecution', exitCode, output: 'PRIVATE' }));
  const page = { threadId: 'w', turnId: 't', items, nextItemCursor: null };
  await writeFile(join(dir, path), JSON.stringify(page));
  const run = (...args) => spawnSync(process.execPath, [cli, 'context', 'worker', '--root', dir, '--path', path, ...args], { encoding: 'utf8' });
  const first = JSON.parse(run().stdout);
  assert.equal(first.status.firstFailure.exitCode, 7);
  const failureOffset = first.status.nextFailureOffset;
  assert.equal(failureOffset, 1);
  const options = { path, failureOffset, at: first.cursor, threadId: 'w', turnId: 't' };
  const second = await query(dir, 'worker', options);
  assert.equal(second.cursor, first.cursor);
  assert.equal(second.status.firstFailure.exitCode, 9);
  assert.equal(second.status.nextFailureOffset, null);
  const args = ['--failure-offset', String(failureOffset), '--thread-id', 'w', '--turn-id', 't'];
  assert.deepEqual(JSON.parse(run(...args).stdout), second);
  assert.deepEqual(JSON.parse(run(...args, '--at', first.cursor).stdout), second);
  for (const invalid of ['-1', '1.5', '1e0', '', '9007199254740992', '2']) {
    assert.equal(run('--failure-offset', invalid).status, 1, invalid);
  }
  await assert.rejects(query(dir, 'worker', { ...options, threadId: 'other' }), /identity/);
  await assert.rejects(query(dir, 'worker', { path, failureOffset, after: first.cursor }), /after/);
  const request = (id, method, params) => JSON.stringify({ jsonrpc: '2.0', id, method, params });
  const call = (id, offset) => request(id, 'tools/call', { name: 'project_view', arguments: { view: 'worker', ...options, failureOffset: offset } });
  const input = [request(1, 'initialize', {}), request(2, 'tools/list'), call(3, failureOffset), call(4, '1')].join('\n') + '\n';
  const server = spawnSync(process.execPath, [cli, 'context', 'serve', '--root', dir], { encoding: 'utf8', input });
  assert.equal(server.status, 0, server.stderr);
  const [, list, good, bad] = server.stdout.trim().split('\n').map(JSON.parse);
  assert.equal(list.result.tools[0].inputSchema.properties.failureOffset.type, 'integer');
  assert.deepEqual(JSON.parse(good.result.content[0].text), second);
  assert.equal(bad.result.isError, true);
  assert.doesNotMatch(server.stdout, /PRIVATE/);
  await writeFile(join(dir, path), JSON.stringify({ ...page, items: items.slice(1) }));
  const stale = run(...args, '--at', first.cursor);
  assert.equal(stale.status, 1);
  assert.match(JSON.parse(stale.stderr).error, /changed/);
});
