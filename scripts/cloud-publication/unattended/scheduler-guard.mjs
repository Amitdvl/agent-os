import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lstat,readFile,realpath} from 'node:fs/promises';
import {dirname,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');

// Reject redirected ancestors as well as nonregular leaves; hard links remain valid pinned files.
async function regular(path){
  if(!isAbsolute(path))throw Error('Scheduler input must be absolute');
  let cursor=resolve(path);
  while(true){
    const info=await lstat(cursor);
    if(info.isSymbolicLink())throw Error('Redirected scheduler input: '+cursor);
    if(cursor===resolve(path)&&!info.isFile())throw Error('Nonregular scheduler input: '+cursor);
    const parent=dirname(cursor);if(parent===cursor)break;cursor=parent;
  }
  return readFile(path);
}

// Git is invoked by its pinned absolute executable, with local hooks and replacement objects disabled.
function git(binding,...args){
  const environment=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.toUpperCase().startsWith('GIT_')));
  return execFileSync(binding.tools.git.path,['--no-replace-objects','-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false',...args],
    {cwd:binding.source,encoding:'utf8',windowsHide:true,timeout:30000,maxBuffer:16<<20,
      env:{...environment,GIT_CONFIG_NOSYSTEM:'1',GIT_TERMINAL_PROMPT:'0'}});
}

// The checkout must remain detached, exact, and free of tracked, untracked, or ignored work.
function sourceState(binding){
  if(git(binding,'rev-parse','--show-toplevel').trim().replaceAll('\\','/').toLowerCase()!==binding.source.replaceAll('\\','/').toLowerCase())throw Error('Scheduler source root changed');
  if(git(binding,'rev-parse','--abbrev-ref','HEAD').trim()!=='HEAD')throw Error('Scheduler source must be detached');
  const revision=git(binding,'rev-parse','HEAD').trim(),tree=git(binding,'rev-parse','HEAD^{tree}').trim();
  if(git(binding,'status','--porcelain=v1','--untracked-files=all','--ignored').trim())throw Error('Scheduler source must be clean');
  return {revision,tree};
}

// Capture every tracked source leaf, rather than maintaining an incomplete import allowlist.
export async function createBinding({source,config,tools}){
  source=resolve(source);config=resolve(config);
  if(await realpath(source)!==source)throw Error('Scheduler source must be canonical');
  const binding={version:1,source,config,tools:{}};
  for(const [name,path]of Object.entries(tools))binding.tools[name]={path:resolve(path),hash:hash(await regular(resolve(path)))};
  if(!binding.tools.node||!binding.tools.git)throw Error('Pinned Node and Git required');
  Object.assign(binding,sourceState(binding));
  binding.leaves=[];
  for(const name of git(binding,'ls-files','-z').split('\0').filter(Boolean)){
    const path=resolve(source,name),part=relative(source,path);
    if(part==='..'||part.startsWith('..'+sep)||isAbsolute(part))throw Error('Source leaf escapes checkout');
    binding.leaves.push({path:name,hash:hash(await regular(path))});
  }
  if(!binding.leaves.some(x=>x.path==='scripts/cloud-publication/unattended/cli.mjs')||
    !binding.leaves.some(x=>x.path==='scripts/cloud-publication/unattended/scheduler-guard.mjs'))throw Error('Scheduler entry points must be tracked');
  binding.configHash=hash(await regular(config));
  await verifyBinding(binding);
  return binding;
}

// Fail closed before importing any lifecycle code when a pinned file, tool, config, or Git state drifts.
export async function verifyBinding(binding){
  if(binding?.version!==1||!isAbsolute(binding.source??'')||!Array.isArray(binding.leaves)||!binding.leaves.length)throw Error('Invalid scheduler binding');
  for(const tool of Object.values(binding.tools))if(hash(await regular(tool.path))!==tool.hash)throw Error('Scheduler executable changed');
  if(hash(await regular(binding.config))!==binding.configHash)throw Error('Scheduler configuration changed');
  const state=sourceState(binding);
  if(state.revision!==binding.revision||state.tree!==binding.tree)throw Error('Scheduler revision changed');
  const listed=git(binding,'ls-files','-z').split('\0').filter(Boolean);
  if(JSON.stringify(listed)!==JSON.stringify(binding.leaves.map(x=>x.path)))throw Error('Scheduler source inventory changed');
  for(const leaf of binding.leaves){
    const path=resolve(binding.source,leaf.path),part=relative(binding.source,path);
    if(part==='..'||part.startsWith('..'+sep)||isAbsolute(part)||hash(await regular(path))!==leaf.hash)throw Error('Scheduler source leaf changed');
  }
  if(process.platform==='win32'&&binding.tools.powershell){
    // Windows exposes reparse attributes beyond ordinary symlinks. Inspect all consumed paths in one call.
    const paths=[binding.config,...Object.values(binding.tools).map(x=>x.path),...binding.leaves.map(x=>join(binding.source,x.path))];
    execFileSync(binding.tools.powershell.path,['-NoProfile','-NonInteractive','-Command',
      "$ErrorActionPreference='Stop';$p=[Console]::In.ReadToEnd()|ConvertFrom-Json;foreach($f in $p){$i=Get-Item -Force -LiteralPath $f;while($i){if($i.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'Reparse input'};$d=Split-Path -Parent $i.FullName;if(!$d -or $d -eq $i.FullName){break};$i=Get-Item -Force -LiteralPath $d}}"],
    {input:JSON.stringify(paths),windowsHide:true,timeout:30000,stdio:['pipe','pipe','pipe']});
  }
  if(JSON.stringify(sourceState(binding))!==JSON.stringify(state))throw Error('Scheduler source moved during guard');
  return binding;
}

// Task arguments bind the private input bytes before the guard can import the reviewed CLI.
export async function runGuard(input,expectedHash){
  const bytes=await regular(resolve(input));
  if(hash(bytes)!==expectedHash)throw Error('Scheduler guard input changed');
  const binding=await verifyBinding(JSON.parse(bytes));
  if(resolve(process.execPath).toLowerCase()!==binding.tools.node.path.toLowerCase())throw Error('Unexpected Node executable');
  // Subprocess tools must resolve to the bound tool directories, rather than an inherited user PATH.
  for(const key of Object.keys(process.env))if(key.toUpperCase().startsWith('GIT_')||['NODE_OPTIONS','NODE_PATH'].includes(key.toUpperCase()))delete process.env[key];
  if(process.platform==='win32'){
    for(const key of Object.keys(process.env))if(key.toUpperCase()==='PATH')delete process.env[key];
    process.env.PATH=[...new Set(Object.values(binding.tools).map(x=>dirname(x.path)))].join(';');
  }
  const {main}=await import(pathToFileURL(join(binding.source,'scripts/cloud-publication/unattended/cli.mjs')));
  const result=await main(['run',binding.config]);
  console.log(JSON.stringify(result));
  if(['pending','paused','busy'].includes(result.status))process.exitCode=2;
  return result;
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    if(process.argv[2]==='capture'){
      const [source,config,node,git,powershell,gh,ssh,keygen]=process.argv.slice(3);
      const tools={node,git,...(powershell?{powershell,gh,ssh,'ssh-keygen':keygen}:{})};
      console.log(JSON.stringify(await createBinding({source,config,tools})));
    }else await runGuard(...process.argv.slice(2));
  }catch(error){console.error(JSON.stringify({status:'scheduler-guard-refused',message:error.message}));process.exitCode=1;}
}
