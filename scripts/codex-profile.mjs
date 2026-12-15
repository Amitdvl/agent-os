import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import { providerUsage } from './context-evaluation.mjs';
import { standardParts, supported, rateDate, source } from './codex-pricing.mjs';

const hash = value => createHash('sha256').update(value).digest('hex').slice(0,24);
function alias(kind, value) {
  if (typeof value !== 'string' || !value) throw new Error('missing identity');
  return hash(kind + '\0' + value);
}
function time(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value)
      || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0,19) !== value.slice(0,19))
    throw new Error('expected UTC timestamp');
  return Date.parse(value);
}
const pick = (value, values) => values.includes(value) ? value : 'unknown';
const round = n => Math.round(n * 1e6) / 1e6;
function add(row, usage, parts) {
  const input = usage.uncachedInput + usage.cachedInput;
  const sums = {responses:1, input, uncachedInput:usage.uncachedInput, cachedInput:usage.cachedInput,
    output:usage.output, reasoningKnown:usage.reasoning ?? 0, missingReasoning:Number(usage.reasoning === null),
    unpriced:Number(!parts), spikes:Number(usage.uncachedInput >= 20000)};
  for (const [k,n] of Object.entries(sums)) {
    row[k] = (row[k] ?? 0) + n;
    if (!Number.isSafeInteger(row[k])) throw new Error('invalid aggregate');
  }
  row.peakInput = Math.max(row.peakInput ?? 0, input);
  if (parts) for (const [i,k] of ['freshCredits','cachedCredits','outputCredits'].entries())
    row[k] = (row[k] ?? 0) + parts[i];
}
function finish(row) {
  const {input,cachedInput,responses} = row;
  row.meanInput = Math.round(input / responses);
  row.cacheFraction = input ? round(cachedInput / input) : null;
  const keys = ['freshCredits','cachedCredits','outputCredits'];
  row.standardCredits = row.unpriced ? null : round(keys.reduce((s,k)=>s+row[k],0));
  for (const k of keys) row[k] = row.unpriced ? null : round(row[k]);
  return row;
}
async function* files(dir) {
  const stat = await lstat(dir);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('expected session directory');
  for (const e of await readdir(dir,{withFileTypes:true})) {
    if (e.isSymbolicLink()) throw new Error('linked entry in session directory');
    if (e.isDirectory()) yield* files(join(dir,e.name));
    else if (e.isFile() && e.name.endsWith('.jsonl')) yield join(dir,e.name);
  }
}
const median = a => {
  const v = [...a].sort((x,y)=>x-y);
  return (v[Math.floor((v.length-1)/2)] + v[Math.floor(v.length/2)]) / 2;
};
function expensive(rows) {
  const costs = rows.map(r=>r.standardCredits).filter(n=>n!==null);
  if (costs.length < 10) return [];
  const mid = median(costs), mad = median(costs.map(x=>Math.abs(x-mid)));
  return rows.filter(r=>r.standardCredits > mid + 6*mad && r.standardCredits > 2*mid).map(r=>r.id);
}

// Only opaque root-turn aliases belong in the optional independent outcome ledger.
function ledger(data) {
  if (!Array.isArray(data)) throw new Error('invalid outcome ledger');
  const links = new Map(), outcomes = new Map();
  for (const r of data) {
    const id = alias('objective',r.id);
    if (outcomes.has(id) || !Array.isArray(r.roots) || !r.roots.length ||
        typeof r.accepted !== 'boolean' || typeof r.proof !== 'string' || !r.proof.trim())
      throw new Error('invalid outcome evidence');
    outcomes.set(id,{id,accepted:r.accepted,proof:alias('proof',r.proof)});
    for (const key of r.roots) {
      if (typeof key !== 'string' || !/^[a-f0-9]{24}$/.test(key) || links.has(key))
        throw new Error('invalid or overlapping root assignment');
      links.set(key,id);
    }
  }
  return {links,outcomes};
}

export async function profile({sessions,archive,from,until,detail=false,objectives=[]}) {
  const start=time(from), end=time(until);
  if (start>=end || !sessions) throw new Error('expected finite session window');
  const {links,outcomes}=ledger(objectives);
  const seen=new Set(), total={}, groups=new Map(), parents=new Map(), outside=new Set();
  const coverage={files:0,activeFiles:0,modelFallback:0,modelConflict:0,unlinked:0,
    missingRoot:0,deltaGaps:0,compactions:0,aborts:0,toolCalls:0,sameAdjacentCall:0,
    waitCalls:0,delegations:0,unsupportedFiles:0,partialRoots:0,missingCumulative:0};
  function row(group,id) {
    if (!groups.has(group)) groups.set(group,new Map());
    const bucket=groups.get(group);
    if (!bucket.has(id)) bucket.set(id,{id});
    return bucket.get(id);
  }
  const duplicateFiles = [];
  for (const dir of [sessions,archive].filter(Boolean)) for await (const path of files(dir)) {
    coverage.files++;
    let meta,headerSeen=false,ctx={},count=0,since=Infinity,previous,previousCall,lastModel,legacyUsage=false;
    const size=(await lstat(path)).size;
    if (!size) {coverage.unsupportedFiles++;continue;}
    const stream=createReadStream(path,{encoding:'utf8',end:size-1});
    const lines=createInterface({input:stream,crlfDelay:Infinity});
    try {
      for await (const line of lines) {
        if (!line.trim()) continue;
        const {type,payload:v,timestamp}=JSON.parse(line);
        if (type==='session_meta') {
          if (headerSeen) {
            // Never attribute a second stream to the first identity or return partial totals.
            duplicateFiles.push(coverage.files);
            break;
          }
          headerSeen=true;meta=v;continue;
        }
        if (type==='turn_context') {ctx=v;continue;}
        if (!['response_item','event_msg','compacted','token_usage_record'].includes(type)) continue;
        const at=time(timestamp);
        if (at<start || at>=end) {
          if (type==='token_usage_record') {
            if (at<start) previous=v.thread_token_usage?.total_tokens;
            if (v.root_turn_id) outside.add(alias('root',v.root_turn_id));
          }
          continue;
        }
        if (type==='compacted') {coverage.compactions++;since=0;continue;}
        if (type==='event_msg') {
          if (v.type==='token_count' && v.info) legacyUsage=true;
          if (v.type==='turn_aborted') coverage.aborts++;
          continue;
        }
        if (type==='response_item') {
          if (['custom_tool_call','function_call'].includes(v.type)) {
            coverage.toolCalls++;
            if (['wait','wait_agent','sleep'].includes(v.name)) coverage.waitCalls++;
            if (v.name==='spawn_agent') coverage.delegations++;
            const cmd=hash(JSON.stringify([v.name,v.input,v.arguments]));
            if (cmd===previousCall) coverage.sameAdjacentCall++;
            previousCall=cmd;
          }
          continue;
        }
        if (!meta || !meta.id || v.thread_id!==meta.id) throw new Error('thread mismatch');
        const response=alias('response',v.response_id);
        if (seen.has(response)) throw new Error('duplicate response');
        seen.add(response);
        const u=providerUsage({id:response,provider:'codex',usage:v.usage});
        const raw=u.uncachedInput+u.cachedInput+u.output;
        const cumulative=v.thread_token_usage?.total_tokens;
        if (!Number.isSafeInteger(cumulative) || cumulative<raw) coverage.missingCumulative++;
        if (previous!==undefined && cumulative!==undefined && cumulative-previous!==raw) coverage.deltaGaps++;
        previous=cumulative;
        if (!v.model) coverage.modelFallback++;
        if (v.model && ctx.model && v.model!==ctx.model) coverage.modelConflict++;
        const model=v.model ?? ctx.model;
        const effort=pick(ctx.effort,['minimal','low','medium','high','xhigh','max','ultra','persistent']);
        const speed=pick(v.service_tier ?? ctx.service_tier,['default','standard','fast','ultrafast','priority']);
        const parts=supported(model) ? standardParts(model,u) : null;
        const thread=alias('thread',meta.id), project=meta.cwd ? alias('project',meta.cwd) : 'unknown';
        const child=!!(meta.parent_thread_id || (meta.agent_path && meta.agent_path!=='/root'));
        if (meta.parent_thread_id) parents.set(thread,alias('thread',meta.parent_thread_id));
        const input=u.cachedInput+u.uncachedInput;
        const dims={thread,project,role:child?'child':'mainOrUnknown',model:parts?model:'unknown',
          route:[parts?model:'unknown',effort,speed].join('/'),speed,
          context:input<64000?'small':input<160000?'64k+':input<300000?'160k+':'300k+',
          phase:count===0?'firstInFileWindow':since<3?'afterCompaction':model!==lastModel?'switch':'other'};
        if (child) dims.child=thread;
        if (v.root_turn_id) dims.root=alias('root',v.root_turn_id);
        else coverage.missingRoot++;
        const objective=outcomes.get(links.get(dims.root));
        if (objective) add(objective,u,parts);
        else coverage.unlinked++;
        add(total,u,parts);
        for (const [k,id] of Object.entries(dims)) add(row(k,id),u,parts);
        const t=row('thread',thread);
        if (at<(t.firstAt??Infinity)) {t.firstAt=at;t.firstInput=input;}
        if (at>=(t.lastAt??0)) {t.lastAt=at;t.lastInput=input;}
        count++;since++;lastModel=model;
      }
    } finally {lines.close();stream.destroy();}
    if (count) coverage.activeFiles++;
    else if (!meta || legacyUsage) coverage.unsupportedFiles++;
  }
  if (duplicateFiles.length) {
    throw new DuplicateMetadataError(duplicateFiles);
  }
  if (!seen.size) throw new Error('no usage records in window');
  coverage.partialRoots=Array.from(outside).filter(k=>groups.get('root')?.has(k)).length;
  for (const key of links.keys()) if (!groups.get('root')?.has(key)) throw new Error('unknown objective root');
  const report={from,until,rateDate,source,accountUsage:null,coverage,total:finish(total),groups:{},sizes:{},outliers:{}};
  for (const [k,rows] of groups) {
    const values=Array.from(rows.values(),finish).sort((a,b)=>b.standardCredits-a.standardCredits);
    if (k==='thread') for (const r of values) {
      delete r.firstAt;delete r.lastAt;
      if (parents.has(r.id)) r.parent=parents.get(r.id);
    }
    report.sizes[k]=values.length;
    if (['thread','root','child'].includes(k)) {
      const ids=expensive(values);
      report.outliers[k]=detail?ids:ids.length;
    }
    report.groups[k]=detail?values:values.slice(0,3).map(({id,responses,meanInput,standardCredits})=>
      ({id,responses,meanInput,standardCredits}));
  }
  if (outcomes.size) {
    const results=Array.from(outcomes.values(),finish);
    const accepted=results.filter(x=>x.accepted).length;
    const complete=!coverage.unlinked && !coverage.deltaGaps && !coverage.unsupportedFiles &&
      !coverage.partialRoots && !coverage.missingCumulative && !total.unpriced;
    report.outcomes={accepted,assigned:results.length,complete,
      standardCreditsPerAccepted:complete && accepted ? round(total.standardCredits/accepted) : null,
      items:detail?results:undefined};
  }
  return report;
}
// Only locally generated ordinal aliases may cross the CLI privacy boundary.
class DuplicateMetadataError extends Error {
  constructor(files) {
    super(`duplicate metadata in ${files.length} file(s), first ordinals ${files.slice(0, 5).join(',')}`);
  }
}

export async function profileCommand(args) {
  try {
    const names=['sessions','archive','from','until','ledger'];
    const options=Object.fromEntries(names.map(k=>[k,{type:'string'}]));
    const {values}=parseArgs({args,options:{...options,detail:{type:'boolean'}}});
    const objectives=values.ledger?JSON.parse(await readFile(values.ledger,'utf8')):[];
    return await profile({...values,objectives});
  } catch(e) {
    // Neither file paths nor JSON fragments from private data belong in diagnostics.
    if (e instanceof DuplicateMetadataError) throw e;
    const known=['duplicate response','unknown objective root','thread mismatch','usage mismatch',
      'invalid outcome evidence','invalid or overlapping root assignment','no usage records in window',
      'expected UTC timestamp','expected finite session window','linked entry in session directory'];
    throw new Error(known.includes(e.message)?e.message:'profile failed: check session directories, JSONL records, counters and flags');
  }
}
