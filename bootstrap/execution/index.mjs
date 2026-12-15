import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { acknowledge } from './registration.mjs';
import { parseArgs } from 'node:util';
import { change, evaluate } from './graph.mjs';
import { accepted, begin, digest, evidence, refreshDashboard, read, reconcile, rows, save, store } from './store.mjs';
import { install, runHook } from './hooks.mjs';


const help = {
  start:'create --input <JSON file or ->. Use CODEX_THREAD_ID or --session ID. For conversation only, use direct --ticket HASH when prompted. Never exempt actionable work.',
  input:{ request:'Original authorized request without secrets', tier:'tracked', owner:'lead',
    requirements:[{id:'R1',outcome:'Observable result'}],
    tasks:[{id:'T1',title:'Implement and verify',owner:'lead',requires:['R1'],deps:[]}] },
  inspect:'status | graph | next | blockers | history | reconcile | audit-brief | list | dashboard',
  update:'record --version N --input FILE. Events: start, verify, reopen, invalidate, expand, amend, block, wait, recover, audit, pause, resume.',
  example:{ type:'verify',id:'T1',summary:'Scoped check passed',exitCode:0,files:['source','proof.log'] },
  close:'finish --version N (exit 2 while incomplete) | cancel --version N --input FILE with human reason',
  hooks:'install-hooks [--apply DIGEST] then review in Codex /hooks. See docs/execution.md for all events.'
};

function concise(row) {
  const {state,result} = row;
  return {id:row.id,version:row.version,root:row.root,owner:state.owner,tier:state.tier,
    closed:row.closed, ...result, continuations:row.total};
}

function input(path) {
  if (!path) throw new Error('Supply --input FILE or --input -');
  return JSON.parse(readFileSync(path==='-' ? 0 : path,'utf8').replace(/^\uFEFF/,''));
}

async function eventFor(row, raw) {
  if (raw.type === 'verify') {
    if (raw.exitCode !== 0) throw new Error('Verification must have a successful result');
    const task = row.state.tasks.find(t=>t.id===raw.id);
    const files = evidence(row.root,raw.files);
    const receipt = files[0].path;
    if (task?.gate && !await accepted(receipt,task.gate)) throw new Error('Need a fresh acceptance receipt for '+task.gate);
    return {type:'verify',id:raw.id,evidence:{ summary:raw.summary, files, receipt }};
  }
  if (raw.type==='block' || raw.type==='wait') {
    for (const name of ['attempts','proof','condition']) {
      if (typeof raw[name] !== 'string' || !raw[name].trim()) throw new Error('Hold needs '+name);
    }
  }
  return raw;
}

function history(row) {
  const path = join(store(),digest(row.session));
  return readdirSync(path).filter(f => /^\d{12}\.json$/.test(f)).sort().map(f => {
    const {id,version,event,updated} = JSON.parse(readFileSync(join(path,f),'utf8'));
    return {id,version,event,updated};
  });
}

export async function execute([action='help',...args]) {
  const {values:opts} = parseArgs({args,options:Object.fromEntries(
    ['session','version','input','apply','ticket'].map(name=>[name,{type:'string'}]))});
  if (action==='help') return help;
  if (action==='hook') return runHook();
  if (action==='install-hooks') return install(opts.apply);
  if (action==='list') return (await rows()).map(concise);
  if (action==='dashboard') return refreshDashboard();
  const session = opts.session ?? process.env.CODEX_THREAD_ID;
  const current = read(session);
  if (action==='direct') return acknowledge(session,opts.ticket,current);
  if (action==='confirm') return acknowledge(session,opts.ticket,current,opts.version ?? '');
  if (action==='create') return concise(await reconcile(begin(session,input(opts.input),current)));
  if (!current) {
    if (action==='status') return {status:'untracked'};
    throw new Error('No execution for this session');
  }
  if (action==='history') return history(current);
  const row = current.closed ? {...current,result:evaluate(current.state)} : await reconcile(current);
  const brief = concise(row);
  if (action==='status') return brief;
  if (action==='graph') return row;
  if (action==='blockers') return {version:row.version,blocked:brief.blocked,waiting:brief.waiting,ready:brief.ready};
  if (action==='audit-brief') return {request:row.state.request,scope:row.state.scopeVersions,version:row.version};
  if (action==='next') return {...brief,request:row.state.request,
    outstanding:row.state.tasks.filter(t=>t.status!=='verified').map(({id,title,owner,status,deps,correction})=>
      ({id,title,owner,status,deps,correction})),requirements:row.state.requirements};
  if (row.closed) throw new Error('Execution already closed');
  if (action==='reconcile') {
    return row.state===current.state ? brief : concise(saveAndEvaluate(row,{type:'reconcile'}));
  }
  if (String(row.version)!==opts.version) throw new Error('Missing or stale --version. Read next first.');
  if (action==='finish') {
    if (!brief.complete) { process.exitCode=2; return brief; }
    return concise(saveAndEvaluate({...row,closed:'verified'}, {type:'finish'}));
  }
  const raw = input(opts.input);
  if (action==='cancel') {
    if (typeof raw.reason!=='string' || !raw.reason.trim()) throw new Error('Need human cancellation reason');
    return concise(saveAndEvaluate({...row,closed:'cancelled'}, {type:'cancel',reason:raw.reason}));
  }
  if (action!=='record') throw new Error('Unknown command. Use execution help');
  if (current.state !== row.state) {
    save(row,{type:'reconcile'});
    throw new Error('Evidence changed. Reconciled stale work. Read next and reverify.');
  }
  const event = await eventFor(row,raw);
  const state = change(row.state,event);
  return concise(saveAndEvaluate({...row,state,unchanged:0,...(event.type==='resume'?{total:0,attempts:[]}:{})},event));
}

function saveAndEvaluate(row,event) {
  return {...save(row,event),result:evaluate(row.state)};
}
