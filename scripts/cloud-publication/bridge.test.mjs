import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {requestEditor} from './bridge.mjs';

test('queue collision preserves the previous job and retires only the unsuccessful arm', async t => {
  const bridge = await mkdtemp(join(tmpdir(),'publisher-'));
  t.after(()=>rm(bridge,{recursive:true}));
  const task = 'https://example.invalid/edit';
  await writeFile(join(bridge,'binding.json'),JSON.stringify({task}));
  await writeFile(join(bridge,'job.json'),'occupied');
  await assert.rejects(requestEditor({bridge,editUrl:task},{expires:Date.now()+600000}),{code:'EEXIST'});
  const files = await readdir(bridge);
  assert.equal(files.includes('armed.json'),false);
  assert.equal(await readFile(join(bridge,'job.json'),'utf8'),'occupied');
  const pending = files.find(f=>f.endsWith('.pending'));
  const read = async f=>JSON.parse(await readFile(join(bridge,f),'utf8'));
  assert.equal((await read(pending)).id,(await read(pending+'.arm')).id);
});
import {spawn} from 'node:child_process';
import {copyFile} from 'node:fs/promises';
import {once} from 'node:events';

test('native host will not consume an inspection until the matching browser protocol is ready', {timeout:8000}, async t => {
  const bridge = await mkdtemp(join(tmpdir(),'publisher-protocol-'));
  t.after(()=>rm(bridge,{recursive:true}));
  const task = 'https://example.invalid/edit', origin = 'chrome-extension://test/';
  await writeFile(join(bridge,'binding.json'),JSON.stringify({task,origin}));
  await copyFile(new URL('extension/native.mjs',import.meta.url),join(bridge,'native.mjs'));
  const host = spawn(process.execPath,[join(bridge,'native.mjs'),origin],{windowsHide:true});
  t.after(()=>host.stdin.end());
  const send = message=>{
    const bytes=Buffer.from(JSON.stringify(message)), size=Buffer.alloc(4);
    size.writeUInt32LE(bytes.length);
    host.stdin.write(Buffer.concat([size,bytes]));
  };
  const id='a'.repeat(36);
  await writeFile(join(bridge,'job.json'),JSON.stringify({type:'inspect',id,task,expiry:Date.now()+60000}));
  const message=once(host.stdout,'data');
  send({type:'hello',url:task});
  for(let i=0;i<100 && !(await readdir(bridge)).includes('status.json');i++) await new Promise(r=>setTimeout(r,20));
  assert.ok((await readdir(bridge)).includes('job.json'));
  send({type:'ready',protocol:5});
  const [data]=await message;
  assert.equal(JSON.parse(data.subarray(4)).id,id);
  send({type:'editor',hash:'f'.repeat(64),lines:9,id});
  const done=once(host,'exit');
  host.stdin.end();
  assert.equal((await done)[0],0);
  const receipt=JSON.parse(await readFile(join(bridge,id+'.result'),'utf8'));
  assert.equal(receipt.published,false);
  assert.equal(receipt.status,'editor-read');
});
