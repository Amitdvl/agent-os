import {readFileSync,writeFileSync,renameSync,lstatSync,existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {join,dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {enrolledStopPath,stopRequested} from './stop-policy.mjs';
import {validateRetirement} from './retirement.mjs';

const home=fileURLToPath(new URL('.',import.meta.url));
const read=path=>{
  let current=resolve(path),leaf=true;
  while(true){
    const info=lstatSync(current);
    if(info.isSymbolicLink()||(leaf?(!info.isFile()||info.size>2_097_152):!info.isDirectory()))throw Error('file');
    const parent=dirname(current);if(parent===current)break;current=parent;leaf=false;
  }
  return readFileSync(path);
};
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const binding=JSON.parse(read(join(home,'binding.json')));
const stopPath=enrolledStopPath(binding,binding);
if(process.argv[2]!==binding.origin||!/^[a-f0-9]{64}$/.test(binding.buildId??''))process.exit(2);
const operations=new Set(['inspect','probe','apply-start','publish','verify-fresh','read-primary','retire-fresh']);
let input=Buffer.alloc(0),ready=false,current=null,lastHeartbeat=0;

// Recheck the installed copies and the independently pinned manifest at every phase.
function assetsIntact(expectedHash){
  try{
    const bytes=read(join(home,'assets.json')),manifest=JSON.parse(bytes);
    if(expectedHash&&hash(bytes)!==expectedHash)return false;
    if(manifest.schemaVersion!==1||manifest.buildId!==binding.buildId||!Array.isArray(manifest.assets))return false;
    const paths=manifest.assets.map(entry=>entry.path);
    const expected=['native.mjs','stop-policy.mjs','retirement.mjs','binding.json','extension/manifest.json','extension/target.js',
      'extension/browser-worker.js','extension/browser-content.js','extension/setup.js','extension/primary.js',
      ...(paths.includes('tunnel.json')?['tunnel-proxy.mjs','tunnel.json','setup.ssh']:[])].sort();
    if(JSON.stringify([...paths].sort())!==JSON.stringify(expected))return false;
    return manifest.assets.every(entry=>/^[a-f0-9]{64}$/.test(entry.sha256??'')&&hash(read(join(home,entry.path)))===entry.sha256);
  }catch{return false;}
}

// Native messaging uses framed stdout exclusively. Evidence stays in the private bridge.
function send(value){
  const bytes=Buffer.from(JSON.stringify(value)),header=Buffer.alloc(4);
  if(bytes.length>2_097_152)throw Error('message');
  header.writeUInt32LE(bytes.length);
  process.stdout.write(Buffer.concat([header,bytes]));
}

// Each phase rechecks the independently admitted job and immediate revocation state.
function permitted(job){
  try{
    if(enrolledStopPath(binding,binding)!==stopPath||stopRequested(stopPath))return false;
    try{lstatSync(join(home,job.id+'.revoked.json'));return false;}catch(error){if(error.code!=='ENOENT')return false;}
    const admissionBytes=read(join(home,job.id+'.admission.json'));
    const a=JSON.parse(admissionBytes);
    if(a.stopPath!==stopPath||a.stateDirectory!==binding.stateDirectory||
      a.ownerLock?.path!==join(binding.stateDirectory,'writer.lock')||!Number.isSafeInteger(a.ownerLock.pid)||a.ownerLock.pid<=0)return false;
    const ownerBytes=read(a.ownerLock.path),owner=JSON.parse(ownerBytes);
    if(hash(ownerBytes)!==a.ownerLock.sha256||owner.nonce!==a.ownerLock.nonce||owner.pid!==a.ownerLock.pid)return false;
    process.kill(owner.pid,0);
    if(a.buildId!==binding.buildId||!/^[a-f0-9]{64}$/.test(a.packageManifestSha256??'')||
      !assetsIntact(a.packageManifestSha256))return false;
    const review=read(a.reviewFile);
    const accepted=JSON.parse(review);
    if(job.operation==='retire-fresh')validateRetirement(job.plan.retirement,{stateDirectory:binding.stateDirectory,
      setupUrl:binding.task,sourceConfig:binding.sourceConfig,buildId:binding.buildId,
      revision:job.plan.revision,tree:job.plan.tree,attemptNonce:job.plan.attemptNonce});
    return a.decision==='GO'&&a.id===job.id&&a.expires>=job.expiry&&job.expiry>Date.now()&&
      a.setupUrl===binding.task&&a.revision===job.plan.revision&&
      a.sourceConfig===binding.sourceConfig&&
      a.planSha256===hash(Buffer.from(JSON.stringify(job)))&&
      hash(review)===a.reviewSha256&&accepted.decision==='ACCEPT'&&
      accepted.independent===true&&accepted.reviewer===binding.reviewer&&
      /^[a-f0-9]{40}$/.test(job.plan.revision??'')&&/^[a-f0-9]{40}$/.test(job.plan.tree??'')&&
      accepted.revision===job.plan.revision&&accepted.tree===job.plan.tree&&
      accepted.tree===a.tree&&typeof accepted.receipt==='string'&&!!accepted.receipt;
  }catch{return false;}
}

// Atomically consume one request so a disconnected browser cannot cause a duplicate save.
function tick(){
  if(ready&&!assetsIntact())process.exit(3);
  if(ready&&Date.now()-lastHeartbeat>10000){
    lastHeartbeat=Date.now();
    writeFileSync(join(home,'status.json'),JSON.stringify({protocol:6,status:'ready',buildId:binding.buildId,
      at:new Date().toISOString(),busy:current?.id??null}));
  }
  if(!ready||current)return;
  const from=join(home,'job.json'),to=join(home,'consumed-'+process.pid+'-'+Date.now()+'.json');
  try{renameSync(from,to);}catch(e){if(e.code==='ENOENT')return;throw e;}
  const job=JSON.parse(read(to));
  if(!/^[a-f0-9-]{36}$/.test(job.id)||!operations.has(job.operation)||
    !Number.isSafeInteger(job.expiry)||job.expiry>Date.now()+1_800_000||
    !job.plan||job.plan.task!==binding.task||!permitted(job)){
    if(/^[a-f0-9-]{36}$/.test(job.id??''))writeFileSync(join(home,job.id+'.result'),
      JSON.stringify({type:'result',id:job.id,ok:false,pending:true,error:'admission'}),{flag:'wx'});
    return;
  }
  writeFileSync(join(home,job.id+'.spent'),hash(Buffer.from(JSON.stringify(job))),{flag:'wx'});
  current=job;
  send(job);
}

// Only the extension bound by the native host origin can deliver phase or result packets.
function accept(message){
  if(!ready){
    if(message.type!=='hello'||message.url!==binding.task||message.protocol!==6||
      message.buildId!==binding.buildId||!assetsIntact())process.exit(3);
    ready=true;
    writeFileSync(join(home,'status.json'),JSON.stringify({protocol:6,status:'ready',buildId:binding.buildId,at:new Date().toISOString()}));
    tick();return;
  }
  if(!current||message.id!==current.id)process.exit(3);
  if(message.type==='authorize'){
    if(typeof message.requestId!=='string'||typeof message.phase!=='string'||message.phase.length>80)process.exit(3);
    send({type:'authorization',id:message.id,requestId:message.requestId,phase:message.phase,
      allowed:permitted(current)});
    return;
  }
  if(message.type!=='result'||typeof message.ok!=='boolean')process.exit(3);
  writeFileSync(join(home,current.id+'.result'),JSON.stringify(message),{flag:'wx',mode:0o600,flush:true});
  current=null;
  tick();
}

process.stdin.on('data',chunk=>{
  input=Buffer.concat([input,chunk]);
  while(input.length>=4){
    const size=input.readUInt32LE();
    if(!size||size>2_097_152)process.exit(4);
    if(input.length<size+4)return;
    const message=JSON.parse(input.subarray(4,size+4));
    input=input.subarray(size+4);
    accept(message);
  }
});
setInterval(tick,1500).unref();
process.stdin.on('end',()=>process.exit(0));
