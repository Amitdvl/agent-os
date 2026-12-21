import { groupsFor } from '../../templates/hooks/execution-supervisor/definition.mjs';
import { registration } from './registration.mjs';
import { randomUUID } from 'node:crypto';
import { renameSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { change } from './graph.mjs';
import { decision } from './stop.mjs';
import { read, reconcile, save, publish, digest } from './store.mjs';

export async function hook(input) {
  const {session_id:session, hook_event_name:event} = input;
  if (!session || input.agent_id || !['SessionStart','Stop','Interrupt','UserPromptSubmit'].includes(event)) return {};
  const row = read(session);
  if (event==='UserPromptSubmit' || (['Interrupt','Stop'].includes(event) && (!row || row.closed))) {
    const response = registration(session,input.turn_id,event,row);
    if (!row || row.closed) return response;
    if (event==='UserPromptSubmit') return {hookSpecificOutput:{hookEventName:event,
      additionalContext:'An execution is open. Run agent-os execution next. Reconcile the latest scope before proceeding. Honor pauses and stops.'}};
  }
  if (!row || row.closed || row.state.paused) return {};
  if (event === 'Interrupt') {
    const pause = {type:'pause', reason:'Human interruption. Resume only when authorized.'};
    save({...row, state:change(row.state, pause)}, pause);
    return {};
  }
  if (event === 'SessionStart') return { hookSpecificOutput: { hookEventName:event,
    additionalContext:'An Agent OS execution is open. Run agent-os execution next to reconcile before continuing. Honor user stops and scope.' }};
  const fresh = await reconcile(row);
  // A repeated failure can cycle through start/reopen events. Ignore counters,
  // timestamps and generation numbers when comparing equivalent work states.
  const signature = digest(JSON.stringify([
    fresh.result.scopeVersion, fresh.result.status,
    fresh.state.tasks.map(t => [t.id,t.status,t.correction,t.hold,t.evidence?.files])
  ]));
  const attempts = row.attempts ?? [];
  const unchanged = Math.max(row.unchanged, attempts.filter(s => s===signature).length);
  // A verified graph still needs an explicit close so the next prompt cannot
  // inherit an old complete-but-open contract.
  const closing = fresh.result.complete && input.turn_id;
  const reply = decision(closing ? {status:'active'} : fresh.result, {unchanged, total:row.total});
  if (closing && reply.decision) reply.reason = 'Agent OS needs a final scope check. Run agent-os execution next. Include any new work, then finish the verified contract. Honor stops and budgets.';
  if (reply.decision) {
    save({...fresh, attempts:[...attempts,signature], unchanged:unchanged+1, total:row.total+1},
      {type:'continuation',signature});
  } else if (fresh.state !== row.state) save(fresh, {type:'reconcile'});
  return reply;
}

export async function runHook() {
  try {
    let text = '';
    process.stdin.setEncoding('utf8');
    for await (const chunk of process.stdin) {
      text += chunk;
      if (text.length > 4_000_000) throw new Error('Oversized input');
    }
    return await hook(JSON.parse(text));
  } catch {
    return {systemMessage:'Agent OS could not check this execution. Run agent-os execution status before claiming completion.'};
  }
}

// A managed launcher moves only through the release lifecycle. Do not edit
// trust, overwrite foreign config or interpolate an arbitrary shell path.
export function install(apply) {
  const win = process.platform === 'win32';
  const launcher = join(homedir(), '.local','bin',win ? 'agent-os.cmd' : 'agent-os');
  if (!existsSync(launcher) || !/^[a-zA-Z0-9_./:\\\-]+$/.test(launcher)) throw new Error('Need an installed launcher at a shell-safe absolute path');
  const dir = join(homedir(),'.codex');
  if (!lstatSync(dir).isDirectory()) throw new Error('Expected ordinary Codex directory');
  const path = join(dir,'hooks.json');
  const groups = groupsFor(launcher);
  const events = Object.keys(groups);
  const command = launcher + ' execution hook';
  const data = JSON.stringify({hooks:groups},null,2)+'\n';
  const plan = digest(data);
  if (existsSync(path)) {
    if (!lstatSync(path).isFile()) throw new Error('Refusing linked config');
    const before = readFileSync(path,'utf8');
    const current = JSON.parse(before);
    const {UserPromptSubmit, ...legacy} = groups;
    if (before===JSON.stringify({hooks:legacy},null,2)+'\n') {
      const upgrade = digest(before+'\0'+data);
      if (!apply) return {path,groups,plan:upgrade,previous:digest(before)};
      if (apply!==upgrade) throw new Error('Preview digest mismatch');
      const tmp = join(dir,randomUUID()+'.tmp');
      publish(tmp,data);
      try {
        if (!lstatSync(path).isFile() || readFileSync(path,'utf8')!==before) throw new Error('Hook configuration changed');
        renameSync(tmp,path);
      } catch (error) { unlinkSync(tmp); throw error; }
      if (readFileSync(path,'utf8')!==data) throw new Error('Hook readback mismatch');
      return {path,configured:true,trust:'Review UserPromptSubmit in Codex /hooks'};
    }
    const present = events.every(event => current.hooks?.[event]?.some(group => !group.matcher &&
      group.hooks?.some(item => item.type==='command' && item.command===command)));
    if (!present) throw new Error('Existing hook configuration preserved. Merge the following groups after review: '+data);
    return {path,configured:true,trust:'Check /hooks in Codex'};
  }
  if (!apply) return {path,groups,plan};
  if (apply !== plan) throw new Error('Preview digest mismatch');
  publish(path,data);
  if (readFileSync(path,'utf8') !== data) throw new Error('Hook readback mismatch');
  return {path,configured:true,trust:'Review these four definitions in Codex /hooks before use'};
}
