import {createHash} from 'node:crypto';
import {lstatSync,readFileSync,readdirSync,realpathSync} from 'node:fs';
import {basename,join,isAbsolute,resolve} from 'node:path';
import {isDeepStrictEqual as equal} from 'node:util';
import {stopRequested} from './stop-policy.mjs';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const digest=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(x);
const message='missing dedicated setup launcher';
function requireProof(ok,label){
  if(!ok)throw Error('Preflight recovery refused: '+label);
}

// Only the pre-reviewed physical leaves may be read. No directory search for alternate proofs.
function read(file,expected){
  const stat=lstatSync(file);
  requireProof(isAbsolute(file)&&stat.isFile()&&!stat.isSymbolicLink()&&stat.nlink===1&&
    stat.size<=16777216&&realpathSync(file)===file,'unsafe proof');
  const bytes=readFileSync(file);
  requireProof(digest(expected)&&hash(bytes)===expected,'digest '+basename(file));
  return bytes;
}

function sameScope(before,after){
  const {publisherBuildId,packageManifestSha256,toolReviewFile,...prior}=before;
  const {publisherBuildId:build,packageManifestSha256:manifest,toolReviewFile:review,...current}=after;
  requireProof(equal(prior,current)&&digest(build)&&digest(manifest)&&digest(publisherBuildId)&&
    digest(packageManifestSha256)&&build!==publisherBuildId&&manifest!==packageManifestSha256,'scope or unchanged build');
}

// This is a cooperative independent-review channel, like release admission. The caller must
// obtain the expected digest separately from the configured reviewer, never from this file.
export function inspectFailure(config,journal,approvalHash,writerNonce,successor){
  const {stateDirectory:state,bridge,reviewDirectory,reviewer}=config;
  requireProof(journal?.status==='pending'&&journal.phase==='discovered'&&journal.generation===3&&
    journal.plan===null&&uuid(journal.nonce)&&!Object.hasOwn(journal,'snapshotAttempted')&&
    !Object.hasOwn(journal,'recovery')&&!Object.hasOwn(journal,'predecessor'),'initial journal');
  const nonce=journal.nonce, dir=join(state,'attempts',nonce);
  const record=join(state,'recovery-'+nonce+'.json');
  if(successor){
    const receipt=proofRecord(successor,record,writerNonce,approvalHash);
    requireProof(receipt.predecessor.nonce===nonce&&receipt.nonce!==nonce,'original identity');
  }else requireProof(!stopRequested(record),'consumed or torn recovery');
  const files=['0000-discover.json','0001-failure.json','journal-000001.json','journal-000002.json','journal-000003.json'];
  const attempts=successor?[nonce,successor.nonce]:[nonce];
  requireProof(equal(readdirSync(dir).sort(),files)&&equal(readdirSync(join(state,'attempts')).sort(),attempts.sort()),'attempt inventory or already consumed');
  const approvalFile=join(reviewDirectory,nonce+'.preflight.json');
  const a=JSON.parse(read(approvalFile,approvalHash));
  requireProof(a.decision==='RECOVER_PREFLIGHT'&&a.independent===true&&a.reviewer===reviewer&&
    typeof reviewer==='string'&&reviewer.trim()&&reviewer!==config.operator&&a.receipt?.trim()&&
    a.nonce===nonce&&uuid(a.job)&&Number.isSafeInteger(a.expires)&&a.expires>Date.now()&&
    a.configHash===hash(JSON.stringify(config))&&a.noClick===true&&a.terminal===true&&
    a.noDependents===true&&a.noScheduler===true&&a.baselineCurrent===true,'independent approval');
  const bound=(key,file)=>{
    requireProof(resolve(a.proofs[key].path)===file,'proof path '+key);
    return read(file,a.proofs[key].sha256);
  };
  const json=(key,file)=>JSON.parse(bound(key,file));
  for(const key of ['source','custody','baseline']){
    const proof=a.proofs[key];
    requireProof(read(proof.path,proof.sha256).length>0,key);
  }
  const pointer=join(state,'journal.json');
  requireProof(a.proofs.journal.path===pointer,'original journal location');
  const original=successor?read(join(dir,files[4]),a.proofs.journal.sha256):bound('journal',pointer);
  if(successor){
    const bytes=Buffer.from(JSON.stringify(successor,null,2)+'\n');
    read(pointer,hash(bytes));
    read(join(state,'attempts',successor.nonce,'journal-000002.json'),hash(bytes));
  }
  requireProof(equal(JSON.parse(original),journal)&&equal(json('config',a.proofs.config.path),journal.scope),'original config');
  sameScope(journal.scope,config);
  const manifest=JSON.parse(read(config.packageManifest,config.packageManifestSha256));
  const binding=JSON.parse(read(join(bridge,'binding.json'),manifest.assets.find(x=>x.path==='binding.json')?.sha256));
  requireProof(binding.buildId===config.publisherBuildId&&binding.stateDirectory===state&&
    binding.stopPath===join(state,'STOP')&&binding.reviewer===reviewer&&
    binding.task===config.setupUrl&&binding.sourceConfig===config.sourceConfig,'installed scope');
  const installer=json('installer',resolve(config.toolReviewFile));
  requireProof(installer.decision==='ACCEPT'&&installer.independent===true&&installer.reviewer===reviewer&&
    installer.schedule===false&&digest(installer.planDigest)&&installer.receipt?.trim()&&
    installer.revision===a.revision&&installer.tree===a.tree,'installation review');
  const [discovery,failure,first,second,third]=files.map(file=>json(file,join(dir,file)));
  const received=json('failedReview',a.proofs.failedReview.path);
  requireProof(received.decision==='RECEIVED_FAILED_OCCURRENCE'&&received.independent===true&&
    received.reviewer===reviewer&&received.revision===discovery.revision&&received.nonce===nonce&&
    received.job===a.job&&received.files.length===11,'independent failed occurrence');
  const leaves=['journal','config','result','admission.json','spent',...files,'consumed'];
  for(const name of leaves)requireProof(received.files.some(item=>
    resolve(item.path)===a.proofs[name].path&&item.sha256===a.proofs[name].sha256),'receipt mismatch '+name);
  read(resolve(received.archive.path),received.archive.sha256);
  requireProof(original.equals(read(join(dir,files[4]),a.proofs.journal.sha256))&&equal(third,journal),'generation 3');
  const {updatedAt,generation,status,events,failure:reason,...common}=journal;
  requireProof(equal(Object.keys(common).sort(),['createdAt','nonce','phase','plan','schemaVersion','scope'])&&
    journal.schemaVersion===1&&events.length===2&&equal(failure,reason)&&equal(failure,{
      name:'Error',message:'Browser operation pending: '+message,code:'adapter-failed',phase:'discovered',adapterUncertain:true
    }),'failure class');
  for(const [i,item] of [first,second].entries()){
    requireProof(equal(item,{...common,status:'running',generation:i+1,events:events.slice(0,i),updatedAt:item.updatedAt}),'generation history');
    requireProof(equal(events[i],{name:['discover','failure'][i],path:join(dir,files[i]),sha256:a.proofs[files[i]].sha256}),'event history');
  }

  const job=a.job;
  requireProof(/^consumed-\d+-\d+\.json$/.test(a.consumed)&&typeof a.consumed==='string','consumed path');
  const request=json('consumed',join(bridge,a.consumed));
  const native=suffix=>json(suffix,join(bridge,job+'.'+suffix));
  const admission=native('admission.json'), revoked=native('revoked.json'),result=native('result');
  const spent=bound('spent',join(bridge,job+'.spent')).toString();
  requireProof(equal(result,{type:'result',id:job,ok:false,pending:true,error:message})&&
    revoked.id===job&&revoked.operation==='inspect'&&revoked.reason===failure.message&&
    request.operation==='inspect'&&request.id===job&&request.plan.task===config.setupUrl&&
    request.plan.previousHash===config.previousStartHash&&request.plan.settingsHash===config.settingsHash&&
    request.plan.hash===discovery.startHash&&request.plan.expiry===request.expiry&&
    admission.id===job&&admission.decision==='GO'&&admission.expires===request.expiry&&
    Number.isSafeInteger(request.expiry)&&request.expiry<Date.now()&&spent===hash(JSON.stringify(request))&&
    spent===admission.planSha256,'native job identity or outstanding authorization');
  requireProof(admission.stateDirectory===state&&admission.stopPath===join(state,'STOP')&&
    admission.setupUrl===config.setupUrl&&admission.sourceConfig===config.sourceConfig&&
    admission.buildId===journal.scope.publisherBuildId&&admission.packageManifestSha256===journal.scope.packageManifestSha256&&
    admission.ownerLock.path===join(state,'writer.lock')&&uuid(admission.ownerLock.nonce)&&
    admission.ownerLock.nonce!==writerNonce&&Number.isSafeInteger(admission.ownerLock.pid)&&admission.ownerLock.pid>0&&
    admission.reviewSha256===discovery.reviewSha256&&admission.revision===discovery.revision&&
    admission.tree===discovery.tree&&request.plan.revision===discovery.revision&&request.plan.tree===discovery.tree&&
    discovery.previousStartHash===config.previousStartHash&&discovery.revision!==a.revision,'old admission');
  read(admission.reviewFile,discovery.reviewSha256);
  try{process.kill(admission.ownerLock.pid,0);throw Error('old owner still present');}
  catch(error){if(error.code!=='ESRCH')throw error;}
  requireProof(!readdirSync(bridge).some(n=>/^(job\.json|.*\.pending|.*\.admission\.json)$/i.test(n)&&n!==job+'.admission.json')&&
    !stopRequested(join(state,'STOP')),'queue, STOP or competing admission');
  return {record,approval:a,approvalHash,approvalFile,predecessor:{nonce,generation:3,path:join(dir,files[4]),sha256:hash(original)}};
}

export function checkSuccessor(proof,discovery){
  const a=proof.approval;
  requireProof(a.expires>Date.now()&&a.revision===discovery.revision&&a.tree===discovery.tree&&
    a.startHash===discovery.startHash&&a.reviewSha256===discovery.reviewSha256&&
    discovery.review.reviewer===a.reviewer,'fresh release identity');
}

function proofRecord(successor,record,writer,approvalHash){
  requireProof(successor.recovery.path===record&&uuid(successor.nonce)&&successor.generation===2&&
    successor.status==='running'&&successor.phase==='discovered'&&successor.plan===null,'first inspection');
  const receipt=JSON.parse(read(record,successor.recovery.sha256));
  requireProof(receipt.writer===writer&&receipt.nonce===successor.nonce&&receipt.approvalHash===approvalHash&&
    equal(receipt.predecessor,successor.predecessor),'recovery linkage');
  return receipt;
}
