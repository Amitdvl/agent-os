import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { due } from '../scripts/maintenance.mjs';

test('maintenance catches up missed intervals and rejects future receipts', () => {
  const day = 86400000, times = { drift:0, tools:0, skills:0 };
  assert.deepEqual(due(times,day-1),[]);
  assert.deepEqual(due(times,day),['drift']);
  assert.deepEqual(due(times,7*day),['drift','tools']);
  for (const now of [-1,14*day]) assert.deepEqual(due(times,now),Object.keys(times));
});

test('one completed duty cannot clear the others or mark invalid attempts complete', t => {
  const home = mkdtempSync(join(tmpdir(),'maintenance-'));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const run = (...args)=>spawnSync(process.execPath,['scripts/maintenance.mjs',...args],
    {encoding:'utf8',env:{...process.env,HOME:home,USERPROFILE:home}});
  assert.equal(run('complete','tools','bad').status,1);
  assert.deepEqual(JSON.parse(run().stdout).due,['drift','tools','skills']);
  assert.equal(run('complete','drift','a'.repeat(40)).status,0);
  assert.equal(run('complete','drift','b'.repeat(40)).status,0);
  const lines = readFileSync(join(home,'.agent-os','maintenance','drift.jsonl'),'utf8').trim().split('\n');
  assert.deepEqual(lines.map(line=>JSON.parse(line).revision),['a'.repeat(40),'b'.repeat(40)]);
  assert.deepEqual(JSON.parse(run().stdout).due,['tools','skills']);
});

test('Windows and portable policies share owner rollout and session maintenance duties', () => {
  const text = path => readFileSync(path,'utf8').replaceAll('\r\n','\n');
  const duties = text('policies/twin-sync.md').split('Standing Agent OS release authority.')[1].trim();
  assert.ok(text('templates/instructions/windows-suite.md').includes(duties));
  assert.match(duties,/every configured Agent OS environment/);
  const summary = JSON.parse(text('manifest/policies.json'));
  for (const surface of [duties, text('skills/agent-os/SKILL.md'),
      text('templates/instructions/cloud-start.md'), JSON.stringify(summary),
      text('docs/releases.md')]) {
    assert.match(surface, /Windows, macOS and private Codex Cloud/);
    assert.match(surface, /scripts\/rollout-check\.mjs/);
  }
  assert.match(duties,/daily drift check, weekly registered tool upkeep and fortnightly skill audit/);
  assert.match(text('skills/agent-os/SKILL.md'),/without asking again/);
});
