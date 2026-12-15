import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {createHash,webcrypto} from 'node:crypto';

const program=readFileSync(new URL('./extension/task.js',import.meta.url),'utf8');
const hash=createHash('sha256').update('example').digest('hex');
async function exercise(label,{changed=false,publish=false,disabled=false,dirty=false,title='agent-os',deny=false}={}) {
  const task='https://example.invalid/task';
  let receive,result,clicks=0,open=false;
  const element=(text,extra={})=>({innerText:text,textContent:text,getClientRects:()=>[{}],
    getAttribute:name=>name==='aria-label'?text:null,...extra});
  const editor=element('Start skill',{children:[{textContent:'example'},{textContent:''}]});
  const cancel=element('Cancel',{click(){open=false;}});
  const dialog=element('Start skill',{querySelectorAll(selector){
    if(selector==='button')return [cancel];
    return selector.startsWith('[role=textbox]')?[editor]:[];
  }});
  Object.defineProperty(dialog,'isConnected',{get:()=>open});
  const scope=element('Cloud environment',{contains:()=>true,querySelectorAll:()=>[repo]});
  const repo=element('Remove Amitdvl/agent-os',{parentElement:scope});
  const skill=element('Start skill',{click(){open=true;}});
  const update=element('Update environment',{disabled,title,click(){clicks++;}});
  const bar={children:[{},{}],firstElementChild:element(label),lastElementChild:{contains:()=>true},
    querySelectorAll:()=>clicks?[]:[update]};
  const apply=element('Apply to this chat',{disabled:!dirty,parentElement:{parentElement:bar},closest:()=>scope});
  const document={addEventListener(){},querySelectorAll(selector){
    if(selector==='button')return [repo,skill,apply,update];
    if(selector==='[role=dialog]')return open?[dialog]:[];
    if(selector==='[role=status]'&&clicks)return [element('Updated agent-os for future chats')];
    return [];
  }};
  const phases=[];
  const discard=element('Discard edits');
  const save=element('Save',{click(){open=false;apply.disabled=false;bar.firstElementChild.innerText='1 change';}});
  const query=dialog.querySelectorAll;
  dialog.querySelectorAll=selector=>selector==='button'?[cancel,save]:query(selector);
  bar.querySelectorAll=()=>apply.disabled?(clicks?[]:[update]):[discard,apply];
  apply.click=()=>{apply.disabled=true;bar.firstElementChild.innerText='No pending edits';};
  editor.getRootNode=()=>({activeElement:editor,getSelection:()=>({rangeCount:1,selectAllChildren(){},getRangeAt:()=>({commonAncestorContainer:editor})})});
  editor.focus=()=>{};
  editor.contains=e=>e===editor;
  document.execCommand=(_cmd,_ui,value)=>{editor.children[0].textContent=value.trim();return true;};
  const port={onMessage:{addListener(fn){receive=fn;}},onDisconnect:{addListener(){}},postMessage(m){
    if(m.type==='authorize')phases.push(m.phase);
    if(m.type==='authorize')queueMicrotask(()=>receive({...m,type:'permission',ok:!deny}));
    else if(m.type!=='ready')result=m;
  }};
  runInNewContext(program,{document,task,location:{href:task},getComputedStyle:()=>({visibility:'visible'}),
    chrome:{runtime:{id:'test',connect:()=>port}},crypto:webcrypto,TextEncoder,setInterval(){},setTimeout,clearTimeout});
  await receive({type:publish?'publish':'inspect',expiry:Date.now()+320000,private:true,repository:'Amitdvl/agent-os',
    branch:'main',id:'job',previousHash:hash,text:'updated',hash:changed?createHash('sha256').update('updated').digest('hex'):hash});
  return {result,clicks,open,phases};
}
test('changed Start must traverse exactly one save and apply before publishing',async()=>{
  const outcome=await exercise('Started from agent-os',{publish:true,changed:true});
  assert.equal(outcome.result.published,true);
  assert.deepEqual(outcome.phases,['edit','save','apply','update']);
  assert.equal(outcome.clicks,1);
});

for(const label of ['No pending edits','Started from agent-os']) {
  test('readiness and single publication from '+label,async()=>{
    const read=await exercise(label);
    assert.equal(read.result.ready,true);
    assert.equal(read.result.hash,hash);
    assert.equal(read.clicks,0);
    const saved=await exercise(label,{publish:true});
    assert.equal(saved.result.published,true);
    assert.equal(saved.clicks,1);
    assert.equal(saved.open,false);
  });
}
test('reject edits, wrong label, disabled control, wrong target and revoked clearance',async()=>{
  for(const options of [{label:'1 change'},{label:'Started from agent-os extra'},{dirty:true},{disabled:true},{title:'other'},{deny:true}]){
    const label=options.label??'Started from agent-os';
    if(!options.deny)assert.equal((await exercise(label,options)).result.ready,false);
    const held=await exercise(label,{...options,publish:true});
    assert.equal(held.clicks,0);
    assert.equal(held.result.type,'unavailable');
  }
});
