import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync, readdirSync,
  symlinkSync, linkSync, lstatSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const storeModule = new URL('../bootstrap/execution/store.mjs', import.meta.url).href;
const graphModule = new URL('../bootstrap/execution/graph.mjs', import.meta.url).href;
const writerModule = new URL('../bootstrap/execution/persistent-dashboard.mjs', import.meta.url).href;
const prelude = `import { begin, save, read, refreshDashboard } from ${JSON.stringify(storeModule)};
import { change } from ${JSON.stringify(graphModule)};
const contract = { request:'Persistent task', owner:'worker', tier:'tracked',
 requirements:[{id:'r',outcome:'Works'}],tasks:[{id:'a',title:'Implement',owner:'worker',requires:['r'],deps:[]}] };
`;

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'dashboard-persistence-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const root = join(cwd, '.agent-os', 'executions');
  const path = join(root, 'dashboard.html');
  const env = { ...process.env, HOME: cwd, USERPROFILE: cwd };
  function run(script, status = 0) {
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', prelude + script],
      { cwd, env, encoding: 'utf8', windowsHide: true, timeout: 15000 });
    assert.equal(result.status, status, result.stderr + result.stdout);
    return result;
  }
  function parallel(script) {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--input-type=module', '-e', prelude + script],
        { cwd, env, windowsHide: true, timeout: 15000 });
      let output = '';
      child.stdout.on('data', data => { output += data; });
      child.stderr.on('data', data => { output += data; });
      child.on('error', reject);
      child.on('close', code => { code === 0 ? resolve(output) : reject(new Error(output || 'Child exit ' + code)); });
    });
  }
  const rows = () => JSON.parse(readFileSync(path, 'utf8').match(/type="application\/json">([^]*?)<\/script>/)[1]);
  return { cwd, root, path, run, parallel, rows };
}

test('the stable private page starts on demand and refreshes after save and close', t => {
  const { root, path, run, rows } = fixture(t);
  run(`begin('one', contract);`);
  assert.equal(existsSync(path), false);
  const result = run(`console.log(JSON.stringify(await refreshDashboard()));`);
  assert.deepEqual(JSON.parse(result.stdout), { path, open: 1 });
  assert.equal(rows()[0].version, 1);
  run(`const row = read('one'); save({...row, state:change(row.state,{type:'start',id:'a'})},{type:'start',id:'a'});`);
  assert.equal(rows()[0].version, 2);
  assert.equal(rows()[0].tasks[0].status, 'active');
  run(`const row = read('one'); save({...row, closed:'cancelled'},{type:'cancel',reason:'User cancelled'});`);
  assert.deepEqual(rows(), []);
  assert.equal(readdirSync(root).filter(name => name.endsWith('.html')).length, 1);
  assert.equal(existsSync(join(root, '.dashboard.lock')), false);
  assert.equal(readdirSync(root).filter(name => name.endsWith('.tmp')).length, 0);
  if (process.platform !== 'win32') assert.equal(lstatSync(path).mode & 0o777, 0o600);
});

test('automatic refresh evaluates journals without inspecting missing evidence files', t => {
  const { run, rows } = fixture(t);
  run(`let row = begin('one',contract); await refreshDashboard();
    const event = {type:'verify',id:'a',evidence:{summary:'Recorded proof',files:[{path:'/missing-proof',sha256:'a'.repeat(64)}]}};
    save({...row,state:change(row.state,event)},event);`);
  assert.equal(rows()[0].tasks[0].status, 'verified');
  assert.equal(rows()[0].status, 'complete');
  run(`await refreshDashboard();`);
  assert.equal(rows()[0].tasks[0].status, 'pending');
  assert.equal(rows()[0].status, 'active');
});

test('a foreign stable target and changed owned content are preserved', t => {
  const { root, path, run } = fixture(t);
  run(`begin('one',contract);`);
  writeFileSync(path, 'foreign content');
  assert.match(run(`await refreshDashboard();`, 1).stderr, /ownership record/);
  assert.equal(readFileSync(path, 'utf8'), 'foreign content');
  rmSync(path);
  run(`await refreshDashboard();`);
  writeFileSync(path, 'replacement content');
  assert.match(run(`await refreshDashboard();`, 1).stderr, /Foreign dashboard/);
  const result = run(`const row=read('one'); save(row,{type:'observed'});`);
  assert.match(result.stderr, /dashboard refresh failed/);
  assert.equal(readFileSync(path, 'utf8'), 'replacement content');
  assert.equal(existsSync(join(root, '.dashboard.lock')), false);
});

test('dashboard links and ownership record links are rejected without changing their targets', t => {
  const { cwd, root, path, run } = fixture(t);
  run(`begin('one',contract); await refreshDashboard();`);
  const foreign = join(cwd, 'foreign');
  writeFileSync(foreign, 'foreign');
  rmSync(path);
  linkSync(foreign, path);
  assert.match(run(`await refreshDashboard();`, 1).stderr, /without links/);
  assert.equal(readFileSync(foreign, 'utf8'), 'foreign');
  rmSync(path);
  try { symlinkSync(foreign, path, 'file'); }
  catch (error) {
    if (error.code !== 'EPERM') throw error;
    t.diagnostic('File symlink creation needs Windows privilege; hard-link rejection was exercised.');
  }
  if (existsSync(path)) {
    assert.match(run(`await refreshDashboard();`, 1).stderr, /without links/);
    assert.equal(readFileSync(foreign, 'utf8'), 'foreign');
    rmSync(path);
  }
  const owner = join(root, '.dashboard-owner.json');
  const copiedOwner = join(cwd, 'owner-copy');
  writeFileSync(copiedOwner, readFileSync(owner));
  rmSync(owner);
  linkSync(copiedOwner, owner);
  assert.match(run(`await refreshDashboard();`, 1).stderr, /without links/);
  assert.equal(readFileSync(foreign, 'utf8'), 'foreign');
});

test('target or ownership changes during rendering abort publication without deleting replacements', t => {
  const { root, path, run } = fixture(t);
  run(`begin('one',contract); await refreshDashboard();`);
  const mutation = (target, content) => `
    import { refreshPrivateDashboard } from ${JSON.stringify(writerModule)};
    import { writeFile, unlink } from 'node:fs/promises';
    await refreshPrivateDashboard(${JSON.stringify(root)}, async () => {
      await unlink(${JSON.stringify(target)});
      await writeFile(${JSON.stringify(target)},${JSON.stringify(content)});
      return [];
    });`;
  assert.match(run(mutation(path, 'raced foreign dashboard'), 1).stderr, /ownership or target changed/);
  assert.equal(readFileSync(path, 'utf8'), 'raced foreign dashboard');
  rmSync(path);
  run(`await refreshDashboard();`);
  const owner = join(root, '.dashboard-owner.json');
  const original = readFileSync(path, 'utf8');
  assert.match(run(mutation(owner, 'raced foreign owner'), 1).stderr, /ownership or target changed/);
  assert.equal(readFileSync(owner, 'utf8'), 'raced foreign owner');
  assert.equal(readFileSync(path, 'utf8'), original);
  assert.equal(existsSync(join(root, '.dashboard.lock')), false);
  assert.equal(readdirSync(root).filter(name => name.endsWith('.tmp')).length, 0);
});

test('automatic snapshot waits for journal publication but rejects a persistent second link', t => {
  const {root,run,rows}=fixture(t);
  run(`begin('one',contract); await refreshDashboard();`);
  const dir = join(root,readdirSync(root).find(name=>/^[a-f0-9]{64}$/.test(name)));
  const transient = join(dir,'fixture.tmp');
  linkSync(join(dir,'000000000001.json'),transient);
  const auto = `import {refreshPrivateDashboard} from ${JSON.stringify(writerModule)};
    await refreshPrivateDashboard(${JSON.stringify(root)});`;
  assert.match(run(auto,1).stderr,/without links/);
  run(`import {unlinkSync} from 'node:fs';
    setTimeout(()=>unlinkSync(${JSON.stringify(transient)}),50);
    ${auto}`);
  assert.equal(rows().length,1);
});

test('concurrent processes serialize publication and converge on the newest journals', async t => {
  const { root, run, parallel, rows } = fixture(t);
  run(`await refreshDashboard();`);
  await Promise.all(Array.from({ length: 8 }, (_, i) => parallel(`
    let row=begin('parallel-${i}',{...contract,request:'Task ${i}'});
    for(let n=0;n<3;n++) row=save(row,{type:'observed'});
    await refreshDashboard();`)));
  assert.equal(rows().length, 8);
  assert.ok(rows().every(row => row.version === 4));
  assert.equal(existsSync(join(root, '.dashboard.lock')), false);
  assert.equal(readdirSync(root).filter(name => name.endsWith('.tmp')).length, 0);
});

test('an abandoned lock fails closed with finite retries and preserves journal saves', t => {
  const { root, run } = fixture(t);
  run(`begin('one',contract); await refreshDashboard();`);
  const lock = join(root, '.dashboard.lock');
  writeFileSync(lock, 'owned by another writer');
  assert.match(run(`await refreshDashboard();`, 1).stderr, /busy or has an abandoned lock/);
  assert.equal(readFileSync(lock, 'utf8'), 'owned by another writer');
  const result = run(`save(read('one'),{type:'observed'}); console.log(read('one').version);`);
  assert.equal(result.stdout.trim(), '2');
  assert.match(result.stderr, /dashboard refresh failed/);
});
