import {randomUUID,createHash} from 'node:crypto';
import {readFile,writeFile,link,unlink,lstat,open} from 'node:fs/promises';
import {join,isAbsolute} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {verifyAssets} from './assets.mjs';
import {enrolledStopPath,stopRequested} from './stop-policy.mjs';
import {writeFileSync} from 'node:fs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');

// The private bridge is a local capability. Never replace a consumed or uncertain request.
export async function requestBrowser(config,operation,plan,{assertActive=async()=>{},signal}={}){
  if(!isAbsolute(config.bridge)||!isAbsolute(config.reviewFile))throw Error('private bridge paths');
  await assertActive();
  const binding=JSON.parse(await readFile(join(config.bridge,'binding.json'),'utf8'));
  if(binding.task!==config.setupUrl||binding.sourceConfig!==config.sourceConfig)throw Error('bridge target');
  const stopPath=enrolledStopPath(config,binding);
  let ownerLock,operationId;
  const active=async()=>{
    await assertActive();
    if(signal?.aborted||stopRequested(stopPath))throw Error('Browser authority revoked by STOP or abort');
    if(operationId){
      try{await lstat(join(config.bridge,operationId+'.revoked.json'));throw Error('Browser operation durably revoked');}
      catch(error){if(error.code!=='ENOENT')throw error;}
    }
    if(ownerLock&&hash(await readFile(ownerLock.path))!==ownerLock.sha256)throw Error('Lifecycle writer ownership lost');
  };
  await active();
  const id=randomUUID(),expiry=Date.now()+Math.min(config.browserTimeoutMs??720000,850000);
  operationId=id;
  const revoked=join(config.bridge,id+'.revoked.json');
  // Abort returns only after its permanent marker has been synchronously written and fsynced.
  const abort=()=>{
    try{writeFileSync(revoked,JSON.stringify({id,operation,revokedAt:new Date().toISOString(),reason:'Abort signal revoked the ongoing browser operation'}),
      {flag:'wx',mode:0o600,flush:true});}
    catch(error){if(error.code!=='EEXIST')abort.failure=String(error.message);}
  };
  signal?.addEventListener('abort',abort,{once:true});
  try{
  const job={id,operation,plan:{...plan,task:config.setupUrl,expiry},expiry};
  const reviewBytes=await readFile(config.reviewFile),review=JSON.parse(reviewBytes);
  if(review.decision!=='ACCEPT'||review.independent!==true||review.reviewer!==binding.reviewer||
    !/^[a-f0-9]{40}$/.test(plan.revision??'')||!/^[a-f0-9]{40}$/.test(plan.tree??'')||
    review.revision!==plan.revision||review.tree!==plan.tree)throw Error('independent exact revision/tree review');
  await verifyAssets(config);
  const ownerPath=join(config.stateDirectory,'writer.lock');
  const ownerInfo=await lstat(ownerPath),ownerBytes=await readFile(ownerPath),owner=JSON.parse(ownerBytes);
  if(!ownerInfo.isFile()||ownerInfo.isSymbolicLink()||owner.pid!==process.pid||
    !/^[a-f0-9-]{36}$/.test(owner.nonce??''))throw Error('Active lifecycle writer ownership required');
  ownerLock={path:ownerPath,sha256:hash(ownerBytes),nonce:owner.nonce,pid:owner.pid};
  const body=JSON.stringify(job);
  const admission={id,decision:'GO',expires:expiry,setupUrl:config.setupUrl,
    buildId:config.publisherBuildId,packageManifestSha256:config.packageManifestSha256,
    sourceConfig:config.sourceConfig,revision:plan.revision,tree:review.tree,
    reviewFile:config.reviewFile,reviewSha256:hash(reviewBytes),planSha256:hash(Buffer.from(body))};
  Object.assign(admission,{stopPath,stateDirectory:binding.stateDirectory,ownerLock});
  const privateWrite=(name,data)=>writeFile(join(config.bridge,name),data,{flag:'wx',mode:0o600,flush:true});
  await privateWrite(id+'.admission.json',JSON.stringify(admission));
  await privateWrite(id+'.pending',body);
  await active();
  await verifyAssets(config);
  await active();
  await link(join(config.bridge,id+'.pending'),join(config.bridge,'job.json'));
  await unlink(join(config.bridge,id+'.pending'));
  const resultPath=join(config.bridge,id+'.result');
  while(Date.now()<expiry+10000){
    await active();
    await verifyAssets(config);
    try{
      const stat=await lstat(resultPath);
      if(!stat.isFile()||stat.isSymbolicLink()||stat.size>2_097_152)throw Error('unsafe browser result');
      const resultBytes=await readFile(resultPath),result=JSON.parse(resultBytes);
      if(result.id!==id||result.type!=='result'||result.ok!==true)
        throw Error('Browser operation pending: '+String(result.error??'unconfirmed'));
      await active();
      return {...result.result,browserReceipt:resultPath,browserReceiptSha256:hash(resultBytes),browserJobId:id};
    }catch(e){if(e.code!=='ENOENT')throw e;}
    await delay(500);
  }
  throw Error('Browser outcome uncertain. Preserve this attempt and reconcile before retry.');
  }catch(error){
    // Revocation is append-only and survives a disconnected waiter. Never reuse this operation.
    try{
      await writeFile(revoked,JSON.stringify({id,operation,revokedAt:new Date().toISOString(),reason:String(error.message)}),
        {flag:'wx',mode:0o600,flush:true});
      if(process.platform!=='win32'){
        const directory=await open(config.bridge,'r');try{await directory.sync();}finally{await directory.close();}
      }
    }catch(revocationError){if(revocationError.code!=='EEXIST')error.revocationError=String(revocationError.message);}
    error.browserJobId=id;error.browserRevocation=revoked;
    throw error;
  }finally{signal?.removeEventListener('abort',abort);}
}
