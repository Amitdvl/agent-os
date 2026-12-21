import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {webcrypto,createHash} from 'node:crypto';
const worker=readFileSync(new URL('./browser-worker.js',import.meta.url),'utf8');
const content=readFileSync(new URL('./browser-content.js',import.meta.url),'utf8');
const task='https://chatgpt.com/local/11111111-1111-1111-1111-111111111111';
const event=()=>{const listeners=[];return {addListener(fn){listeners.push(fn);},fire(...args){return Promise.all(listeners.map(fn=>fn(...args)));}};};
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function router({existing=[],manualTimers=false,hostPermission=true}={}) {
  const channels=[],created=[],timers=[],removedTabs=[],connected=new Map(),currentTabs=new Map(existing.map(tab=>[tab.id,{...tab}]));let nextTabId=99;
  // Observe the actual worker registries without adding production debug interfaces.
  const workerMaps=[],workerSets=[];
  class ObservedMap extends Map{constructor(...args){super(...args);workerMaps.push(this);}}
  class ObservedSet extends Set{constructor(...args){super(...args);workerSets.push(this);}}
  const makeNative=()=>({onMessage:event(),onDisconnect:event(),messages:[],postMessage(m){this.messages.push(m);}});
  const updates=event(),removed=event();
  const chrome={runtime:{id:'extension',onConnect:event(),connectNative:()=>{const native=makeNative();channels.push(native);return native;}},tabs:{
    onActivated:event(),onMoved:event(),onDetached:event(),onAttached:event(),onHighlighted:event(),
    onRemoved:{addListener:removed.addListener,fire(id){currentTabs.delete(id);return removed.fire(id);}},
    onUpdated:{addListener:updates.addListener,fire(id,change){currentTabs.set(id,{id,...currentTabs.get(id),...change});return updates.fire(id,change);}},
    async get(id){const tab=currentTabs.get(id);if(!tab)throw Error('tab missing');return {...tab};},
    async query(query){assert.equal(query.url,task);return existing;},
    async create(options){const id=nextTabId++;created.push(options);currentTabs.set(id,{id,url:options.url,status:'complete',active:false,highlighted:false,groupId:-1});return {id};},
    async remove(id){removedTabs.push(id);currentTabs.delete(id);await connected.get(id)?.onDisconnect.fire();await chrome.tabs.onRemoved.fire(id);}}};
  chrome.permissions={async contains(){return hostPermission;}};
  runInNewContext(worker,{task,publisherBuildId:'e'.repeat(64),importScripts(){},chrome,crypto:webcrypto,Map:ObservedMap,Set:ObservedSet,TextEncoder,Date,setTimeout:(fn,ms)=>{if(manualTimers){const timer={fn,ms};timers.push(timer);return timer;}return setTimeout(fn,ms).unref();},clearTimeout});
  const connect=(id,url=task,extra={})=>{
    const p={name:'agent-os-unattended:'+'e'.repeat(64),sender:{id:'extension',frameId:0,url,tab:{id,url},...extra},onDisconnect:event(),onMessage:event(),messages:[],postMessage(m){this.messages.push(m);},disconnect(){this.disconnected=true;}};
    if(!currentTabs.has(id))currentTabs.set(id,{id,url,status:'complete'});
    connected.set(id,p);chrome.runtime.onConnect.fire(p);return p;
  };
  const request=(id,operation='probe')=>channels.at(-1).onMessage.fire({id,operation,plan:{task},expiry:Date.now()+10000});
  return {get native(){return channels.at(-1);},chrome,connect,request,created,timers,channels,currentTabs,removedTabs,
    ownershipCounts:()=>({ports:workerMaps[0].size,fresh:workerMaps[1].size,owned:workerSets[0].size})};
}
test('router rejects other tasks and subframes before assignment',()=>{
 const r=router();
 assert.equal(r.connect(2,'https://chatgpt.com/local/22222222-2222-2222-2222-222222222222').disconnected,true);
 assert.equal(r.connect(3,task,{frameId:1}).disconnected,true);
 const p=r.connect(1);assert.equal(p.messages[0].role,'setup');
 assert.equal(r.native.messages[0].url,task);
 assert.equal(r.native.messages[0].buildId,'e'.repeat(64));
});

test('already injected old content ports are rejected before any assignment',()=>{
 const r=router();
 for(const name of ['agent-os-unattended','agent-os-unattended:'+'f'.repeat(64)]){
   const port={name,sender:{id:'extension',frameId:0,url:task,tab:{id:7,url:task}},messages:[],
     postMessage(m){this.messages.push(m);},disconnect(){this.disconnected=true;}};
   r.chrome.runtime.onConnect.fire(port);
   assert.equal(port.disconnected,true);assert.equal(port.messages.length,0);
 }
});

test('primary setup reads require a unique current setup tab and preserve its supported local query',async()=>{
 const r=router(),setup=r.connect(1);
 await r.native.onMessage.fire({id:'read-setup',operation:'read-primary',plan:{task,readTaskUrl:task},expiry:Date.now()+10000});
 assert.equal(setup.messages.at(-1).operation,'read-primary');assert.equal(r.created.length,0);
 await setup.onMessage.fire({type:'result',id:'read-setup',ok:true,result:{primary:true}});
 await r.native.onMessage.fire({id:'foreign',operation:'read-primary',plan:{task,readTaskUrl:task.replace('11111111','22222222')},expiry:Date.now()+10000});
 assert.match(r.native.messages.at(-1).error,/primary read target/);assert.equal(r.created.length,0);
 r.connect(2);
 await r.native.onMessage.fire({id:'ambiguous',operation:'read-primary',plan:{task,readTaskUrl:task},expiry:Date.now()+10000});
 assert.match(r.native.messages.at(-1).error,/primary read target/);assert.equal(r.created.length,0);
 const queried=router(),queryPort=queried.connect(1,task+'?hostId=local');
 await queried.native.onMessage.fire({id:'canonical',operation:'read-primary',plan:{task,readTaskUrl:task},expiry:Date.now()+10000});
 assert.equal(queryPort.messages.at(-1).operation,'read-primary');assert.equal(queryPort.sender.url,task+'?hostId=local');
 await queryPort.onMessage.fire({type:'result',id:'canonical',ok:true,result:{primary:true}});
 await queried.native.onMessage.fire({id:'nonexact',operation:'read-primary',plan:{task,readTaskUrl:task+'?hostId=local'},expiry:Date.now()+10000});
 assert.match(queried.native.messages.at(-1).error,/primary read target/);
});

// Keep sender.url immutable while a real owned root port follows SPA transitions.
async function completedFreshRouter(resultChange={}){
 const r=router();await r.request('fresh-task','verify-fresh');const port=r.connect(99,'https://chatgpt.com/');
 await port.onMessage.fire({type:'authorize',id:'fresh-task',requestId:'fresh-send',phase:'send-verification'});
 await r.native.onMessage.fire({type:'authorization',id:'fresh-task',requestId:'fresh-send',phase:'send-verification',allowed:true});
 const taskId='22222222-2222-2222-2222-222222222222',url='https://chatgpt.com/local/'+taskId,turn='fresh-turn';
 await r.chrome.tabs.onUpdated.fire(99,{url:'https://chatgpt.com/local/client-new-thread:'+taskId});
 await r.chrome.tabs.onUpdated.fire(99,{url});
 await port.onMessage.fire({type:'result',id:'fresh-task',ok:true,result:{taskUrl:url,task:taskId,turn,...resultChange}});
 const read=(id,change={})=>r.native.onMessage.fire({id,operation:'read-primary',
   plan:{task,readTaskUrl:url,primaryTaskId:taskId,primaryTurnId:turn,...change},expiry:Date.now()+10000});
 return {r,port,url,taskId,turn,read};
}

test('fresh SPA provenance survives result on the same root port and gates the subsequent primary read',async()=>{
 const {r,port,url,read}=await completedFreshRouter();
 assert.equal(r.native.messages.at(-1).ok,true);assert.equal(port.sender.url,'https://chatgpt.com/');
 assert.equal(port.sender.tab.url,'https://chatgpt.com/');assert.equal((await r.chrome.tabs.get(99)).url,url);
 await read('read-original-primary');
 assert.equal(port.messages.at(-1).operation,'read-primary');assert.equal(port.messages.at(-1).id,'read-original-primary');
 assert.equal(r.created.length,1);assert.equal(port.sender.url,'https://chatgpt.com/');
});

test('fresh primary routing refuses mismatched content task or turn and later foreign navigation',async()=>{
 for(const changed of [{task:'33333333-3333-3333-3333-333333333333'},{taskUrl:task},{turn:''}]){
   const {r,port,read}=await completedFreshRouter(changed);
   assert.equal(r.native.messages.at(-1).pending,true);assert.match(r.native.messages.at(-1).error,/fresh result identity/);
   await read('no-qualified-content-result');
   assert.match(r.native.messages.at(-1).error,/primary read target/);
   assert.equal(port.messages.some(message=>message.operation==='read-primary'),false);
 }
 for(const change of [{primaryTaskId:'33333333-3333-3333-3333-333333333333'},{primaryTurnId:'different-turn'}]){
   const {r,port,read}=await completedFreshRouter();await read('wrong-correlated-identity',change);
   assert.match(r.native.messages.at(-1).error,/primary read target identity/);
   assert.equal(port.messages.some(message=>message.operation==='read-primary'),false);
 }
 const navigated=await completedFreshRouter();
 await navigated.r.chrome.tabs.onUpdated.fire(99,{url:task});await navigated.read('navigated');
 assert.match(navigated.r.native.messages.at(-1).error,/primary read target/);
 assert.equal(navigated.port.messages.some(message=>message.operation==='read-primary'),false);
});

test('current tab lookup rejects unannounced URL drift, disappearance and a replaced persistent port',async()=>{
 for(const state of ['url-drift','missing','disconnected']){
   const {r,port,read}=await completedFreshRouter();
   if(state==='url-drift')r.currentTabs.set(99,{id:99,url:task,status:'complete'});
   if(state==='missing')r.currentTabs.delete(99);
   if(state==='disconnected')await port.onDisconnect.fire();
   await read('live-check-'+state);
   assert.equal(r.native.messages.at(-1).pending,true);
   assert.equal(port.messages.some(message=>message.operation==='read-primary'),false);
   assert.equal(r.created.length,1);
 }
 const setup=router(),port=setup.connect(1);setup.currentTabs.set(1,{id:1,url:'https://chatgpt.com/settings',status:'complete'});
 await setup.native.onMessage.fire({id:'setup-drift',operation:'read-primary',plan:{task,readTaskUrl:task},expiry:Date.now()+10000});
 assert.match(setup.native.messages.at(-1).error,/primary read target changed/);
 assert.equal(port.messages.some(message=>message.operation==='read-primary'),false);
});

test('a port disconnect or navigation during current tab lookup cannot dispatch the pending primary read',async()=>{
 for(const interruption of ['disconnect','navigation']){
   const {r,port,url,read}=await completedFreshRouter();let resolveLookup;
   r.chrome.tabs.get=()=>new Promise(resolve=>{resolveLookup=resolve;});
   const pending=read('lookup-race');assert.equal(typeof resolveLookup,'function');
   if(interruption==='disconnect')await port.onDisconnect.fire();
   else await r.chrome.tabs.onUpdated.fire(99,{url:task});
   resolveLookup({id:99,url,status:'complete'});await pending;
   assert.equal(r.native.messages.at(-1).pending,true);
   assert.equal(port.messages.some(message=>message.operation==='read-primary'),false);
   assert.equal(r.created.length,1);
 }
});

// Complete the real worker's creation, SPA and original-primary identity chain without a browser/model.
async function retirementPage(r=router()){
 const id=webcrypto.randomUUID(),attemptNonce=webcrypto.randomUUID(),freshNonce='a'.repeat(48),expiry=Date.now()+10000;
 await r.native.onMessage.fire({id,operation:'verify-fresh',plan:{task,attemptNonce,nonce:freshNonce},expiry});
 const tabId=98+r.created.length,port=r.connect(tabId,'https://chatgpt.com/');
 await port.onMessage.fire({type:'authorize',id,requestId:'send',phase:'send-verification'});
 await r.native.onMessage.fire({type:'authorization',id,requestId:'send',phase:'send-verification',allowed:true});
 const taskId=webcrypto.randomUUID(),url='https://chatgpt.com/local/'+taskId,turn='completed-'+id;
 await r.chrome.tabs.onUpdated.fire(tabId,{url});
 await port.onMessage.fire({type:'result',id,ok:true,result:{taskUrl:url,task:taskId,turn}});
 const primaryJobId=webcrypto.randomUUID();
 await r.native.onMessage.fire({id:primaryJobId,operation:'read-primary',plan:{task,readTaskUrl:url,primaryTaskId:taskId,primaryTurnId:turn},expiry});
 await port.onMessage.fire({type:'result',id:primaryJobId,ok:true,result:{taskId,turnId:turn,coverage:{complete:true}}});
 const ownership=r.native.messages.at(-1).result.ownership;
 const start=async(change={})=>{
   const retireId=webcrypto.randomUUID();
   await r.native.onMessage.fire({id:retireId,operation:'retire-fresh',expiry,plan:{task,attemptNonce,
     retirement:{ticketPath:'/fixture/accepted-ticket.json',ticketSha256:'b'.repeat(64),ownership:{...ownership,...change}}}});
   return retireId;
 };
 const ready=retireId=>port.onMessage.fire({type:'result',id:retireId,ok:true,result:{ready:true}});
 const close=async()=>{const request=r.native.messages.at(-1);assert.equal(request.phase,'close-fresh-tab');
   await r.native.onMessage.fire({...request,type:'authorization',allowed:true});
   const final=r.native.messages.at(-1);if(final.type==='authorize'){
     assert.equal(final.phase,'remove-fresh-tab');await r.native.onMessage.fire({...final,type:'authorization',allowed:true});
   }};
 return {r,port,ownership,start,ready,close};
}

test('two successful owned fresh lifecycles close once each and retain no extra fresh tabs',async t=>{
 const r=router();
 for(let index=0;index<2;index++){
   const page=await retirementPage(r),id=await page.start();
   assert.equal(page.port.messages.at(-1).operation,'retire-fresh');
   await page.ready(id);await page.close();
   assert.equal(r.native.messages.at(-1).result.status,'closed');
   assert.equal(r.native.messages.at(-1).result.removeCalls,1);assert.equal(r.native.messages.at(-1).result.modelTurns,0);
   assert.equal(r.currentTabs.size,0);assert.equal(r.removedTabs.length,index+1);
   assert.deepEqual(r.ownershipCounts(),{ports:0,fresh:0,owned:0});
 }
 assert.equal(r.created.length,2);
 t.diagnostic(JSON.stringify({created:r.created.length,retired:r.removedTabs.length,retained:r.currentTabs.size,extraModelTurns:0}));
});

test('a stale renderer lookup rejection cannot affect a newer operation after adoption',async()=>{
 const p=await retirementPage(),id=await p.start();let rejectLookup;
 p.r.chrome.tabs.get=()=>new Promise((_resolve,reject)=>{rejectLookup=reject;});
 const old=p.ready(id);assert.equal(typeof rejectLookup,'function');
 await p.port.onMessage.fire({type:'adopted'});assert.equal(p.r.native.messages.at(-1).result.status,'preserved');
 const setup=p.r.connect(7);await p.r.request('new-operation','inspect');
 rejectLookup(Error('old get failed'));await old;
 assert.equal(setup.messages.at(-1).id,'new-operation');
 await setup.onMessage.fire({type:'result',id:'new-operation',ok:true,result:{current:true}});
 assert.equal(p.r.native.messages.at(-1).id,'new-operation');assert.equal(p.r.native.messages.at(-1).ok,true);
 assert.equal(p.r.removedTabs.length,0);
});

test('protected tab-state drift after authorization or before final removal is preserved',async()=>{
 for(const change of [{pinned:true},{audible:true},{pendingUrl:task},{status:'loading'},{groupId:4},{highlighted:true}]){
   const p=await retirementPage(),id=await p.start();await p.ready(id);
   Object.assign(p.r.currentTabs.get(p.ownership.tabId),change);await p.close();
   assert.equal(p.r.native.messages.at(-1).result.status,'preserved');assert.equal(p.r.removedTabs.length,0);
 }
 const p=await retirementPage(),id=await p.start();await p.ready(id);
 const first=p.r.native.messages.at(-1);await p.r.native.onMessage.fire({...first,type:'authorization',allowed:true});
 const final=p.r.native.messages.at(-1);assert.equal(final.phase,'remove-fresh-tab');
 await p.r.chrome.tabs.onUpdated.fire(p.ownership.tabId,{pinned:true});
 await p.r.native.onMessage.fire({...final,type:'authorization',allowed:true});
 assert.equal(p.r.native.messages.at(-1).result.status,'preserved');assert.equal(p.r.removedTabs.length,0);
});

test('retirement preserves adopted, changed, active, disconnected or mismatched owned pages',async()=>{
 for(const mutation of ['activation','input','active-tab','active-renderer','url','port','build','verification-job','primary-job','task','turn','worker','missing-activation-api']){
   const p=await retirementPage(),o=p.ownership,change={};
   if(mutation==='activation')await p.r.chrome.tabs.onActivated.fire({tabId:o.tabId});
   if(mutation==='input')await p.port.onMessage.fire({type:'adopted'});
   if(mutation==='active-tab')p.r.currentTabs.get(o.tabId).active=true;
   if(mutation==='url')p.r.currentTabs.get(o.tabId).url=task;
   if(mutation==='port')await p.port.onDisconnect.fire();
   if(mutation==='missing-activation-api')delete p.r.chrome.tabs.onActivated;
   if(mutation==='build')change.buildId='f'.repeat(64);
   if(mutation==='verification-job')change.verificationJobId=webcrypto.randomUUID();
   if(mutation==='primary-job')change.primaryJobId=webcrypto.randomUUID();
   if(mutation==='task')change.task=webcrypto.randomUUID();
   if(mutation==='turn')change.turn='other-turn';
   if(mutation==='worker')change.workerInstanceId=webcrypto.randomUUID();
   const id=await p.start(change);
   if(mutation==='active-renderer')await p.port.onMessage.fire({type:'result',id,ok:false,error:'active turn'});
   assert.equal(p.r.native.messages.at(-1).result.status,'preserved',mutation);
   assert.equal(p.r.removedTabs.length,0);assert.equal(p.r.currentTabs.size,1);
 }
});

test('creation activation and pin adoption remain latched across idle and authorization gaps',async()=>{
 for(const phase of ['creation-activation','idle-pin','authorization-pin']){
   const r=router();
   if(phase==='creation-activation'){
     const create=r.chrome.tabs.create;
     r.chrome.tabs.create=async options=>{const tab=await create(options);
       await r.chrome.tabs.onActivated.fire({tabId:tab.id});await r.chrome.tabs.onActivated.fire({tabId:7});return tab;};
   }
   const p=await retirementPage(r);
   const pin=async()=>{await r.chrome.tabs.onUpdated.fire(p.ownership.tabId,{pinned:true});await r.chrome.tabs.onUpdated.fire(p.ownership.tabId,{pinned:false});};
   if(phase==='idle-pin')await pin();
   const id=await p.start();
   if(phase==='authorization-pin'){await p.ready(id);await pin();await p.close();}
   assert.equal(r.native.messages.at(-1).result.status,'preserved',phase);assert.equal(r.removedTabs.length,0);
 }
});

test('move, transfer, group and multiselection adoption stay latched across creation, idle and authorization',async()=>{
 for(const phase of ['creation','idle','authorization'])for(const kind of ['move','transfer','group','highlight']){
   const r=router();
   const change=async id=>{
     if(kind==='move'){await r.chrome.tabs.onMoved.fire(id,{fromIndex:2,toIndex:3});await r.chrome.tabs.onMoved.fire(id,{fromIndex:3,toIndex:2});}
     if(kind==='transfer'){await r.chrome.tabs.onDetached.fire(id,{oldWindowId:1});await r.chrome.tabs.onAttached.fire(id,{newWindowId:2});}
     if(kind==='group'){await r.chrome.tabs.onUpdated.fire(id,{groupId:4});await r.chrome.tabs.onUpdated.fire(id,{groupId:-1});}
     if(kind==='highlight'){await r.chrome.tabs.onHighlighted.fire({tabIds:[id,7]});await r.chrome.tabs.onHighlighted.fire({tabIds:[7]});}
   };
   if(phase==='creation'){const create=r.chrome.tabs.create;r.chrome.tabs.create=async options=>{const tab=await create(options);await change(tab.id);return tab;};}
   const p=await retirementPage(r);if(phase==='idle')await change(p.ownership.tabId);
   const id=await p.start();
   if(phase==='authorization'){await p.ready(id);await change(p.ownership.tabId);if(r.native.messages.at(-1).type==='authorize')await p.close();}
   assert.equal(r.native.messages.at(-1).result.status,'preserved',phase+'/'+kind);assert.equal(r.removedTabs.length,0);
 }
});

test('late user activity or revoked authorization prevents the one close',async()=>{
 for(const mutation of ['input','activation','denied']){
   const p=await retirementPage(),id=await p.start();await p.ready(id);
   const request=p.r.native.messages.at(-1);
   if(mutation==='input')await p.port.onMessage.fire({type:'adopted'});
   if(mutation==='activation')await p.r.chrome.tabs.onActivated.fire({tabId:p.ownership.tabId});
   await p.r.native.onMessage.fire({...request,type:'authorization',allowed:mutation!=='denied'});
   assert.equal(p.r.native.messages.at(-1).result.status,'preserved');assert.equal(p.r.removedTabs.length,0);
 }
});

test('an uncertain close acknowledgement is retained and never automatically replayed',async()=>{
 for(const outcome of ['error-after-close','no-removed-event']){
   const p=await retirementPage(),original=p.r.chrome.tabs.remove;
   p.r.chrome.tabs.remove=outcome==='error-after-close'?async id=>{await original(id);throw Error('lost close acknowledgement');}:
     async id=>{p.r.removedTabs.push(id);};
   const id=await p.start();await p.ready(id);await p.close();
   assert.equal(p.r.native.messages.at(-1).result.status,'pending');assert.equal(p.r.removedTabs.length,1);
   await p.start();assert.equal(p.r.native.messages.at(-1).result.status,'preserved');assert.equal(p.r.removedTabs.length,1);
 }
});

// Exercise the actual renderer cleanup branch with no prompt or tab mutation API.
async function retirementRenderer({input=false,activeTurn=false,draft=false,changedTurn=false,disconnect=false,suggestion=false,unknownWidget=false}={}){
 const listeners=new Map(),messages=[],timers=[],url='https://chatgpt.com/local/22222222-2222-2222-2222-222222222222';
 const elem=(label,extra={})=>({innerText:label,textContent:label,getClientRects:()=>[{}],getAttribute:n=>n==='aria-label'?label:null,...extra});
 const field=elem(suggestion?'Suggested follow-up\nPress Tab to accept':draft?'user draft':'');
 field.querySelector=()=>suggestion&&!unknownWidget?{}:null;
 field.querySelectorAll=()=>suggestion?[{}]:[];
 field.cloneNode=()=>({textContent:draft?'real editable draft':'',querySelectorAll:()=>[{remove(){}}]});
 const response=elem('',{getAttribute:n=>({'data-response-annotation-conversation':url.split('/').at(-1),'data-response-annotation-turn':changedTurn?'new-turn':'original-turn'})[n]});
 let writes=0;
 const document={addEventListener(name,fn){if(!listeners.has(name))listeners.set(name,new Set());listeners.get(name).add(fn);},
   removeEventListener(name,fn){listeners.get(name)?.delete(fn);},execCommand(){writes++;throw Error('Cleanup must not insert');},
   querySelectorAll(selector){if(selector==='button')return activeTurn?[elem('Stop')]:[];
     if(selector==='[role="textbox"],textarea')return [field];if(selector.startsWith('[data-final-response'))return [response];return [];}};
 const port={onMessage:event(),onDisconnect:event(),postMessage(message){messages.push(message);
   if(message.type==='authorize')queueMicrotask(()=>disconnect?port.onDisconnect.fire():port.onMessage.fire({...message,type:'authorization',allowed:true}));}};
 runInNewContext(content,{publisherBuildId:'e'.repeat(64),chrome:{runtime:{connect:()=>port}},document,location:{href:url},
   getComputedStyle:()=>({visibility:'visible',display:'block'}),TextEncoder,URL,Date,Set,Map,JSON,addEventListener(){},removeEventListener(){},
   setTimeout(fn,ms){const timer=setTimeout(fn,ms).unref();timers.push(timer);return timer;}});
 await port.onMessage.fire({type:'assignment',role:'fresh'});
 if(input)for(const fn of listeners.get('keydown')??[])fn({type:'keydown',isTrusted:true});
 const expiry=Date.now()+10000;
 await port.onMessage.fire({id:'retire',type:'request',operation:'retire-fresh',expiry,plan:{task,expiry,
   retirement:{ownership:{url,task:url.split('/').at(-1),turn:'original-turn',buildId:'e'.repeat(64)}}}});
 timers.forEach(clearTimeout);return {messages,writes};
}

test('actual renderer retirement stays model-free and preserves idle input, draft, active turn and changed evidence',async()=>{
 const quiet=await retirementRenderer();assert.equal(quiet.messages.at(-1).result.ready,true);assert.equal(quiet.writes,0);
 assert.deepEqual(quiet.messages.filter(m=>m.type==='authorize').map(m=>m.phase),['retire-fresh']);
 const ghost=await retirementRenderer({suggestion:true});assert.equal(ghost.messages.at(-1).result.ready,true);assert.equal(ghost.writes,0);
 for(const options of [{input:true},{draft:true},{activeTurn:true},{changedTurn:true},{disconnect:true},{suggestion:true,draft:true},{suggestion:true,unknownWidget:true}]){
   const value=await retirementRenderer(options);assert.equal(value.writes,0);assert.equal(value.messages.at(-1).ok,false);
   assert.equal(value.messages.at(-1).pending,true);
 }
});
test('router binds authorization and results to active owned tab and rejects replay',async()=>{
 const r=router(),p=r.connect(1); await r.request('one');
 await p.onMessage.fire({type:'authorize',id:'one',requestId:'one:1',phase:'send-probe'});
 await r.native.onMessage.fire({type:'authorization',id:'other',requestId:'one:1',phase:'send-probe',allowed:true});
 assert.equal(p.messages.filter(m=>m.type==='authorization').length,0);
 await r.native.onMessage.fire({type:'authorization',id:'one',requestId:'one:1',phase:'send-probe',allowed:true});
 assert.equal(p.messages.at(-1).allowed,true);
 await p.onMessage.fire({type:'result',id:'one',ok:true,result:{rawResponse:'original'}});
 await r.request('one');assert.match(r.native.messages.at(-1).error,/replayed/);
});
test('fresh root tab is assigned only after owned creation; navigation and disconnect become pending',async()=>{
 const r=router();assert.equal(r.connect(98,'https://chatgpt.com/').disconnected,true);
 await r.request('fresh','verify-fresh');const p=r.connect(99,'https://chatgpt.com/');
 assert.equal(p.messages[0].role,'fresh');
 await r.chrome.tabs.onUpdated.fire(99,{url:task});
 await r.chrome.tabs.onUpdated.fire(99,{url:'https://chatgpt.com/settings'});
 assert.equal(r.native.messages.at(-1).pending,true);
 const r2=router(),p2=r2.connect(1);await r2.request('disconnected');await p2.onDisconnect.fire();
 assert.match(r2.native.messages.at(-1).error,/disconnected/);
});
const nonce='a'.repeat(32);

// Drive the actual content script with owned ports and manually advanced timers only.
function reconnectingContent(){
 const ports=[],timers=[],counters={reads:0,inserts:0,sends:0},now=1700000000000;
 const elem=(label,extra={})=>({innerText:label,textContent:label,getClientRects:()=>[{}],
   getAttribute:name=>name==='aria-label'?label:null,...extra});
 const field=elem('',{getAttribute:name=>name==='aria-label'?'Ask for follow-up changes':null,focus(){}});
 const sendButton=elem('Send',{click(){counters.sends++;}});
 const document={addEventListener(){},removeEventListener(){},
   querySelectorAll(selector){
     counters.reads++;
     if(selector==='button')return [sendButton,elem('GPT-6.3 Astra Medium')];
     if(selector==='[role="textbox"],textarea')return [field];
     return [];
   },
   execCommand(_command,_showUI,text){counters.inserts++;field.innerText=text;return true;}};
 const chrome={runtime:{connect(options){
   const port={name:options.name,onMessage:event(),onDisconnect:event(),messages:[],
     postMessage(message){this.messages.push(message);}};
   ports.push(port);return port;
 }}};
 runInNewContext(content,{publisherBuildId:'e'.repeat(64),chrome,document,location:{href:task},
   getComputedStyle:()=>({visibility:'visible',display:'block'}),
   crypto:{subtle:{async digest(algorithm,bytes){assert.equal(algorithm,'SHA-256');return createHash('sha256').update(bytes).digest();}}},
   TextEncoder,URL,Date:{now:()=>now},Set,Map,JSON,addEventListener(){},removeEventListener(){},
   setTimeout(fn,ms){const timer={fn,ms,fired:false};timers.push(timer);return timer;}});
 const request=(port,id)=>{
   const prompt='Return BEGIN_AGENT_OS_'+nonce+' and END_AGENT_OS_'+nonce,expiry=now+60000;
   return port.onMessage.fire({type:'request',id,operation:'probe',expiry,
     plan:{task,expiry,nonce,prompt,promptHash:createHash('sha256').update(prompt).digest('hex')}});
 };
 const assign=port=>port.onMessage.fire({type:'assignment',role:'setup',task});
 const advance=ms=>{
   const timer=timers.find(value=>value.ms===ms&&!value.fired);
   if(!timer)return false;timer.fired=true;timer.fn();return true;
 };
 return {ports,timers,counters,request,assign,advance};
}

test('idle content disconnect clears ownership and requires reassignment on the exact build port',async()=>{
 const f=reconnectingContent(),old=f.ports[0];await f.assign(old);await old.onDisconnect.fire();
 assert.equal(f.timers.length,1);assert.equal(f.timers[0].ms,250);
 await f.request(old,'old-assignment-must-not-survive');
 assert.equal(f.counters.reads,0);assert.equal(old.messages.length,0);
 assert.equal(f.advance(250),true);const current=f.ports[1];
 assert.equal(current.name,'agent-os-unattended:'+'e'.repeat(64));
 await f.request(current,'unassigned-reconnect');
 assert.equal(f.counters.reads,0);assert.equal(current.messages.length,0);
 await f.assign(current);await tick();
 assert.equal(f.counters.reads,0);assert.equal(current.messages.length,0);
 const operation=f.request(current,'explicit-after-reassignment');await tick();
 const authorization=current.messages.find(message=>message.type==='authorize');
 assert.equal(authorization.phase,'send-probe');assert.ok(f.counters.reads>0);
 await current.onMessage.fire({...authorization,type:'authorization',allowed:false});await operation;
 assert.equal(f.counters.inserts,0);assert.equal(f.counters.sends,0);
 assert.match(current.messages.at(-1).error,/authorization denied/);
});

test('content idle ownership retries stop after ten exact-build connections without DOM access',async()=>{
 const f=reconnectingContent();
 for(let attempt=0;attempt<10;attempt++){
   const port=f.ports.at(-1);await f.assign(port);await port.onDisconnect.fire();
   await f.request(port,'disconnected-'+attempt);
   assert.equal(f.counters.reads,0);assert.equal(port.messages.length,0);
   assert.equal(f.advance(250),attempt<9);
 }
 assert.equal(f.ports.length,10);assert.equal(f.timers.length,9);
 assert.equal(f.ports.every(port=>port.name==='agent-os-unattended:'+'e'.repeat(64)),true);
 assert.equal(f.advance(250),false);assert.equal(f.counters.inserts,0);assert.equal(f.counters.sends,0);
});

test('content never reconnects or replays an interrupted active operation before or after send',async()=>{
 for(const afterSend of [false,true]){
   const f=reconnectingContent(),port=f.ports[0];await f.assign(port);
   const operation=f.request(port,'interrupted');await tick();
   const authorization=port.messages.find(message=>message.type==='authorize');
   assert.equal(authorization.phase,'send-probe');
   if(afterSend){await port.onMessage.fire({...authorization,type:'authorization',allowed:true});await tick();}
   assert.equal(f.counters.sends,afterSend?1:0);
   await port.onDisconnect.fire();
   // Wake an already-running response wait after its ownership was revoked.
   if(afterSend)assert.equal(f.advance(150),true);
   await operation;
   assert.equal(f.timers.some(timer=>timer.ms===250),false);assert.equal(f.ports.length,1);
   const results=port.messages.filter(message=>message.type==='result');
   assert.equal(results.length,1);assert.equal(results[0].pending,true);
   assert.match(results[0].error,/assigned connection lost/);
   const reads=f.counters.reads;
   await port.onMessage.fire({...authorization,type:'authorization',allowed:true});
   await f.request(port,'interrupted');
   while(f.advance(30000)){}await tick();
   assert.equal(f.ports.length,1);assert.equal(f.counters.reads,reads);
   assert.equal(f.counters.inserts,afterSend?1:0);assert.equal(f.counters.sends,afterSend?1:0);
   assert.equal(port.messages.filter(message=>message.type==='authorize').length,1);
   assert.equal(port.messages.filter(message=>message.type==='result').length,1);
 }
});

async function probe({assigned=true,deny=false,wrongNonce=false,activity=false,existing=false,activeTurn=false,nonempty=false,wrongHash=false,navigate=false,panel=false,suggestion=false,observedURL=task}={}) {
 const results=[],listeners=new Map();let reads=0,inserts=0,sends=0;
 const elem=(label,extra={})=>({innerText:label,textContent:label,getClientRects:()=>[{}],getAttribute:n=>n==='aria-label'?label:null,...extra});
 const ghostText='Suggested follow-up\nPress Tab to accept';
 const field=elem(nonempty?'user draft':suggestion?ghostText:'',{getAttribute:n=>n==='aria-label'?'Ask for follow-up changes':null,focus(){}});
 field.querySelector=()=>suggestion&&field.innerText===ghostText?{}:null;
 field.querySelectorAll=()=>suggestion?[{}]:[];
 field.cloneNode=()=>({textContent:'',querySelectorAll:()=>[{remove(){}}]});
 const raw='BEGIN_AGENT_OS_'+nonce+'\n'+JSON.stringify({nonce:wrongNonce?'b'.repeat(32):nonce,original:'retained'})+'\nEND_AGENT_OS_'+nonce;
 const inner=elem(raw);
 const response=elem('',{id:'message-1',getAttribute:n=>({'data-response-annotation-conversation':task.split('/').at(-1),'data-response-annotation-turn':'turn-1'})[n],querySelectorAll:()=>[inner]});
 const location={href:observedURL};
 const send=elem('Send',{click(){sends++;if(navigate)location.href='https://chatgpt.com/settings';}});
 const close=elem('Close panel',{click(){panel=false;}});
 const document={addEventListener(n,fn){listeners.set(n,fn);},removeEventListener(n){listeners.delete(n);},
  querySelectorAll(selector){reads++;if(selector==='button')return activeTurn?[send,elem('Stop')]:panel?[close,send]:[send,elem('GPT-6.3 Astra Medium')];if(selector==='[role="tabpanel"][aria-label="Cloud environment"]')return panel?[elem('Cloud environment')]:[];if(selector==='[role="textbox"],textarea')return panel?[]:[field];if(selector.startsWith('[data-final-response'))return (existing||sends)?[response]:[];return [];},
  execCommand(_c,_u,text){inserts++;field.innerText=text;return true;}};
 const port={onMessage:event(),onDisconnect:event(),postMessage(m){
  if(m.type==='authorize')queueMicrotask(()=>{if(activity)listeners.get('keydown')?.({isTrusted:true});void port.onMessage.fire({...m,type:'authorization',allowed:!deny});});
  if(m.type==='result')results.push(m);
 }};
 const timers=[];
 runInNewContext(content,{publisherBuildId:'e'.repeat(64),chrome:{runtime:{connect:()=>port}},document,location,getComputedStyle:()=>({visibility:'visible',display:'block'}),crypto:webcrypto,TextEncoder,URL,Date,Set,Map,JSON,
  addEventListener(){},removeEventListener(){},setTimeout(fn,ms){const timer=setTimeout(fn,Math.min(ms,5));timer.unref();timers.push(timer);return timer;}});
 if(assigned)await port.onMessage.fire({type:'assignment',role:'setup',task});
 const prompt='Return BEGIN_AGENT_OS_'+nonce+' and END_AGENT_OS_'+nonce;
 const promise=port.onMessage.fire({type:'request',id:'probe',operation:'probe',expiry:Date.now()+80,plan:{task,expiry:0,nonce,prompt,promptHash:createHash('sha256').update(prompt).digest('hex')}});
 // Expiry is intentionally bound in one immutable request object below.
 await promise;
 // The first request must fail its envelope, without composer access.
 if(assigned)assert.match(results.pop().error,/expiry/);
 const expiry=Date.now()+80;
 const pending=port.onMessage.fire({type:'request',id:'probe2',operation:'probe',expiry,plan:{task,expiry,nonce,prompt,promptHash:wrongHash?'0'.repeat(64):createHash('sha256').update(prompt).digest('hex')}});
 const keepalive=setTimeout(()=>{},150);await pending;clearTimeout(keepalive);timers.forEach(clearTimeout);
 return {results,reads,inserts,sends,panel};
}
test('unassigned content never reads DOM',async()=>{const r=await probe({assigned:false});assert.equal(r.reads,0);assert.equal(r.inserts,0);});
test('authorized probe returns full original text and task/turn identities',async()=>{
 const r=await probe();assert.equal(r.sends,1);assert.equal(r.results.at(-1).ok,true);
 assert.match(r.results.at(-1).result.rawResponse,/retained/);assert.equal(r.results.at(-1).result.turn,'turn-1');
});
test('setup probe normalizes only the approved local query and retains the exact observed URL',async()=>{
 const observedURL=task+'?hostId=local',r=await probe({observedURL});
 assert.equal(r.results.at(-1).ok,true);assert.equal(r.sends,1);assert.equal(r.inserts,1);
 const result=r.results.at(-1).result;
 assert.equal(result.taskUrl,task);assert.equal(result.observedTaskUrl,observedURL);
 assert.equal(result.task,task.split('/').at(-1));assert.equal(result.turn,'turn-1');
});
test('unsupported setup queries and fragments cannot insert or send any model prompt',async()=>{
 for(const suffix of ['?hostId=foreign','?hostId=local&extra=1','?hostId=local#extra','#extra','?other=1']){
   const r=await probe({observedURL:task+suffix});
   assert.equal(r.results.at(-1).ok,false);assert.match(r.results.at(-1).error,/unsupported setup URL/);
   assert.equal(r.reads,0);assert.equal(r.inserts,0);assert.equal(r.sends,0);
 }
});
test('native denial and trusted activity stop before insertion or send',async()=>{
 for(const args of [{deny:true},{activity:true}]){const r=await probe(args);assert.equal(r.inserts,0);assert.equal(r.sends,0);assert.equal(r.results.at(-1).pending,true);}
});
test('an owned setup panel hiding a narrow composer closes before the single probe send',async()=>{
 const r=await probe({panel:true});assert.equal(r.panel,false);assert.equal(r.sends,1);assert.equal(r.results.at(-1).ok,true);
 const denied=await probe({panel:true,deny:true});assert.equal(denied.panel,true);assert.equal(denied.sends,0);
});
test('an inert empty-editor suggestion is not treated as a user draft',async()=>{
 const r=await probe({suggestion:true});assert.equal(r.sends,1);assert.equal(r.results.at(-1).ok,true);
 const actualDraft=await probe({nonempty:true});assert.equal(actualDraft.sends,0);
});
test('wrong nonce and preexisting assistant result cannot qualify',async()=>{
 for(const args of [{wrongNonce:true},{existing:true}]){const r=await probe(args);assert.equal(r.results.at(-1).ok,false);assert.equal(r.results.at(-1).pending,true);}
});

test('active turns, user drafts and prompt tampering refuse before insertion',async()=>{
 for(const args of [{activeTurn:true},{nonempty:true},{wrongHash:true}]){const r=await probe(args);assert.equal(r.inserts,0);assert.equal(r.sends,0);assert.equal(r.results.at(-1).ok,false);}
});
test('navigation after a single probe send cannot become success',async()=>{
 const r=await probe({navigate:true});assert.equal(r.sends,1);assert.equal(r.results.at(-1).ok,false);assert.match(r.results.at(-1).error,/navigated/);
});
test('oversized requests and native disconnection fail pending without another dispatch',async()=>{
 const r=router(),p=r.connect(1);await r.request('lost');
 await r.native.onDisconnect.fire();assert.equal(r.native.messages.at(-1).pending,true);
 const r2=router(),p2=r2.connect(1);await r2.request('cap');
 await r2.native.onMessage.fire({blob:'x'.repeat(2*1024*1024)});
 assert.equal(r2.native.messages.at(-1).pending,true);assert.equal(p2.messages.filter(m=>m.type==='request').length,1);
});

async function freshRead({wrongStart=false,enabledApply=false,wrongRepo=false,existingModal=false,summaryRoute=false,
 ambiguousSummary=false,ambiguousRegion=false,wrongSummaryEntry=false,extraSummaryEntry=false,denySummary=false,
 foreignSummarySection=false,summaryDialog=null,delayedTransition=false,lateTransition=false}={}) {
 const expiry=Date.now()+1000,results=[],location={href:'https://chatgpt.com/'};
 let sent=false,panelOpen=false,modal=existingModal,cancels=0,menu=false,summaryOpen=false,summaryClicks=0,environmentClicks=0,unrelatedClicks=0,transition=false,transitionReads=0,startClicks=0,startBehindDialog=0,lateQueued=false;
 const uuid='22222222-2222-2222-2222-222222222222',url='https://chatgpt.com/local/'+uuid;
 const elem=(label,extra={})=>({innerText:label,textContent:label,getClientRects:()=>[{}],getAttribute:n=>n==='aria-label'?label:null,...extra});
 const startText='the full\nStart text';
 const field=elem('',{getAttribute:n=>n==='aria-label'?'Do anything':null,focus(){}});
 const editor=elem('Start skill',{children:(wrongStart?'wrong':startText).split('\n').map(textContent=>({textContent}))});
 const cancel=elem('Cancel',{click(){modal=false;cancels++;}});
 const dialog=elem('Start skill',{get isConnected(){return modal;},querySelectorAll(selector){return selector==='button'?[cancel]:selector.includes('textbox')?[editor]:[];}});
 Object.defineProperty(dialog,'isConnected',{get:()=>modal});
 const apply=elem('Apply to this chat',{disabled:!enabledApply});
 const bar={children:[{},{}],firstElementChild:elem('Started from agent-os'),lastElementChild:{contains:el=>el===apply}};
 apply.parentElement={parentElement:{parentElement:bar}};
 const repo=elem(wrongRepo?'Remove other/repo':'Remove Amitdvl/agent-os');
 const start=elem('Start skill',{click(){startClicks++;if(transition)startBehindDialog++;modal=true;}});
 const panel=elem('Cloud environment',{contains:el=>el===bar,querySelectorAll(selector){return selector==='button'?[apply,start,repo]:selector.startsWith('button[aria-label')?[repo]:[];}});
 const open=elem('Open environment panel',{click(){panelOpen=true;}});
 const summaryButton=elem('Summary',{getAttribute:n=>n==='aria-pressed'?String(summaryOpen):n==='aria-label'?'Summary':null,
   click(){summaryOpen=true;summaryClicks++;}});
 const environment=elem('Environment',{getAttribute:n=>n==='aria-expanded'?'true':n==='aria-label'?'Environment':null});
 const environmentEntry=elem(wrongSummaryEntry?'unrelated':'agent-os',{click(){panelOpen=true;environmentClicks++;transition=!!summaryDialog;
   if(delayedTransition){panelOpen=false;transition=false;queueMicrotask(()=>{panelOpen=true;transition=!!summaryDialog;});}}});
 const branchLabel=['zero','zero-sources'].includes(summaryDialog)?'agent-os \u00b7 work +0 -0':['loading','loading-sources'].includes(summaryDialog)?'Loading branch\u2026 +0 -0':
   summaryDialog==='nonzero'?'agent-os \u00b7 work +1 -0':summaryDialog==='foreign-branch'?'other \u00b7 work':'agent-os \u00b7 work';
 const noSources=['no-sources','zero','loading'].includes(summaryDialog);
 const transientButtons=(summaryDialog==='unrelated'?['Unrelated settings']:['Changes',branchLabel,
   ...(noSources?[]:['Sources','Attach files or connect apps','View all']),'Environment','agent-os','Desktop'])
   .map(name=>elem(name,{getAttribute:n=>n==='aria-label'?name:n==='aria-expanded'?(summaryDialog==='collapsed'&&name==='Environment'?'false':'true'):null,
     click(){throw Error('Summary transition modal must not be clicked');}}));
 const transient=elem('',{querySelectorAll:selector=>selector==='button'?transientButtons:[]});
 const unrelated=elem('agent-os',{click(){unrelatedClicks++;}});
 const desktopEntry=elem('Desktop');
 const sectionContent={tagName:'DIV'};
 const environmentHeader={tagName:'HEADER',contains:el=>el===environment,parentElement:null};
 const environmentSection={tagName:'SECTION',getAttribute:n=>n==='role'?(foreignSummarySection?'group':'presentation'):null,
   contains:el=>[sectionContent,environmentHeader,environment,environmentEntry,desktopEntry].includes(el),
   querySelectorAll:selector=>selector==='[data-slot="thread-summary-panel-item-button"]'?[environmentEntry,desktopEntry,...(extraSummaryEntry?[unrelated]:[])]:[]};
 environment.parentElement=environmentHeader;environmentHeader.parentElement=environmentSection;
 for(const item of [environmentEntry,desktopEntry]) {
   item.tagName='BUTTON';item.parentElement=sectionContent;
   item.querySelectorAll=selector=>selector==='[data-slot="thread-summary-panel-item-label"]'?[elem(item.innerText)]:[];
 }
 const summaryPanel=elem('',{querySelectorAll(selector){
   if(selector==='[role="separator"],hr')return [elem('Resize summary panel')];
   if(selector==='button')return [elem('Changes'),elem('Loading branch… +0 -0'),environment,environmentEntry,...(extraSummaryEntry?[unrelated]:[]),desktopEntry];
   return [];
 },contains:el=>el===environmentSection||el===environmentHeader||environmentSection.contains(el)});
 const main=elem('',{querySelectorAll(selector){
   if(selector==='[role="heading"],h1,h2,h3')return summaryOpen?[elem('Summary')]:[];
   if(selector==='aside,[role="complementary"]')return summaryOpen?(ambiguousRegion?[summaryPanel,summaryPanel]:[summaryPanel]):[];
   return [];
 }});
 const locationButton=elem('Location',{click(){menu=true;}});
 const cloud=elem('Cloud agent-os',{focus(){},dispatchEvent(){}});
 const entry=elem('agent-os',{click(){menu=false;}});
 const raw='BEGIN_AGENT_OS_'+nonce+'\n'+JSON.stringify({nonce,kind:'fresh'})+'\nEND_AGENT_OS_'+nonce;
 const response=elem('',{id:'new-response',getAttribute:n=>({'data-response-annotation-conversation':uuid,'data-response-annotation-turn':'fresh-turn'})[n],querySelectorAll:()=>[elem(raw)]});
 const send=elem('Send',{click(){sent=true;location.href='https://chatgpt.com/local/client-new-thread:'+uuid;queueMicrotask(()=>{location.href=url;});}});
 const document={addEventListener(){},removeEventListener(){},execCommand(_c,_u,value){field.innerText=value;return true;},querySelectorAll(selector){
  if(selector==='button')return [send,locationButton,...(summaryRoute?[summaryButton,unrelated,...(ambiguousSummary?[summaryButton]:[])]:[open]),elem('GPT-6.3 Astra Medium')];
  if(selector==='main,[role="main"]')return summaryRoute?[main]:[];
  if(selector==='[role="menuitem"]')return menu?[cloud,entry]:[];
  if(selector==='[role="textbox"],textarea')return [field];
  if(selector==='[role="dialog"]'){
    if(transition&&transitionReads++<2)return summaryDialog==='ambiguous'?[transient,transient]:[transient];
    transition=false;return modal?[dialog]:[];
  }
  if(selector.startsWith('[role="tabpanel"]')){
    if(panelOpen&&lateTransition&&!lateQueued){lateQueued=true;queueMicrotask(()=>{transition=!!summaryDialog;});}
    return panelOpen?[panel]:[];
  }
  if(selector.startsWith('[data-final-response'))return sent?[response]:[];
  return [];
 }};
 const port={onMessage:event(),onDisconnect:event(),postMessage(m){if(m.type==='authorize')queueMicrotask(()=>port.onMessage.fire({...m,type:'authorization',allowed:!(denySummary&&m.phase==='show-fresh-summary')}));if(m.type==='result')results.push(m);}};
 const timers=[];
 runInNewContext(content,{publisherBuildId:'e'.repeat(64),chrome:{runtime:{connect:()=>port}},document,location,getComputedStyle:()=>({visibility:'visible',display:'block'}),crypto:webcrypto,TextEncoder,URL,Date,Set,Map,JSON,MouseEvent:class{},KeyboardEvent:class{},addEventListener(){},removeEventListener(){},setTimeout(fn,ms){const id=setTimeout(fn,Math.min(ms,5));id.unref();timers.push(id);return id;}});
 await port.onMessage.fire({type:'assignment',role:'fresh'});
 const prompt='Return BEGIN_AGENT_OS_'+nonce+' and END_AGENT_OS_'+nonce;
 const pending=port.onMessage.fire({type:'request',id:'fresh-read',operation:'verify-fresh',expiry,plan:{task,expiry,nonce,prompt,promptHash:createHash('sha256').update(prompt).digest('hex'),text:startText,hash:createHash('sha256').update(startText).digest('hex')}});
 const keep=setTimeout(()=>{},1100);await pending;clearTimeout(keep);timers.forEach(clearTimeout);
 return {result:results.at(-1),cancels,sent,modal,summaryClicks,environmentClicks,unrelatedClicks,startClicks,startBehindDialog};
}
test('fresh verification directly reads full restored Start and cancels its own modal',async()=>{
 const r=await freshRead();assert.equal(r.result.ok,true,r.result.error);assert.equal(r.result.result.startText,'the full\nStart text');
 assert.equal(r.result.result.startedFrom,'agent-os');assert.equal(r.result.result.applyDisabled,true);assert.equal(r.cancels,1);
});

test('initially closed Summary opens only its scoped Environment entry and reads full Start',async()=>{
 const r=await freshRead({summaryRoute:true});
 assert.equal(r.result.ok,true,r.result.error);assert.equal(r.summaryClicks,1);assert.equal(r.environmentClicks,1);
 assert.equal(r.unrelatedClicks,0);assert.equal(r.cancels,1);
 assert.equal(r.result.result.task,'22222222-2222-2222-2222-222222222222');
 assert.equal(Object.hasOwn(r.result.result.payload,'task'),false);
});

test('ambiguous or unrelated Summary controls never select an arbitrary agent-os button',async()=>{
 for(const options of [{ambiguousSummary:true},{ambiguousRegion:true},{wrongSummaryEntry:true},{extraSummaryEntry:true},{denySummary:true},{foreignSummarySection:true}]){
   const r=await freshRead({summaryRoute:true,...options});
   assert.equal(r.result.ok,false);assert.equal(r.environmentClicks,0);assert.equal(r.unrelatedClicks,0);assert.equal(r.cancels,0);
 }
});

test('owned matched Summary transition converges without dismissing its dialog',async()=>{
 const r=await freshRead({summaryRoute:true,summaryDialog:'owned'});
 assert.equal(r.result.ok,true,r.result.error);assert.equal(r.cancels,1);assert.equal(r.environmentClicks,1);
});

test('unrelated and ambiguous transition dialogs are rejected without modal actions',async()=>{
 for(const summaryDialog of ['unrelated','ambiguous']) {
   const r=await freshRead({summaryRoute:true,summaryDialog});
   assert.equal(r.result.ok,false);assert.match(r.result.error,/transition dialog/);assert.equal(r.cancels,0);
 }
});
test('finite self-owned no-Sources and zero-change Summary transitions wait without dialog clicks',async()=>{
 // The settled five-button modal is inferred from the directly observed initial
 // no-Sources Summary. Loading is an observed temporary wait-only branch state.
 for(const summaryDialog of ['no-sources','zero','zero-sources','loading','loading-sources']) {
   const r=await freshRead({summaryRoute:true,summaryDialog});
   assert.equal(r.result.ok,true,r.result.error);assert.equal(r.startClicks,1);assert.equal(r.startBehindDialog,0);
   assert.equal(r.cancels,1);assert.equal(r.environmentClicks,1);
 }
});

test('a delayed populated panel and owned Summary dialog converge jointly before Start',async()=>{
 for(const summaryDialog of ['owned','no-sources','zero','zero-sources','loading','loading-sources']) {
   const r=await freshRead({summaryRoute:true,summaryDialog,delayedTransition:true});
   assert.equal(r.result.ok,true,r.result.error);assert.equal(r.startClicks,1);assert.equal(r.startBehindDialog,0);
 }
});

test('delayed unrelated or ambiguous dialogs never allow Start behind a modal',async()=>{
 for(const delayed of [{delayedTransition:true},{lateTransition:true}]) {
   for(const summaryDialog of ['unrelated','ambiguous','nonzero','foreign-branch','collapsed']) {
     const r=await freshRead({summaryRoute:true,summaryDialog,...delayed});
     assert.equal(r.result.ok,false,summaryDialog);assert.match(r.result.error,/transition dialog/);
     assert.equal(r.startClicks,0,summaryDialog);assert.equal(r.startBehindDialog,0);assert.equal(r.cancels,0);
   }
 }
});

test('fresh wrong Start, enabled Apply and wrong repository never qualify',async()=>{
 for(const options of [{wrongStart:true},{enabledApply:true},{wrongRepo:true}]){const r=await freshRead(options);assert.equal(r.result.ok,false);assert.equal(r.result.pending,true);if(options.wrongStart)assert.equal(r.cancels,1);}
});
test('an existing modal is preserved without sending a fresh turn',async()=>{
 const r=await freshRead({existingModal:true});assert.equal(r.result.ok,false);assert.equal(r.sent,false);assert.equal(r.modal,true);assert.equal(r.cancels,0);
});
test('owned fresh navigation admits one authorized client intermediate then permanent only',async()=>{
 const r=router();await r.request('transit','verify-fresh');const p=r.connect(99,'https://chatgpt.com/');
 await p.onMessage.fire({type:'authorize',id:'transit',requestId:'transit:1',phase:'send-verification'});
 await r.native.onMessage.fire({type:'authorization',id:'transit',requestId:'transit:1',phase:'send-verification',allowed:true});
 await r.chrome.tabs.onUpdated.fire(99,{url:'https://chatgpt.com/local/client-new-thread:22222222-2222-2222-2222-222222222222'});
 assert.equal(r.native.messages.at(-1).type,'authorize');
 await r.chrome.tabs.onUpdated.fire(99,{url:'https://chatgpt.com/local/22222222-2222-2222-2222-222222222222'});
 assert.equal(r.native.messages.at(-1).type,'authorize');
 await r.chrome.tabs.onUpdated.fire(99,{url:'https://chatgpt.com/local/33333333-3333-3333-3333-333333333333'});
 assert.equal(r.native.messages.at(-1).pending,true);
});
test('missing setup tab is created once inactive and waits for assignment',async()=>{
 const r=router();await r.request('open-setup','inspect');
 assert.equal(r.created.length,1);assert.equal(r.created[0].url,task);assert.equal(r.created[0].active,false);
 assert.equal(r.native.messages.some(m=>m.type==='result'),false);
 await r.chrome.tabs.onUpdated.fire(99,{url:task});
 const p=r.connect(99);assert.equal(p.messages[0].role,'setup');assert.equal(p.messages[1].id,'open-setup');
 await r.request('duplicate-while-busy','inspect');assert.equal(r.created.length,1);
});
test('one existing loading setup tab is preserved and reused without navigation',async()=>{
 const r=router({existing:[{id:42,url:task,status:'loading'}]});await r.request('wait-setup','inspect');
 assert.equal(r.created.length,0);assert.equal(r.native.messages.some(m=>m.type==='result'),false);
 const p=r.connect(42);assert.equal(p.messages[1].id,'wait-setup');
});
test('ambiguous or invisible setup discovery fails pending without creation',async()=>{
 for(const existing of [[{id:1,url:task,status:'complete'},{id:2,url:task,status:'loading'}],[{id:1,status:'loading'}]]){
  const r=router({existing});await r.request('discovery','inspect');assert.equal(r.created.length,0);assert.equal(r.native.messages.at(-1).pending,true);
 }
});
test('native reconnect is bounded while idle and never retries interrupted operations',async()=>{
 const r=router({manualTimers:true});
 for(let i=0;i<6;i++){
  await r.native.onDisconnect.fire();const timer=r.timers.filter(t=>t.ms===1000)[i];
  if(i<5){assert.ok(timer);timer.fn();}else assert.equal(timer,undefined);
 }
 assert.equal(r.channels.length,6);
 const busy=router({manualTimers:true});busy.connect(1);await busy.request('in-flight');await busy.native.onDisconnect.fire();
 assert.equal(busy.timers.filter(t=>t.ms===1000).length,0);assert.equal(busy.channels.length,1);
 assert.equal(busy.native.messages.at(-1).pending,true);
});
test('missing host visibility fails pending rather than treating query as empty',async()=>{
 const r=router({hostPermission:false});await r.request('permission','inspect');assert.equal(r.created.length,0);assert.equal(r.native.messages.at(-1).pending,true);assert.match(r.native.messages.at(-1).error,/permission/);
});
