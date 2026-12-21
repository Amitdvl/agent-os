import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {resolveTunnel} from './tunnel-proxy.mjs';

test('app updates resolve only within the enrolled signed package family',async t=>{
  const root=await mkdtemp(join(tmpdir(),'cloud-app-package-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(join(root,'app','resources'),{recursive:true});
  const binary=join(root,'app','resources','codex.exe');await writeFile(binary,'fixture');
  const family='OpenAI.Codex_2p2nqsd0c76g0';
  const metadata={family,root,signature:'Store',status:'Ok'};
  let calls=0;
  const run=async file=>{assert.match(file.replaceAll('\\','/'),/\/System32\/WindowsPowerShell\/v1\.0\/powershell\.exe$/);calls++;return {stdout:JSON.stringify(metadata)}};
  assert.equal(await resolveTunnel({packageFamily:family},run),binary);
  await assert.rejects(resolveTunnel({packageFamily:'Other_123'},run));assert.equal(calls,1);
  for(const [key,value] of [['signature','Developer'],['status','Bad'],['family','Other_123']]){
    const original=metadata[key];metadata[key]=value;
    await assert.rejects(resolveTunnel({packageFamily:family},run));metadata[key]=original;
  }
});
