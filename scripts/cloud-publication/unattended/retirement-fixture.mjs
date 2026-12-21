import {writeFile,mkdir,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';

// Create disposable accepted originals; these are explicit unit doubles, never live authority.
export async function retirementFixture(home){
  const hash=value=>createHash('sha256').update(value).digest('hex');
  const task=randomUUID(),ownership={tabId:99,workerInstanceId:randomUUID(),buildId:'e'.repeat(64),
    attemptNonce:randomUUID(),freshNonce:'a'.repeat(48),verificationJobId:randomUUID(),primaryJobId:randomUUID(),
    url:'https://chatgpt.com/local/'+task,task,turn:'original-turn'};
  const evidence=[];
  for(let index=0;index<6;index++){
    const path=join(home,'original-'+index+'.json'),bytes=JSON.stringify({original:index});
    await writeFile(path,bytes);evidence.push({path,sha256:hash(bytes)});
  }
  const context={stateDirectory:home,sourceConfig:'cfg',buildId:ownership.buildId,revision:'a'.repeat(40),tree:'b'.repeat(40),
    attemptNonce:ownership.attemptNonce,setupUrl:'https://chatgpt.com/local/11111111-1111-1111-1111-111111111111'};
  const accepted={nonce:ownership.attemptNonce,status:'verified',phase:'complete',plan:{revision:context.revision,tree:context.tree,sourceConfig:'cfg'},
    publication:{version:'new-published-version'},fresh:{attemptNonce:ownership.attemptNonce,task,sourceConfig:'cfg',
      sourceVersion:'new-published-version',latestVersion:'new-published-version',revision:context.revision,
      pristine:true,primary:true,clean:true,connected:true,current:true,
      trials:Array.from({length:8},()=>({accepted:true,exitCode:0})),retirement:{ownership,evidence}}};
  const directory=join(home,'attempts',ownership.attemptNonce);await mkdir(directory,{recursive:true});
  const acceptance={path:join(directory,'journal-000040.json')};
  await writeFile(acceptance.path,JSON.stringify(accepted));acceptance.sha256=hash(await readFile(acceptance.path));
  const ticket={schemaVersion:1,ownership,sourceConfig:'cfg',publishedVersion:'new-published-version',revision:context.revision,tree:context.tree,acceptance,evidence};
  const ref={ticketPath:join(home,'retirement-ticket.json'),ownership};
  await writeFile(ref.ticketPath,JSON.stringify(ticket));ref.ticketSha256=hash(await readFile(ref.ticketPath));
  return {ref,ticket,accepted,context};
}
