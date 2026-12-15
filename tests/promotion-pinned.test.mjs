import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pinned } from '../scripts/promotion/runtime.mjs';

function run(cwd,args) {
  const result=spawnSync('git',['-C',cwd,...args],{encoding:'utf8',windowsHide:true});
  assert.ifError(result.error);
  assert.equal(result.status,0,result.stderr);
  return result.stdout.trim();
}

test('pinned checkout requires the exact detached revision and a clean worktree',async context=>{
  const directory=await mkdtemp(join(tmpdir(),'promotion-pinned-'));
  context.after(()=>rm(directory,{recursive:true,force:true}));
  run(directory,['init','--quiet']);
  run(directory,['config','user.name','Pinned fixture']);
  run(directory,['config','user.email','pinned@example.invalid']);
  await writeFile(join(directory,'tracked.txt'),'clean\n');
  run(directory,['add','tracked.txt']);
  run(directory,['commit','--quiet','-m','Pinned fixture']);
  const revision=run(directory,['rev-parse','HEAD']);
  run(directory,['checkout','--quiet','--detach',revision]);
  assert.doesNotThrow(()=>pinned(directory,revision));
  run(directory,['checkout','--quiet','-b','(detached)']);
  assert.throws(()=>pinned(directory,revision),/unverified checkout/);
  run(directory,['checkout','--quiet','--detach',revision]);
  await writeFile(join(directory,'untracked.txt'),'untrusted\n');
  assert.throws(()=>pinned(directory,revision),/unverified checkout/);
});
