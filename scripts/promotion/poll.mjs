import { DatabaseSync } from 'node:sqlite';
import { existsSync, lstatSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tick } from './controller.mjs';
import { enrollmentMode } from './enrollment.mjs';
import { active, base, liveRoot, load, pinned, releaseArgs, root, run, runtime, save } from './runtime.mjs';

process.env.GIT_TERMINAL_PROMPT='0';
process.env.GH_PROMPT_DISABLED='1';
process.umask(0o077);
const [mode,...args]=process.argv.slice(2);
const git=(...argv)=>run(root,'git',argv);
const repo='Amitdvl/agent-os';

function enrollment() {
  const {mode:enrolledMode,auditArgs:requestedAuditArgs}=enrollmentMode(args);
  const supervisor=active();
  git('ls-remote','--exit-code','origin','refs/heads/main');
  run(root,'gh',['--version']);
  pinned(root,supervisor);
  if (liveRoot()!==root) throw Error('enroll from the live detached release');
  const workflowBlob=git('rev-parse','HEAD:.github/workflows/windows.yml');
  const policy={repositoryId:1324583681,workflowId:433301984,workflowBlob,
    publishers:[repo.split('/')[0]],allowedPaths:['docs/','skills/','templates/instructions/','templates/host-contracts/','commands/','policies/orchestration.md']};
  if (enrolledMode) policy.mode=enrolledMode;
  const preview=JSON.parse(run(root,process.execPath,['bootstrap/cli.mjs','release','--supervised','--revision',supervisor,...releaseArgs,'--json']));
  if (!preview.operations.length || preview.operations.some(o=>o.status!=='unchanged')) throw Error('baseline must be clean');
  const targets=preview.operations.map(({id,path})=>({id,path}));
  const auditArgs=process.platform==='win32'?['--selection',releaseArgs[1],'--windows-owner']:requestedAuditArgs;
  if (!auditArgs.length) throw Error('supply the Mac audit arguments');
  const config={repo,supervisor,policy,targets,auditArgs,limit:targets.length};
  runtime(config).verify(supervisor);
  return config;
}

async function main() {
  if (!['enroll','poll','check'].includes(mode)) throw Error('use enroll, check or poll');
  if (mode!=='enroll' && args.length) throw Error('arguments are only accepted for enroll');
  if (mode==='check') {
    const cfg=load('config.json');
    const io=runtime(cfg);
    io.verify(active());
    const last=existsSync(join(base,'last.json'))?load('last.json'):null;
    const pending=!!load('state.json').pending;
    const ok=!pending && (!last || ['current','promoted','paused'].includes(last.status));
    if (!ok) process.exitCode=1;
    return {ok,localHealth:'verified',pending,revision:active(),paused:io.stopped(),last};
  }
  mkdirSync(base,{recursive:true,mode:0o700});
  if (lstatSync(base).isSymbolicLink()) throw Error('unexpected promotion link');
  const db=new DatabaseSync(join(base,'lock.sqlite'));
  try {
    db.exec('BEGIN EXCLUSIVE');
    if (mode==='enroll') {
      if (existsSync(join(base,'config.json')) || existsSync(join(base,'state.json'))) throw Error('already enrolled');
      const cfg=enrollment();
      save('state.json',{pending:null,quarantine:{},expected:cfg.supervisor});
      save('config.json',cfg);
      return {ok:true,supervisor:cfg.supervisor,targets:cfg.targets.length,mode:cfg.policy.mode??'legacy'};
    }
    const cfg=load('config.json');
    const state=load('state.json');
    const io=runtime(cfg);
    const start=new Date().toISOString();
    let result;
    try {
      const status=await tick(io,state,cfg);
      const revision=['stale','promoted','restored'].includes(status)?io.readbackRevision():io.observedRevision();
      if (['promoted','restored'].includes(status) && revision!==state.expected) throw Error('failed final readback');
      result={start,status,revision};
    } catch(error) {
      const prior=existsSync(join(base,'last.json'))?load('last.json'):{};
      const code=error.code || error.message;
      result={start,status:state.pending?'recovery-required':'held',code,
        attempts:prior.code===code?(prior.attempts||0)+1:1};
      process.exitCode=1;
    }
    save('last.json',result);
    return result;
  } finally { db.close(); }
}
try { console.log(JSON.stringify(await main())); }
catch(e) { console.error(JSON.stringify({status:'blocked',error:e.code||e.message})); process.exitCode=1; }
