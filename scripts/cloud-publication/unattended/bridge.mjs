import {randomUUID,createHash} from 'node:crypto';
import {readFile,writeFile,link,unlink,lstat} from 'node:fs/promises';
import {join,isAbsolute} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {verifyAssets} from './assets.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');

// The private bridge is a local capability. Never replace a consumed or uncertain request.
export async function requestBrowser(config,operation,plan,{assertActive=async()=>{}}={}){
  if(!isAbsolute(config.bridge)||!isAbsolute(config.reviewFile))throw Error('private bridge paths');
  await assertActive();
  const binding=JSON.parse(await readFile(join(config.bridge,'binding.json'),'utf8'));
  if(binding.task!==config.setupUrl||binding.sourceConfig!==config.sourceConfig)throw Error('bridge target');
  const id=randomUUID(),expiry=Date.now()+Math.min(config.browserTimeoutMs??720000,850000);
  const job={id,operation,plan:{...plan,task:config.setupUrl,expiry},expiry};
  const reviewBytes=await readFile(config.reviewFile),review=JSON.parse(reviewBytes);
  if(review.decision!=='ACCEPT'||review.independent!==true||review.reviewer!==binding.reviewer||
    !/^[a-f0-9]{40}$/.test(plan.revision??'')||!/^[a-f0-9]{40}$/.test(plan.tree??'')||
    review.revision!==plan.revision||review.tree!==plan.tree)throw Error('independent exact revision/tree review');
  await verifyAssets(config);
  const body=JSON.stringify(job);
  const admission={id,decision:'GO',expires:expiry,setupUrl:config.setupUrl,
    buildId:config.publisherBuildId,packageManifestSha256:config.packageManifestSha256,
    sourceConfig:config.sourceConfig,revision:plan.revision,tree:review.tree,
    reviewFile:config.reviewFile,reviewSha256:hash(reviewBytes),planSha256:hash(Buffer.from(body))};
  const privateWrite=(name,data)=>writeFile(join(config.bridge,name),data,{flag:'wx',mode:0o600,flush:true});
  await privateWrite(id+'.admission.json',JSON.stringify(admission));
  await privateWrite(id+'.pending',body);
  await assertActive();
  await verifyAssets(config);
  await link(join(config.bridge,id+'.pending'),join(config.bridge,'job.json'));
  await unlink(join(config.bridge,id+'.pending'));
  const resultPath=join(config.bridge,id+'.result');
  while(Date.now()<expiry+10000){
    await assertActive();
    await verifyAssets(config);
    try{
      const stat=await lstat(resultPath);
      if(!stat.isFile()||stat.isSymbolicLink()||stat.size>2_097_152)throw Error('unsafe browser result');
      const result=JSON.parse(await readFile(resultPath,'utf8'));
      if(result.id!==id||result.type!=='result'||result.ok!==true)
        throw Error('Browser operation pending: '+String(result.error??'unconfirmed'));
      return {...result.result,browserReceipt:resultPath,browserJobId:id};
    }catch(e){if(e.code!=='ENOENT')throw e;}
    await delay(500);
  }
  throw Error('Browser outcome uncertain. Preserve this attempt and reconcile before retry.');
}
