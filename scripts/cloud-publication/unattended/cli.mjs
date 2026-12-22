import {readFile,writeFile,rename,mkdir,unlink} from 'node:fs/promises';
import {join,isAbsolute,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
import {runLifecycle} from './driver.mjs';
import {verifyAssets,validBuildId} from './assets.mjs';
import {enrolledStopPath} from './stop-policy.mjs';

// CLI results are compact. The journal and original command/browser receipts retain full evidence.
export async function main([mode,configPath,approval,...extra]){
  const recovery=mode==='recover-preflight';
  if(!['run','status','pause','resume','recover-preflight'].includes(mode)||!isAbsolute(configPath??'')||
    extra.length||(recovery?!/^[a-f0-9]{64}$/.test(approval??''):approval!==undefined))
    throw Error('Usage: node cli.mjs run|status|pause|resume ABSOLUTE_PRIVATE_CONFIG or recover-preflight ABSOLUTE_PRIVATE_CONFIG REVIEWER_SHA256');
  const config=JSON.parse(await readFile(configPath,'utf8'));
  if(!isAbsolute(config.stateDirectory??'')||!isAbsolute(config.bridge??''))throw Error('private paths');
  if(!recovery)await mkdir(config.stateDirectory,{recursive:true,mode:0o700});
  const pause=enrolledStopPath(config),journalPath=join(config.stateDirectory,'journal.json');
  const optional=async path=>{try{return JSON.parse(await readFile(path,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}};
  const journal=await optional(journalPath);
  if(mode==='pause'){
    await writeFile(pause,'Owner paused Cloud publication\n',{flag:'wx',mode:0o600}).catch(e=>{if(e.code!=='EEXIST')throw e;});
    return {status:'paused',evidencePath:journalPath};
  }
  if(mode==='resume'){
    await unlink(pause).catch(e=>{if(e.code!=='ENOENT')throw e;});
    const pending=!!journal&&journal.status!=='verified';
    return {status:'pause-removed',pending,
      nextAction:pending?'Reconcile the retained operation before another publication.':'Next native poll may proceed.'};
  }
  if(mode==='status')return {status:journal?.status??'not-started',phase:journal?.phase??null,
    revision:journal?.plan?.revision??null,evidencePath:journalPath,...(journal?.retirement?{retirement:journal.retirement}:{})};
  const status=await optional(join(config.bridge,'status.json'));
  // A sleeping/closed browser is a normal wait. No model or durable publication attempt starts here.
  if(status?.protocol!==6||status.status!=='ready'||!Number.isFinite(Date.parse(status.at))||
    Date.now()-Date.parse(status.at)>30000||Date.parse(status.at)>Date.now()+5000||
    !validBuildId(config.publisherBuildId)||status.buildId!==config.publisherBuildId)
    return {status:'waiting-for-browser',evidencePath:join(config.bridge,'status.json'),modelTurns:0};
  await verifyAssets(config);
  if(!recovery&&journal?.status==='verified'){
    config.previousRevision=journal.plan.revision;
    config.previousVersion=journal.publication.version;
    config.previousStartHash=journal.plan.startHash;
  }
  const {createAdapters}=await import('./adapters.mjs');
  const adapters=createAdapters(config);
  // Recovery must discover under the exclusive writer, after original evidence validation.
  if(recovery)return runLifecycle(config,adapters,approval);
  let initial;
  try{initial=await adapters.discover();}
  catch(error){
    // Missing review, unavailable CI, and network downtime are expected before a release is admitted.
    // This read-only preflight has not acquired a publication operation or sent a model prompt.
    return {status:'waiting-release-inputs',message:error.message,receipt:error.receipt??null,modelTurns:0};
  }
  const discover=adapters.discover;
  adapters.discover=async()=>{if(initial){const value=initial;initial=null;return value;}return discover();};
  const result=await runLifecycle(config,adapters);
  const temporary=join(config.stateDirectory,'last-'+randomUUID()+'.tmp');
  await writeFile(temporary,JSON.stringify({...result,at:new Date().toISOString()},null,2),{flag:'wx',mode:0o600,flush:true});
  await rename(temporary,join(config.stateDirectory,'last.json'));
  return result;
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const result=await main(process.argv.slice(2));
    console.log(JSON.stringify(result));
    if(['pending','paused','busy'].includes(result.status))process.exitCode=2;
  }catch(error){console.error(JSON.stringify({status:'error',message:error.message}));process.exitCode=1;}
}
