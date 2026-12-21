import { lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest, publish, store } from './store.mjs';

// Each turn gets an immutable baseline and at most two continuation receipts.
// The opaque ticket binds acknowledgements to one session and one turn.
function location(session, ticket) {
  if (!/^[a-f0-9]{64}$/.test(ticket)) throw new Error('Expected the current registration ticket');
  const dir = join(store(true), 'registrations');
  try { mkdirSync(dir,{mode:0o700}); } catch (e) { if (e.code !== 'EEXIST') throw e; }
  if (!lstatSync(dir).isDirectory()) throw new Error('Invalid registration directory');
  return join(dir,digest(JSON.stringify([session,ticket])));
}

function load(path) {
  const stat = lstatSync(path,{throwIfNoEntry:false});
  if (!stat) return null;
  if (!stat.isFile() || stat.size > 512) throw new Error('Invalid registration file');
  return JSON.parse(readFileSync(path,'utf8'));
}

function once(path,value) {
  try { publish(path,JSON.stringify(value)); }
  catch (error) { if (!load(path)) throw error; }
  return load(path);
}

export function acknowledge(session, ticket, row, version) {
  const path = location(session,ticket);
  const base = load(path);
  if (!base || (row && !row.closed) || base.version !== (row?.version ?? 0))
    throw new Error('No matching registration gap. Check execution status.');
  if (version !== undefined && (!base.fallback || row?.closed !== 'verified' || String(row.version)!==version))
    throw new Error('Only a verified finish from this turn can be confirmed after a missed prompt hook');
  return once(path+'.answer',{kind:version === undefined ? 'direct' : 'confirmed',version:base.version});
}

export function registration(session,turn,event,row) {
  if (typeof turn !== 'string' || !turn.trim()) return {};
  const ticket = digest(turn);
  const path = location(session,ticket);
  if (event==='Interrupt') {
    once(path+'.paused',{paused:true});
    return {};
  }
  if (load(path+'.paused')) return {};
  const version = row?.version ?? 0;
  const base = load(path) ?? once(path,{version,fallback:event==='Stop'});
  if (version > base.version || load(path+'.answer')?.version===version) return {};
  const instruction = 'Run agent-os execution status. For actionable work create or resume a contract, verify every outcome and finish. ' +
    'Only for a purely conversational answer or human stop, run agent-os execution direct --ticket '+ticket+'. ' +
    'Honor all pauses, budgets and authority. This grants no authority.';
  if (event==='UserPromptSubmit') return {hookSpecificOutput:{hookEventName:event,additionalContext:instruction}};
  for (const suffix of ['.first','.second']) {
    if (load(path+suffix)) continue;
    once(path+suffix,{blocked:true});
    const confirm = base.fallback && row?.closed==='verified'
      ? ' Only if you already finished this exact request in this turn, check history and run agent-os execution confirm --version '+version+' --ticket '+ticket+'.' : '';
    return {decision:'block',reason:'Agent OS found no registration for this turn. '+instruction+confirm};
  }
  return {systemMessage:'Agent OS registration remains unresolved. Automatic retries stopped. Check execution status.'};
}
