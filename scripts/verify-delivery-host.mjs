// Exercise the installed portable adapter with task-owned disposable Git metadata.
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,mkdir,rm,realpath} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {dirname,join,resolve,isAbsolute} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const args=process.argv.slice(2);
assert.equal(args.length,2,'Use --store ABSOLUTE_PRIVATE_EVIDENCE_DIRECTORY');
assert.equal(args[0],'--store');assert.ok(isAbsolute(args[1]));
// A fresh evidence namespace preserves earlier failed and successful occurrences.
const store=resolve(args[1]);await mkdir(store);
const area=await realpath(await mkdtemp(join(tmpdir(),'agent-os-delivery-host-')));
const project=join(area,'project');await mkdir(project);
const rows=[];

// Preserve each original stream and exit; arguments are literal tokens without a shell.
async function invoke(executable,argv,cwd=project,expected=0){
 const environment={...process.env,GIT_TERMINAL_PROMPT:'0'};
 if(cwd===project)Object.assign(environment,{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:join(area,'empty.gitconfig')});
 const result=spawnSync(executable,argv,{cwd,encoding:'utf8',timeout:30000,windowsHide:true,
  env:environment});
 const index=String(rows.length+1).padStart(2,'0');
 await writeFile(join(store,index+'-stdout.log'),result.stdout??'',{mode:0o600});
 await writeFile(join(store,index+'-stderr.log'),result.stderr??'',{mode:0o600});
 rows.push({executable,argv,cwd,exitCode:result.status,stdout:index+'-stdout.log',stderr:index+'-stderr.log'});
 assert.equal(result.error,undefined,result.error?.message);assert.equal(result.status,expected,(result.stderr??'')+(result.stdout??''));
 return (result.stdout??'').trim();
}

// The CLI under test is loaded from the exact installed source, not a global fallback.
async function cli(...argv){return JSON.parse(await invoke(process.execPath,[join(root,'bootstrap/cli.mjs'),'templates','operations',...argv]));}
let outcome;
try{
 const initialRevision=await invoke('git',['rev-parse','HEAD'],root);
 assert.match(initialRevision,/^[a-f0-9]{40}$/);
 assert.equal(await invoke('git',['status','--porcelain=v1'],root),'','Qualification requires clean pinned source before launch');
 await writeFile(join(area,'empty.gitconfig'),'');
 await invoke('git',['init','-q','--initial-branch=main']);
 await mkdir(join(project,'docs'));await writeFile(join(project,'docs/product-spec.md'),'Task-owned synthetic acceptance specification.\n');
 await invoke('git',['add','.']);await invoke('git',['-c','user.name=Host adapter qualification','-c','user.email=qualification@invalid.example','commit','-qm','Owned disposable baseline']);
 const configPath=join(area,'delivery.json');
 await writeFile(configPath,await readFile(join(root,'templates/workflows/autonomous-delivery/2.0.0/delivery.example.json')));
 const help=await cli('help');assert.ok(help.verbs.includes('setup'));
 const preview=await cli('setup','--project',project,'--input',configPath);
 assert.equal(preview.automaticDispatch,false);assert.equal(preview.roles.length,1);
 const applied=await cli('setup','--project',project,'--input',configPath,'--apply','--plan-digest',preview.planDigest);
 assert.equal(applied.applied,true);assert.equal(applied.automaticDispatch,false);
 const validation=await cli('validate','--project',project);assert.equal(validation.valid,true);assert.equal(validation.stateCurrent,true);
 const bootstrap=await cli('bootstrap','--project',project);assert.equal(bootstrap.automaticDispatch,false);assert.equal(bootstrap.plannedRoles.length,1);
 const status=await cli('status','--project',project);assert.equal(status.configCurrent,true);assert.equal(status.counts.configuredRoles,1);
 const health=await cli('health','--project',project);assert.equal(health.counts.observedActiveNativeGoals,0);assert.equal(health.unresolvedDispatches.length,0);
 assert.ok(health.objectives.every(row=>row.status==='active'));
 const revision=await invoke('git',['rev-parse','HEAD'],root);
 assert.equal(revision,initialRevision,'Installed source revision changed during qualification');
 const dirty=await invoke('git',['status','--porcelain=v1'],root);
 assert.equal(dirty,'','Qualification requires clean pinned source');
 outcome={schemaVersion:1,ok:true,revision,runtime:{node:process.version,executable:process.execPath,platform:process.platform},scriptSha256:createHash('sha256').update(await readFile(fileURLToPath(import.meta.url))).digest('hex'),
  checks:['actual installed CLI help','digest-bound setup preview/apply','validated project contract','bootstrap without dispatch','status and health readback','no native goal or worker launched'],
  limit:'Actual local CLI/Git adapter qualification. No provider/model calls, native-goal controls, execution-profile activation or real chat-capacity proof.',commands:rows};
}catch(error){outcome={schemaVersion:1,ok:false,error:String(error.stack??error),commands:rows};process.exitCode=1;}
finally{
 // Only this exact mkdtemp child is owned; raw evidence lives separately and is retained.
 assert.equal(dirname(area),await realpath(tmpdir()));assert.ok(area.split(/[\\/]/).at(-1).startsWith('agent-os-delivery-host-'));
 await rm(area,{recursive:true,force:true});
 outcome.cleanup={ownedTemporaryProjectRetired:true,evidenceRetained:store};
 await writeFile(join(store,'host-adapter.json'),JSON.stringify(outcome,null,2)+'\n',{mode:0o600});
 console.log(JSON.stringify({ok:outcome.ok,revision:outcome.revision,checks:outcome.checks,evidence:join(store,'host-adapter.json')}));
}
