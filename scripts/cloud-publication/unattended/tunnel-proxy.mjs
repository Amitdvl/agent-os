import {execFile,spawn} from 'node:child_process';
import {readFile,lstat} from 'node:fs/promises';
import {join,isAbsolute,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const execute=promisify(execFile);

// Resolve the current signed app package without reading OAuth or private app configuration.
export async function resolveTunnel(binding,run=execute){
  if(binding.packageFamily!=='OpenAI.Codex_2p2nqsd0c76g0')throw Error('Unapproved app package family');
  const script="$p=@(Get-AppxPackage -Name OpenAI.Codex);if($p.Count -ne 1){throw 'ambiguous package'};@{family=$p[0].PackageFamilyName;root=$p[0].InstallLocation;signature=$p[0].SignatureKind.ToString();status=$p[0].Status.ToString()}|ConvertTo-Json -Compress";
  // Use the same Windows-owned PowerShell executable bound by the scheduler.
  const powershell=join(process.env.SystemRoot??'C:/Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
  const result=await run(powershell,['-NoProfile','-NonInteractive','-Command',script],{windowsHide:true,timeout:15000,maxBuffer:65536});
  const p=JSON.parse(result.stdout);
  if(p.family!==binding.packageFamily||p.signature!=='Store'||p.status!=='Ok'||!isAbsolute(p.root))throw Error('App package identity unavailable');
  const file=join(p.root,'app','resources','codex.exe');
  const info=await lstat(file);
  if(!info.isFile()||info.isSymbolicLink())throw Error('App tunnel executable unavailable');
  return file;
}

// The tunnel's native OAuth targets only the enrolled canonical runtime and SSH port.
export async function proxy(path){
  if(!isAbsolute(path??''))throw Error('Absolute private tunnel binding required');
  const info=await lstat(path);
  if(!info.isFile()||info.isSymbolicLink())throw Error('Redirected tunnel binding');
  const binding=JSON.parse(await readFile(path,'utf8'));
  if(!/^ccarenv_b64_[A-Za-z0-9_-]+$/.test(binding.runtimeId??'')||binding.port!==22)throw Error('Unapproved runtime target');
  const file=await resolveTunnel(binding);
  const child=spawn(file,['tcp-tunnel','--environment-id',binding.runtimeId,'--port','22'],{stdio:'inherit',windowsHide:true});
  child.on('error',()=>{process.exitCode=1;});
  child.on('exit',code=>{process.exitCode=code??1;});
  for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>child.kill(signal));
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  proxy(process.argv[2]).catch(()=>{console.error('Agent OS authenticated tunnel is unavailable. Inspect the retained binding and app status.');process.exitCode=1;});
}
