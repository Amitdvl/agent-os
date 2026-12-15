import { spawnSync } from 'node:child_process';
import { openSync, fsyncSync, closeSync, existsSync, readFileSync, realpathSync, mkdirSync, renameSync, writeFileSync, lstatSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { proof } from './trust.mjs';
import { parseCheckoutStatus } from '../git-checkout-status.mjs';

export const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
export const base = join(homedir(), '.agent-os', 'promotion');
export const load = name => JSON.parse(readFileSync(join(base,name),'utf8'));
export function save(name, value) {
  const dest = join(base,name), temp = dest + '.' + randomUUID();
  writeFileSync(temp, JSON.stringify(value)+'\n',{flag:'wx', mode:0o600, flush:true});
  renameSync(temp,dest);
  if(process.platform!=='win32') {
    const fd=openSync(base,'r');
    try { fsyncSync(fd); } finally { closeSync(fd); }
  }
}
export function run(cwd,exe,args,accepted=[0],input) {
  const r = spawnSync(exe,args,{cwd,encoding:'utf8',windowsHide:true,timeout:90000,maxBuffer:16*1024*1024,input});
  if (r.error || !accepted.includes(r.status)) {
    const id = randomUUID();
    save('failure-'+id+'.json',{status:r.status,error:r.error?.code,command:args[0],
      diagnostic:exe===process.execPath ? r.stderr.slice(-4096) : undefined});
    throw Error('command failed '+id);
  }
  return r.stdout.trim();
}
const git = (dir,...args) => run(dir,'git',['--no-replace-objects',...args]);
const node = (dir,script,args,status) => JSON.parse(run(dir,process.execPath,[script,...args],status));
export const releaseArgs = process.platform === 'win32' ? ['--host-contract','manifest/host-contracts/windows-suite.json'] : [];
export function liveRoot() {
  const win = process.platform === 'win32';
  const path = join(homedir(),'.local','bin',win?'agent-os.cmd':'agent-os');
  const entry = win ? /^@echo off\r?\nnode "([^"\r\n]+)" %\*\r?\nexit \/b %errorlevel%\r?\n$/.exec(readFileSync(path,'utf8'))?.[1] : path;
  return dirname(dirname(realpathSync(entry)));
}
export function pinned(dir,sha) {
  if (!/^[a-f0-9]{40}$/.test(sha)) throw Error('unverified checkout');
  const status=git(dir,'status','--porcelain=v2','--branch','--ignored=matching','--untracked-files=all','--ignore-submodules=none');
  const parsed=parseCheckoutStatus(status);
  const symbolic=spawnSync('git',['-C',dir,'--no-replace-objects','symbolic-ref','-q','HEAD'],{encoding:'utf8',windowsHide:true,timeout:90000});
  if (symbolic.error || symbolic.status!==1 || parsed?.revision!==sha || parsed.branch!=='(detached)' || !parsed.clean) throw Error('unverified checkout');
}
export function active() {
  const report=activeReport();
  return report.launcher.revision;
}
function activeReport() {
  const dir = liveRoot();
  const report = node(root,'scripts/release-report.mjs',['--checkout',dir,'--skip-upstream'],[0,1]);
  if (report.issues.some(i=>!['candidate-not-main','deployed-release-not-main','upstream-unverified'].includes(i.code)) ||
      !report.ledger.checked || report.ledger.receipt.status!=='verified') throw Error('live drift');
  return report;
}
export function stage(repo,revision) {
  if (!/^[a-f0-9]{40}$/.test(revision) || !/^[\w-]+\/[\w.-]+$/.test(repo)) throw Error('invalid release');
  const parent = join(base,'releases');
  mkdirSync(parent,{recursive:true,mode:0o700});
  if (lstatSync(parent).isSymbolicLink()) throw Error('unsafe staging root');
  const dir=join(parent,revision);
  if (!existsSync(dir)) {
    const tmp = join(parent,randomUUID());
    git(parent,'clone','--no-checkout','--no-tags','--single-branch','--branch','main','https://github.com/'+repo+'.git',tmp);
    git(tmp,'-c','core.hooksPath='+join(tmp,'.git','disabled-hooks'),'checkout','--detach',revision);
    renameSync(tmp,dir);
  }
  if (lstatSync(dir).isSymbolicLink()) throw Error('unexpected checkout link');
  pinned(dir,revision);
  return {checkout:dir,revision};
}

// The controller and recovery stay on the enrolled supervisor. Native releases
// use the proven candidate's renderer so code changes and host-contract hashes
// describe the executable that the launcher will actually activate.
export function releaseRenderer(mode, supervisor=root, execute=node) {
  if (mode !== undefined && mode !== 'verified-main') throw Error('unknown promotion mode');
  const authorized=new Map();
  return {
    acceptProof(candidate,evidence) {
      authorized.set(candidate.checkout,{revision:candidate.revision,url:evidence.url});
    },
    release(candidate,url,...extra) {
      const {checkout,revision}=candidate;
      if (mode==='verified-main') {
        const evidence=authorized.get(checkout);
        if (!evidence || evidence.revision!==revision || evidence.url!==url) throw Error('candidate proof required');
        pinned(checkout,revision);
      }
      const renderer=mode==='verified-main'?checkout:supervisor;
      return execute(renderer,'bootstrap/cli.mjs',['release','--source-root',checkout,'--revision',revision,
        '--verification-url',url,'--supervised',...releaseArgs,...extra,'--json']);
    }
  };
}

export function runtime(cfg) {
  pinned(root,cfg.supervisor);
  const cli=(...args)=>node(root,'bootstrap/cli.mjs',[...args,'--json']);
  const renderer=releaseRenderer(cfg.policy.mode);
  let observed=null;
  const inspectActive=()=>{
    observed=activeReport();
    return observed;
  };
  return {
    liveRoot, stopped:()=>existsSync(join(base,'STOP')),
    current:()=>inspectActive().launcher.revision,
    head:()=>git(root,'ls-remote','--exit-code','origin','refs/heads/main').split('\t')[0],
    freshHead:()=>git(root,'ls-remote','--exit-code','origin','refs/heads/main').split('\t')[0],
    observedRevision:()=>{
      if (!observed?.launcher?.revision) throw Error('active release not observed');
      return observed.launcher.revision;
    },
    readbackRevision:()=>inspectActive().launcher.revision,
    stage:rev=>stage(cfg.repo,rev),
    save:state=>save('state.json',state),
    async authorize(candidate,previous) {
      const {repo,policy} = cfg;
      const evidence=await proof({...candidate,repo,previous,policy});
      pinned(candidate.checkout,candidate.revision);
      renderer.acceptProof(candidate,evidence);
      return evidence;
    },
    preview:(c,url)=>renderer.release(c,url),
    apply(c,job,url) {
      const result=renderer.release(c,url,'--transaction-id',job.id,'--plan-digest',job.digest,'--apply');
      if (!result.verified || result.receipt!=='releases/'+job.id+'.json') throw Error('unverified application');
    },
    recover(job) {
      pinned(job.previousRoot,job.previous);
      const entry=process.platform==='win32'?'bootstrap/cli.mjs':'bin/agent-os';
      if(!existsSync(join(job.previousRoot,entry))) throw Error('previous launcher missing');
      if (!/^[a-f0-9-]{36}$/.test(job.id)) throw Error('unexpected recovery id');
      try {
        const result=cli('recover-release','--receipt',job.id+'.json','--apply',...releaseArgs);
        if (result.status!=='rolled-back') throw Error('recovery required');
      } catch(e) {
        if (existsSync(join(homedir(),'.agent-os','releases',job.id+'.json')) || active()!==job.previous) throw e;
      }
    },
    verify(revision) {
      if(inspectActive().launcher.revision!==revision) throw Error('failed readback');
      const dir=liveRoot();
      pinned(dir,revision);
      if(!node(dir,'bootstrap/cli.mjs',['doctor','--json',...releaseArgs]).ok) throw Error('doctor failed');
      node(dir,'bootstrap/cli.mjs',['context','project']);
      run(dir,process.execPath,['scripts/twin-audit.mjs',...cfg.auditArgs]);
    }
  };
}
