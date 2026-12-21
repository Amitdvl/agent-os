import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readFile,realpath,link,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {validateRetirement} from './retirement.mjs';
import {retirementFixture} from './retirement-fixture.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
// Every leaf belongs to a temporary proof namespace outside the source tree.
async function fixture(t){const root=await realpath(await mkdtemp(join(tmpdir(),'fresh-retirement-')));
  t.after(()=>rm(root,{recursive:true,force:true}));return {...await retirementFixture(root),root};}

test('retirement ticket rehashes the exact accepted immutable generation and six original receipts',async t=>{
  const f=await fixture(t);assert.deepEqual(validateRetirement(f.ref,f.context),f.ticket);
});

test('ticket, acceptance, receipt and identity drift cannot authorize retirement',async t=>{
  for(const mutation of ['ticket','acceptance','receipt','build','attempt','source','job','turn','inventory','unaccepted']){
    const f=await fixture(t);
    if(mutation==='ticket')await writeFile(f.ref.ticketPath,'changed');
    if(mutation==='acceptance')await writeFile(f.ticket.acceptance.path,'changed');
    if(mutation==='receipt')await writeFile(f.ticket.evidence[0].path,'changed');
    if(mutation==='build')f.context.buildId='f'.repeat(64);
    if(mutation==='attempt')f.context.attemptNonce='0'.repeat(36);
    if(mutation==='source')f.context.sourceConfig='other-private-config';
    if(mutation==='job')f.ref.ownership={...f.ref.ownership,primaryJobId:'0'.repeat(36)};
    if(mutation==='turn')f.ref.ownership={...f.ref.ownership,turn:'other-turn'};
    if(mutation==='inventory')f.ticket.evidence=f.ticket.evidence.slice(1);
    if(mutation==='unaccepted'){
      f.accepted.status='pending';await writeFile(f.ticket.acceptance.path,JSON.stringify(f.accepted));
      f.ticket.acceptance.sha256=hash(await readFile(f.ticket.acceptance.path));
    }
    if(['inventory','unaccepted'].includes(mutation)){
      await writeFile(f.ref.ticketPath,JSON.stringify(f.ticket));f.ref.ticketSha256=hash(await readFile(f.ref.ticketPath));
    }
    assert.throws(()=>validateRetirement(f.ref,f.context),/Retirement proof/,mutation);
  }
});

test('private original receipt aliases are refused and no evidence is deleted',async t=>{
  const f=await fixture(t),path=f.ticket.evidence[0].path,copy=join(f.root,'alias');
  await link(path,copy);assert.throws(()=>validateRetirement(f.ref,f.context),/regular evidence/);
  assert.deepEqual(await readFile(path),await readFile(copy));await unlink(copy);
  assert.deepEqual(validateRetirement(f.ref,f.context),f.ticket);
});
