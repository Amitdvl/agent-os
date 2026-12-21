import {readFileSync,lstatSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {dirname,isAbsolute,resolve} from 'node:path';
import {isDeepStrictEqual} from 'node:util';

const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const uuid=/^[a-f0-9-]{36}$/,digest=/^[a-f0-9]{64}$/;
const requireThat=(condition,message)=>{if(!condition)throw Error('Retirement proof: '+message);};

// Private cleanup authority comes from immutable original evidence, never a new independent GO.
export function readRetirementArtifact(path){
  requireThat(isAbsolute(path??''),'absolute evidence path');let current=resolve(path),leaf=true;
  while(true){
    const stat=lstatSync(current);
    requireThat(!stat.isSymbolicLink()&&(leaf?stat.isFile()&&stat.nlink===1&&stat.size<=16_777_216:stat.isDirectory()),'regular evidence');
    const parent=dirname(current);if(parent===current)break;current=parent;leaf=false;
  }
  return readFileSync(path);
}

// Rehash the accepted journal and original receipts on admission and every close authorization.
export function validateRetirement(ref,context){
  requireThat(digest.test(ref?.ticketSha256??''),'ticket digest');
  const bytes=readRetirementArtifact(ref.ticketPath);requireThat(hash(bytes)===ref.ticketSha256,'ticket changed');
  const ticket=JSON.parse(bytes),o=ticket.ownership;
  requireThat(ticket.schemaVersion===1&&o&&isDeepStrictEqual(o,ref.ownership),'ticket identity');
  requireThat(Number.isSafeInteger(o.tabId)&&o.tabId>=0&&uuid.test(o.workerInstanceId??'')&&
    uuid.test(o.attemptNonce??'')&&uuid.test(o.verificationJobId??'')&&uuid.test(o.primaryJobId??'')&&
    /^[a-f0-9]{32,64}$/.test(o.freshNonce??'')&&o.buildId===context.buildId&&digest.test(o.buildId)&&
    /^https:\/\/chatgpt\.com\/local\/[a-f0-9-]{36}$/.test(o.url??'')&&o.url.endsWith('/'+o.task)&&
    typeof o.turn==='string'&&o.turn.trim()&&o.url!==context.setupUrl,'owned fresh scope');
  requireThat(ticket.sourceConfig===context.sourceConfig&&ticket.revision===context.revision&&ticket.tree===context.tree&&
    ticket.ownership.attemptNonce===context.attemptNonce,'release scope');
  const a=ticket.acceptance;
  requireThat(digest.test(a?.sha256??'')&&dirname(resolve(a.path))===resolve(context.stateDirectory,'attempts',o.attemptNonce)&&
    /^journal-\d{6}\.json$/.test(a.path.split(/[\\/]/).at(-1)),'immutable accepted journal');
  const acceptedBytes=readRetirementArtifact(a.path);requireThat(hash(acceptedBytes)===a.sha256,'acceptance changed');
  const accepted=JSON.parse(acceptedBytes),fresh=accepted.fresh;
  requireThat(accepted.status==='verified'&&accepted.phase==='complete'&&accepted.nonce===o.attemptNonce&&
    accepted.plan?.revision===ticket.revision&&accepted.plan.tree===ticket.tree&&
    accepted.plan.sourceConfig===ticket.sourceConfig&&accepted.publication?.version===ticket.publishedVersion&&
    fresh?.attemptNonce===o.attemptNonce&&fresh.task===o.task&&fresh.sourceConfig===ticket.sourceConfig&&
    fresh.sourceVersion===ticket.publishedVersion&&fresh.latestVersion===ticket.publishedVersion&&
    fresh.revision===ticket.revision&&fresh.pristine===true&&fresh.primary===true&&fresh.clean===true&&
    fresh.connected===true&&fresh.current===true&&Array.isArray(fresh.trials)&&fresh.trials.length===8&&
    fresh.trials.every(arm=>arm.accepted===true&&arm.exitCode===0),'publication not durably accepted');
  requireThat(isDeepStrictEqual(fresh.retirement?.ownership,o)&&
    isDeepStrictEqual(fresh.retirement?.evidence,ticket.evidence)&&Array.isArray(ticket.evidence)&&ticket.evidence.length===6,'original receipt inventory');
  for(const entry of ticket.evidence){
    requireThat(digest.test(entry.sha256??'')&&hash(readRetirementArtifact(entry.path))===entry.sha256,'original receipt changed');
  }
  return ticket;
}
