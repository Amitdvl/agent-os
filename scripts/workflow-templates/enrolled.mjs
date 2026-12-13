import { mkdir, readFile, writeFile, rename, lstat, realpath, rmdir } from 'node:fs/promises';
import { join, resolve, isAbsolute, dirname } from 'node:path';
import { homedir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { lifecycle } from './lifecycle.mjs';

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
    const data = JSON.parse(await readFile(path,'utf8'));
    if (data.version !== 1 || !Array.isArray(data.projects)) throw new Error('Invalid template enrollment registry');
    return {path,data,directory};
  } catch(error) { if(error.code==='ENOENT') return {path,directory,data:{version:1,projects:[]}}; throw error; }
}

export async function enroll(root, project, template, home) {
  const current = await lifecycle(root,['status','--project',project]);
  const adoption = current.adoptions.find(item=>item.id===template);
  const store = await registry(home);
  const lock=join(store.directory,'template-projects.lock');
  await mkdir(lock);
  try {
    const latest=await registry(home);
    latest.data.projects=latest.data.projects.filter(item=>!(item.project===project && item.template===template));
    if(adoption?.channel==='compatible') latest.data.projects.push({project,template});
    const temp=latest.path+'.'+randomUUID();
    await writeFile(temp,JSON.stringify(latest.data,null,2)+'\n',{mode:0o600,flag:'wx'});
    await rename(temp,latest.path);
  } finally {await rmdir(lock);}
}

export async function syncEnrolled(root, args) {
  let home, apply=false;
  for(let i=0;i<args.length;i++){
    if(args[i]==='--state-home')home=args[++i];
    else if(args[i]==='--apply')apply=true;
    else throw new Error('Use sync-enrolled [--apply] [--state-home DIR]');
  }
  const {data}=await registry(home);
  const results=[];
  for(const item of data.projects){
    try {
      if(!isAbsolute(item.project) || !/^[a-z][a-z0-9-]{0,62}$/.test(item.template))
        throw new Error('Invalid recorded enrollment');
      const current=await lifecycle(root,['status','--project',item.project]);
      if(current.adoptions.find(a=>a.id===item.template)?.channel!=='compatible')
        throw new Error('Project enrollment is paused, missing or pinned');
      const result=await lifecycle(root,['sync','--project',item.project,'--template',item.template,...(apply?['--apply']:[])]);
      results.push({project:item.project,template:item.template,result});
    } catch(error){results.push({project:item.project,template:item.template,pending:error.message});}
  }
  return {enrolled:results.length,results,pending:results.filter(x=>x.pending || x.result?.held || x.result?.conflicts?.length).length};
}
