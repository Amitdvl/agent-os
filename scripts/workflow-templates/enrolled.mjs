import { mkdir, readFile, writeFile, rename, lstat, realpath, rmdir } from 'node:fs/promises';
import { join, resolve, isAbsolute, dirname } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID, createHash } from 'node:crypto';
import { lifecycle } from './lifecycle.mjs';

// Resolve spelling only: no realpath, junction expansion or authority for another checkout.
function projectIdentity(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) return null;
  const normalized = resolve(path);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}
function sameProject(left, right) {
  const identity = projectIdentity(left);
  return identity !== null && identity === projectIdentity(right);
}
function dispositionAt(data, project) {
  const matches = Object.entries(data.dispositions).filter(([path]) => sameProject(path, project));
  if (matches.length > 1) throw new Error('Ambiguous enrollment dispositions; preserve and reconcile their history');
  return matches[0];
}

async function registry(home) {
  const directory = resolve(home || join(homedir(), '.agent-os'));
  // Do not traverse a redirect for the private enrollment store.
  const chain=[];
  for(let path=directory;;path=dirname(path)){chain.push(path);if(dirname(path)===path)break;}
  for(const path of chain.reverse()){
    let info;try{info=await lstat(path);}catch(error){if(error.code==='ENOENT')continue;throw error;}
    if(info.isSymbolicLink() && !(process.platform==='darwin' && ['/var','/tmp','/etc'].includes(path)
       && await realpath(path)==='/private'+path)) throw new Error('Enrollment store has redirected ancestry');
    if(!info.isDirectory() && !info.isSymbolicLink())throw new Error('Enrollment ancestor is not a directory');
  }
  await mkdir(directory, { recursive: true });
  if ((await lstat(directory)).isSymbolicLink())
    throw new Error('Enrollment store must be a regular directory');
  const path = join(directory,'template-projects.json');
  try {
    if ((await lstat(path)).isSymbolicLink()) throw new Error('Enrollment registry must be a regular file');
    const raw = await readFile(path,'utf8'), data = JSON.parse(raw);
    if (![1,2].includes(data.version) || !Array.isArray(data.projects)) throw new Error('Invalid template enrollment registry');
    const legacyRaw = data.version === 1 ? raw : null;
    if (legacyRaw) { data.version = 2; data.dispositions = {}; data.history = []; }
    if (!data.dispositions || typeof data.dispositions !== 'object' || Array.isArray(data.dispositions) || !Array.isArray(data.history))
      throw new Error('Invalid private enrollment dispositions');
    return {path,data,directory,legacyRaw};
  } catch(error) { if(error.code==='ENOENT') return {path,directory,data:{version:2,projects:[],dispositions:{},history:[]}}; throw error; }
}

async function locked(home, action) {
  const store = await registry(home), lock = join(store.directory, 'template-projects.lock');
  await mkdir(lock);
  try { return await action(await registry(home)); } finally { await rmdir(lock); }
}

async function save(store) {
  if (store.legacyRaw !== null && store.legacyRaw !== undefined) {
    const digest = createHash('sha256').update(store.legacyRaw).digest('hex');
    const name = `template-projects.v1-${digest}.json`, backup = join(store.directory, name);
    try { await writeFile(backup, store.legacyRaw, { mode: 0o600, flag: 'wx' }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
    const info = await lstat(backup);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('Enrollment migration backup must be a regular file');
    if (await readFile(backup,'utf8') !== store.legacyRaw) throw new Error('Enrollment migration backup changed');
    store.data.migration = { fromVersion: 1, backup: name, hash: digest };
  }
  const raw = JSON.stringify(store.data, null, 2) + '\n', temp = store.path + '.' + randomUUID();
  await writeFile(temp, raw, { mode: 0o600, flag: 'wx' }); await rename(temp, store.path);
  if (await readFile(store.path, 'utf8') !== raw) throw new Error('Enrollment mutation readback failed');
}

// Holds are host-private eligibility, never a mutation of a frozen checkout.
export async function enrollmentDisposition(root, args) {
  const [action, ...flags] = args, options = {};
  if (!['hold','release','status'].includes(action)) throw new Error('Use enrollment hold, release or status');
  for (let i = 0; i < flags.length; i++) {
    const key = flags[i].replace(/^--/, '');
    if (!flags[i].startsWith('--') || !['project','by','reason','next','state-home'].includes(key) || Object.hasOwn(options,key) ||
        !flags[i+1] || flags[i+1].startsWith('--')) throw new Error('Invalid enrollment disposition option');
    options[key] = flags[++i];
  }
  if (!options.project || !isAbsolute(options.project)) throw new Error('Enrollment needs an exact absolute --project');
  const project = resolve(options.project);
  if (action !== 'status') for (const key of ['by','reason','next'])
    if (!options[key]?.trim() || options[key].length > 4096 || /[\x00-\x1f]/.test(options[key])) throw new Error('Enrollment mutation needs bounded --' + key);
  return locked(options['state-home'], async store => {
    const entries = store.data.projects.filter(entry => sameProject(entry.project, project));
    if (!entries.length) throw new Error('Exact project is not enrolled; disposition never expands enrollment');
    const [dispositionKey, previous] = dispositionAt(store.data, project) ?? [entries[0].project, undefined];
    if (action !== 'status') {
      if (action === 'release' && previous?.status !== 'held') throw new Error('Project has no held enrollment to release');
      const disposition = { status: action === 'hold' ? 'held' : 'eligible', by: options.by, reason: options.reason,
        nextEligibleEvent: options.next, updated: new Date().toISOString() };
      store.data.dispositions[dispositionKey] = disposition;
      store.data.history.push({ project: entries[0].project, action, ...disposition });
      await save(store);
    }
    return { project: entries[0].project, templates: entries.map(entry=>entry.template), disposition: store.data.dispositions[dispositionKey] ?? null,
      eligible: store.data.dispositions[dispositionKey]?.status !== 'held', persisted: action !== 'status', migration: store.data.migration ?? null,
      history: store.data.history.filter(event=>sameProject(event.project,project)) };
  });
}

export async function enroll(root, project, template, home) {
  project = resolve(project);
  const current = await lifecycle(root,['status','--project',project]);
  const adoption = current.adoptions.find(item=>item.id===template);
  await locked(home, async latest => {
    const index = latest.data.projects.findIndex(item=>sameProject(item.project,project) && item.template===template);
    latest.data.projects=latest.data.projects.filter((item,at)=>!(sameProject(item.project,project) && item.template===template) || adoption?.channel==='compatible' && at===index);
    if(adoption?.channel==='compatible' && index<0) latest.data.projects.push({project,template});
    await save(latest);
  });
}

// Automatic direct sync keeps eligibility and every actual lifecycle write under one registry lock.
export async function syncProject(root, args, home) {
  const at = args.indexOf('--project'), project = args[at + 1];
  if (args[0] !== 'sync' || at < 0 || !project || !isAbsolute(project)) throw new Error('Direct sync needs an exact absolute --project');
  return locked(home, async ({data}) => {
    const entry = data.projects.find(item => sameProject(item.project, project));
    const disposition = entry && dispositionAt(data, project)?.[1];
    if (disposition && !['held','eligible'].includes(disposition.status)) throw new Error('Invalid recorded enrollment disposition');
    if (disposition?.status === 'held') return { project: entry.project, command: 'sync', held: 'Explicit project enrollment hold',
      disposition, operations: [], conflicts: [], applied: false };
    return lifecycle(root, args);
  });
}

export async function syncEnrolled(root, args) {
  let home, apply=false;
  for(let i=0;i<args.length;i++){
    if(args[i]==='--state-home')home=args[++i];
    else if(args[i]==='--apply')apply=true;
    else throw new Error('Use sync-enrolled [--apply] [--state-home DIR]');
  }
  return locked(home, async ({data}) => {
  const results=[];
  for(const item of data.projects){
    try {
      if(!isAbsolute(item.project) || !/^[a-z][a-z0-9-]{0,62}$/.test(item.template))
        throw new Error('Invalid recorded enrollment');
      const disposition=dispositionAt(data,item.project)?.[1];
      if (disposition && !['held','eligible'].includes(disposition.status)) throw new Error('Invalid recorded enrollment disposition');
      if (disposition?.status==='held') {
        results.push({project:item.project,template:item.template,held:true,pending:'Explicit project enrollment hold',disposition});
        continue;
      }
      const current=await lifecycle(root,['status','--project',item.project]);
      if(current.adoptions.find(a=>a.id===item.template)?.channel!=='compatible')
        throw new Error('Project enrollment is paused, missing or pinned');
      const result=await lifecycle(root,['sync','--project',item.project,'--template',item.template,...(apply?['--apply']:[])]);
      results.push({project:item.project,template:item.template,result});
    } catch(error){results.push({project:item.project,template:item.template,pending:error.message});}
  }
  return {enrolled:results.length,results,pending:results.filter(x=>x.pending || x.result?.held || x.result?.conflicts?.length).length};
  });
}
