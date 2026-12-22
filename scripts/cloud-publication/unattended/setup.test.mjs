import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash, webcrypto} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {setupOperation, defaultSettingsSelectors} from './setup.js';

const task = 'https://chatgpt.com/local/11111111-2222-3333-4444-555555555555';
const hash = value => createHash('sha256').update(value).digest('hex');
const expected = {description:'', branch:'main', privacy:'Only me', install:'Not set',
  publicInternet:true, packageDomains:true, packageDomainsDisabled:true,
  gitLimitation:false, gitLimitationDisabled:true, ssh:true,
  extraDomains:[], httpPorts:[], secrets:[], variables:[]};

// Small DOM fixture with real descendant/containment and click-driven state
// transitions. It does not manufacture adapter results or publication receipts.
class Element {
  constructor(tag = 'div', attrs = {}, content = '') {
    this.tagName = tag.toUpperCase(); this.attrs = attrs; this.ownText = content;
    this.children = []; this.parentElement = null; this.disabled = false;
  }
  append(...children) { for (const child of children) { child.parentElement = this; this.children.push(child); } return this; }
  remove() { this.parentElement.children = this.parentElement.children.filter(x => x !== this); this.parentElement = null; }
  get textContent() { return this.ownText + this.children.map(x => x.textContent).join('\n'); }
  set textContent(value) { this.ownText = value; this.children = []; }
  get innerText() { return this.textContent; }
  get firstElementChild() { return this.children[0]; }
  get lastElementChild() { return this.children.at(-1); }
  get isConnected() { return this === this.document?.body || !!this.parentElement?.isConnected; }
  getAttribute(name) { return this.attrs[name] ?? null; }
  getClientRects() { return this.isConnected && !this.hidden ? [{}] : []; }
  contains(node) { return this === node || this.children.some(x => x.contains(node)); }
  matches(selector) {
    const tag = selector.match(/^[a-z-]+/i)?.[0];
    if (tag && this.tagName !== tag.toUpperCase()) return false;
    for (const match of selector.matchAll(/\[([\w-]+)(\^=|=)?"?([^\]"]*)"?\]/g)) {
      const value = this.getAttribute(match[1]);
      if (!match[2] && value === null) return false;
      if (match[2] === '=' && value !== match[3]) return false;
      if (match[2] === '^=' && !value?.startsWith(match[3])) return false;
    }
    return true;
  }
  querySelectorAll(selector) {
    return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]);
  }
  click() { this.onClick?.(); }
  focus() { this.document.activeElement = this; }
  getRootNode() { return this.document; }
}

function fixture({start = 'old', published = false, preview = false, actualShape = false} = {}) {
  const listeners = new Map();
  const document = {
    location:{href:task}, activeElement:null,
    addEventListener(name, fn) { listeners.set(name, fn); },
    removeEventListener(name, fn) { if (listeners.get(name) === fn) listeners.delete(name); },
    querySelectorAll(selector) { return this.body.querySelectorAll(selector); },
    getSelection() { return this.selection; },
    selection:{rangeCount:1, selectAllChildren(node) { this.node = node; }, getRangeAt() { return {commonAncestorContainer:this.node}; }},
    defaultView:{crypto:webcrypto, getComputedStyle:() => ({visibility:'visible', display:'block'})}
  };
  document.defaultView.getSelection = () => document.selection;
  const el = (tag, attrs, content) => Object.assign(new Element(tag, attrs, content), {document});
  document.body = el('body');
  const scope = el('div', {role:'tabpanel', 'aria-label':'Cloud environment'});
  document.body.append(scope);
  const btn = (name, click) => Object.assign(el('button', {}, name), {onClick:click});
  const repo = btn('Remove Amitdvl/agent-os'); repo.attrs['aria-label'] = 'Remove Amitdvl/agent-os'; scope.append(repo);
  const fields = {};
  const selectors = {};
  for (const [key, value] of Object.entries(expected)) {
    const node = el('div', {'data-field':key});
    let read = 'text';
    if (key === 'description') { node.value = value; read = 'value'; }
    else if (typeof value === 'boolean' && key.endsWith('Disabled')) { node.disabled = value; read = 'disabled'; }
    else if (typeof value === 'boolean') { node.attrs['aria-checked'] = String(value); read = 'checked'; }
    else if (Array.isArray(value)) read = 'list';
    else node.ownText = value;
    scope.append(node); fields[key] = node;
    selectors[key] = {selector:`[data-field="${key}"]`, read, ...(read === 'list' ? {items:'li'} : {})};
  }
  if (actualShape) {
    fields.description.tagName = 'TEXTAREA';
    fields.description.attrs.placeholder = 'Describe when to use this environment';
    fields.branch.tagName = 'SPAN'; fields.branch.attrs.title = 'main';
    fields.privacy.tagName = 'BUTTON'; fields.privacy.attrs['aria-haspopup'] = 'menu';
    fields.install.tagName = 'SPAN';
    const switches = {publicInternet:'Allow unrestricted internet access', packageDomains:'Allow package manager domains',
      gitLimitation:'Limit Git access to selected repositories', ssh:'SSH access'};
    for (const [key, name] of Object.entries(switches)) {
      fields[key].tagName = 'BUTTON'; fields[key].attrs.role = 'switch'; fields[key].attrs['aria-label'] = name;
    }
    fields.packageDomains.disabled = true; fields.gitLimitation.disabled = true;
    fields.packageDomainsDisabled.remove(); fields.gitLimitationDisabled.remove();
    const markers = {extraDomains:'No additional domains', httpPorts:'No HTTP ports',
      secrets:'No HTTP secrets added', variables:'No environment variables added'};
    for (const [key, marker] of Object.entries(markers)) {
      fields[key].ownText = marker;
      if (key === 'extraDomains') fields[key].tagName = 'SPAN';
    }
    Object.assign(selectors, structuredClone(defaultSettingsSelectors));
  }
  let savedStart = start;
  const startSummary = el('div', {'data-start-summary':''}, savedStart);
  let dialog;
  let editor;
  let publishTicks = 0;
  let saves = 0;
  let applies = 0;
  let publications = 0;
  const status = el('div', {role:'status'}, published ? 'Published' : 'All changes saved');
  const apply = btn('Apply to this chat', () => { applies++; apply.disabled = true; status.ownText = 'Draft saved · Not published'; });
  apply.disabled = true;
  const publish = btn('Save for future chats', () => {
    publications++; status.ownText = '00:00 elapsed'; publish.ownText = 'Publishing…'; publish.disabled = true; publishTicks = 2;
  });
  publish.disabled = published;
  const footer = el('div').append(status, el('div').append(el('div').append(apply, publish)));
  const startButton = btn('Start skill', () => {
    dialog = el('div', {role:'dialog', 'aria-label':'Start skill'});
    const addEditor = () => {
      editor = el('div', {role:'textbox', 'aria-label':'Start skill', contenteditable:'true'});
      editor.append(...(savedStart + '\n').split('\n').map(line => el('div', {}, line)));
      dialog.append(editor);
    };
    if (preview && !apply.disabled) dialog.append(btn('Edit', addEditor)); else addEditor();
    dialog.append(btn('Cancel', () => dialog.remove()));
    dialog.append(btn('Save', () => {
      savedStart = editor.children.map(x => x.textContent).join('\n').replace(/\n$/, '');
      startSummary.ownText=savedStart;
      saves++; dialog.remove(); status.ownText = '1 change'; apply.disabled = false;
    }));
    document.body.append(dialog);
  });
  scope.append(startSummary, startButton, footer);
  document.execCommand = (name, _ui, value) => {
    assert.equal(name, 'insertText');
    editor.children = [];
    editor.append(...value.split('\n').map(line => el('div', {}, line)));
    return true;
  };
  const phases = [];
  let revoked = false;
  const api = {
    document, scope, fields, status, apply, publish, repo, phases, listeners,
    plan:{task, expiry:200000, previousHash:hash('old'), hash:hash('new'), text:'new',
      settingsSelectors:selectors, settingsHash:hash(JSON.stringify(expected))},
    options:{now:() => 1000, cancelled:() => revoked,
      authorize:async phase => { phases.push(phase); },
      wait:async probe => {
        for (let i = 0; i < 4; i++) {
          const result = await probe();
          if (result) return result;
          if (publishTicks && --publishTicks === 0) { status.ownText = 'Published'; publish.ownText = 'Save for future chats'; }
        }
        throw Error('fixture transition timed out');
      }},
    counts:() => ({saves, applies, publications}),
    activity() { listeners.get('keydown')?.({isTrusted:true, type:'keydown'}); },
    revoke() { revoked = true; },
    setStart(value) { savedStart = value; startSummary.ownText=value; },
    run(operation) { return setupOperation(document, {...api.options, operation, plan:api.plan}); }
  };
  return api;
}

// Hydrate only the exact setup panel/launcher after the first readiness poll.
function hydratingFixture({directPanel=false, launchers=2, never=false, interrupt=null, afterReady=false}={}) {
  const f=fixture(),body=f.document.body;f.scope.remove();
  let launcherClicks=0,polls=0;
  const hydrate=()=>{
    if(directPanel){body.append(f.scope);return;}
    for(let i=0;i<launchers;i++){
      const launcher=new Element('button',{},'Open environment panel');launcher.document=f.document;
      launcher.onClick=()=>{launcherClicks++;body.append(f.scope);};body.append(launcher);
    }
  };
  const change=()=>{
    if(interrupt==='modal'){const d=new Element('div',{role:'dialog'},'Other');d.document=f.document;body.append(d);}
    if(interrupt==='ambiguous'){body.append(f.scope);const extra=new Element('div',{role:'tabpanel','aria-label':'Cloud environment'});extra.document=f.document;body.append(extra);}
    if(interrupt==='activity')f.activity();
    if(interrupt==='cancel')f.revoke();
    if(interrupt==='expiry')f.options.now=()=>f.plan.expiry;
    if(interrupt==='navigation')f.document.location.href=task+'?other=1';
  };
  const originalNow=f.options.now;
  f.options.now=()=>interrupt==='expiry'&&polls>0?f.plan.expiry:originalNow();
  f.options.wait=async probe=>{
    for(let i=0;i<4;i++){
      const value=await probe();
      if(value){if(afterReady){change();interrupt=null;}return value;}
      if(++polls===1){if(!never)hydrate();if(!afterReady)change();}
    }
    throw Error('fixture transition timed out');
  };
  return {...f,launcherClicks:()=>launcherClicks,polls:()=>polls};
}

test('delayed hydration waits for the exact setup launchers or directly populated panel',async()=>{
  for(const options of [{launchers:1},{launchers:2},{directPanel:true}]){
    const f=hydratingFixture(options);assert.equal((await f.run('inspect')).startText,'old');
    assert.equal(f.launcherClicks(),options.directPanel?0:1);assert.ok(f.polls()>0);
    assert.deepEqual(f.counts(),{saves:0,applies:0,publications:0});
  }
});

test('hydration refuses absent or ambiguous surfaces and interruptions before launcher click',async()=>{
  for(const options of [{never:true},{launchers:3},...['modal','ambiguous','activity','cancel','expiry','navigation'].map(interrupt=>({interrupt}))]){
    const f=hydratingFixture(options);await assert.rejects(f.run('inspect'));
    assert.equal(f.launcherClicks(),0);assert.deepEqual(f.counts(),{saves:0,applies:0,publications:0});
  }
});

test('modal or ambiguous panel appearing after readiness still prevents the launcher click',async()=>{
  for(const interrupt of ['modal','ambiguous']){
    const f=hydratingFixture({interrupt,afterReady:true});await assert.rejects(f.run('inspect'));
    assert.equal(f.launcherClicks(),0);assert.deepEqual(f.counts(),{saves:0,applies:0,publications:0});
  }
});

test('the installed content entry waits for setup launcher hydration without a model send',async()=>{
  const f=fixture(),body=f.document.body;f.scope.remove();
  f.plan.expiry=Date.now()+2000;
  let queued=false,clicks=0;const query=f.document.querySelectorAll.bind(f.document);
  f.document.querySelectorAll=selector=>{
    const result=query(selector);
    if(selector==='button'&&!queued){queued=true;queueMicrotask(()=>{
      for(let i=0;i<2;i++){
        const launcher=new Element('button',{},'Open environment panel');launcher.document=f.document;
        launcher.onClick=()=>{clicks++;body.append(f.scope);};body.append(launcher);
      }
    });}
    return result;
  };
  const listeners=[],results=[],port={onMessage:{addListener(fn){listeners.push(fn);}},
    onDisconnect:{addListener(){}},postMessage(value){results.push(value);}};
  const original=readFileSync(new URL('./browser-content.js',import.meta.url),'utf8');
  const seam="await import(chrome.runtime.getURL('setup.js'))";
  assert.equal(original.split(seam).length,2);
  // Only the VM's module-loading seam is supplied; the installed entry and its
  // guarded wait execute unchanged against the actual exported setup routine.
  runInNewContext(original.replace(seam,'({setupOperation:fixtureSetupOperation})'),{
    fixtureSetupOperation:setupOperation,publisherBuildId:'e'.repeat(64),
    chrome:{runtime:{connect:()=>port}},document:f.document,location:f.document.location,
    addEventListener(){},removeEventListener(){},setTimeout,URL,Date,Map,TextEncoder
  });
  await listeners[0]({type:'assignment',role:'setup',task});
  await listeners[0]({type:'request',id:'hydrate',operation:'inspect',expiry:f.plan.expiry,plan:f.plan});
  assert.equal(results.length,1);assert.equal(results[0].ok,true,results[0].error);
  assert.equal(clicks,1);assert.equal(results[0].result.startText,'old');
  assert.deepEqual(f.counts(),{saves:0,applies:0,publications:0});
});

test('active turns before readiness, after its wait or during publication authorization block the pending action',async()=>{
  for(const name of ['Stop','Stop generating']){
    for(const timing of ['before','after-wait','first-authorization','final-authorization']){
      const f=fixture({start:'new'}),stop=new Element('button',{},name);stop.document=f.document;
      const activate=()=>f.document.body.append(stop);
      if(timing==='before')activate();
      if(timing==='after-wait'){
        const wait=f.options.wait;let injected=false;
        f.options.wait=async(...args)=>{const result=await wait(...args);if(!injected){injected=true;activate();}return result;};
      }
      if(timing.endsWith('authorization')){
        let calls=0;f.options.authorize=async phase=>{
          if(phase==='publish'&&++calls===(timing==='first-authorization'?1:2))activate();return true;
        };
      }
      await assert.rejects(f.run('publish'),/active setup turn/,name+' '+timing);
      assert.equal(f.counts().publications,0,name+' '+timing);
    }
  }
});

test('inactive hidden or disabled Stop controls do not block a normal publication',async()=>{
  for(const mode of ['absent','hidden','disabled']){
    const f=fixture({start:'new'});
    if(mode!=='absent'){
      const stop=new Element('button',{},'Stop generating');stop.document=f.document;
      stop.hidden=mode==='hidden';stop.disabled=mode==='disabled';f.document.body.append(stop);
    }
    await f.run('publish');assert.equal(f.counts().publications,1);
  }
});

test('a turn starting during editor focus blocks selection and insertion',async()=>{
  const f=fixture(),stop=new Element('button',{},'Stop generating');stop.document=f.document;
  let authorizations=0,selections=0,insertions=0;
  const select=f.document.selection.selectAllChildren.bind(f.document.selection);
  f.document.selection.selectAllChildren=node=>{selections++;select(node);};
  const insert=f.document.execCommand.bind(f.document);
  f.document.execCommand=(...args)=>{insertions++;return insert(...args);};
  f.options.authorize=async phase=>{
    if(phase==='edit-start'&&++authorizations===2){
      const editor=f.document.querySelectorAll('[role="textbox"][aria-label="Start skill"]')[0];
      const focus=editor.focus.bind(editor);
      editor.focus=()=>{focus();f.document.body.append(stop);};
    }
    return true;
  };
  await assert.rejects(f.run('apply-start'),/active setup turn/);
  assert.equal(selections,0);assert.equal(insertions,0);
  assert.deepEqual(f.counts(),{saves:0,applies:0,publications:0});
});

test('inspection reads complete logical Start/settings and leaves content untouched', async () => {
  const f = fixture();
  const result = await f.run('inspect');
  assert.equal(result.startText, 'old');
  assert.equal(result.hash, hash('old'));
  assert.deepEqual(result.settings, expected);
  assert.deepEqual(f.counts(), {saves:0, applies:0, publications:0});
  assert.equal(f.document.querySelectorAll('[role="dialog"]').length, 0);
  assert.equal(f.listeners.size, 0);
});

test('verified live field map reads actual-shaped controls and ignores unrelated menu buttons', async () => {
  const f = fixture({actualShape:true});
  const other = new Element('button', {'aria-haspopup':'menu'}, 'Advanced');
  other.document = f.document; f.scope.append(other);
  assert.deepEqual((await f.run('inspect')).settings, expected);
  assert.deepEqual(f.counts(), {saves:0, applies:0, publications:0});
});

test('live empty markers reject populated, missing and ambiguous settings before publication', async () => {
  for (const key of ['extraDomains', 'httpPorts', 'secrets', 'variables']) {
    for (const mode of ['populated', 'missing', 'ambiguous']) {
      const f = fixture({actualShape:true, start:'new'});
      const marker = f.fields[key];
      if (mode === 'populated') marker.ownText = 'populated value';
      if (mode === 'missing') marker.remove();
      if (mode === 'ambiguous') {
        const duplicate = new Element(marker.tagName, {}, marker.ownText);
        duplicate.document = f.document; f.scope.append(duplicate);
      }
      await assert.rejects(f.run('publish'), /missing or ambiguous/);
      assert.equal(f.counts().publications, 0, key + ' ' + mode);
    }
  }
});

test('live marker matching excludes ancestor containers and rejects changed description or toggles', async () => {
  const f = fixture({actualShape:true});
  const marker = f.fields.httpPorts;
  marker.remove();
  const wrapper = new Element('div'); wrapper.document = f.document; wrapper.append(marker); f.scope.append(wrapper);
  assert.deepEqual((await f.run('inspect')).settings, expected);
  for (const mutate of [g => { g.fields.description.value = 'changed'; },
    g => { g.fields.ssh.attrs['aria-checked'] = 'false'; },
    g => { g.fields.packageDomains.disabled = false; }]) {
    const g = fixture({actualShape:true, start:'new'}); mutate(g);
    await assert.rejects(g.run('publish'), /settings drift/);
    assert.equal(g.counts().publications, 0);
  }
});

test('changed Start saves editor once, verifies diff preview, and applies once without publishing', async () => {
  const f = fixture({preview:true});
  const result = await f.run('apply-start');
  assert.equal(result.hash, hash('new'));
  assert.equal(result.footer, 'Draft saved · Not published');
  assert.deepEqual(f.phases, ['edit-start', 'edit-start', 'save-start', 'save-start', 'apply-start', 'apply-start']);
  assert.deepEqual(f.counts(), {saves:1, applies:1, publications:0});
});

test('dedicated snapshot publish observes disabled Publishing control with actual timer then Published', async () => {
  const f = fixture({start:'new'});
  const result = await f.run('publish');
  assert.deepEqual(f.phases, ['publish', 'publish']);
  assert.deepEqual(result.witness.states, ['00:00 elapsed', 'Published']);
  assert.equal(result.witness.controls[0].saveLabel, 'Publishing…');
  assert.equal(result.witness.controls[0].saveDisabled, true);
  assert.equal(result.witness.published, true);
  assert.deepEqual(f.counts(), {saves:0, applies:0, publications:1});
  await assert.rejects(f.run('publish'), /unexpected setup state/);
  assert.equal(f.counts().publications, 1);
});

test('unchanged new Start needs no editor save or Apply', async () => {
  const f = fixture({start:'new'});
  await f.run('apply-start');
  assert.deepEqual(f.counts(), {saves:0, applies:0, publications:0});
});

test('a previously published setup can be inspected and receive a new Start', async () => {
  const f = fixture({published:true});
  assert.equal((await f.run('inspect')).footer, 'Published');
  const result = await f.run('apply-start');
  assert.equal(result.hash, hash('new'));
  assert.equal(f.counts().publications, 0);
});

test('pending, stale-base, wrong privacy/repo/branch, missing field and modal stop before writes', async () => {
  const changes = [
    f => { f.apply.disabled = false; f.status.ownText = '1 change'; },
    f => { f.status.ownText = 'Environment changed'; },
    f => { f.fields.privacy.ownText = 'Everyone'; },
    f => { f.fields.branch.ownText = 'other'; },
    f => { f.repo.attrs['aria-label'] = 'Remove owner/other'; },
    f => { f.fields.description.remove(); },
    f => { const d = new Element('div', {role:'dialog'}, 'Other'); d.document = f.document; f.document.body.append(d); }
  ];
  for (const change of changes) {
    const f = fixture({start:'new'}); change(f);
    await assert.rejects(f.run('publish'));
    assert.deepEqual(f.counts(), {saves:0, applies:0, publications:0});
    assert.equal(f.listeners.size, 0);
  }
});

test('each unrelated setting, empty list and description is fingerprinted', async () => {
  for (const key of Object.keys(expected)) {
    const f = fixture({start:'new'});
    const node = f.fields[key];
    if (key === 'description') node.value = 'Changed description';
    else if (Array.isArray(expected[key])) {
      const item = new Element('li', {}, 'extra'); item.document = f.document; node.append(item);
    } else if (typeof expected[key] === 'boolean' && key.endsWith('Disabled')) node.disabled = !node.disabled;
    else if (typeof expected[key] === 'boolean') node.attrs['aria-checked'] = String(!expected[key]);
    else node.ownText = 'changed';
    await assert.rejects(f.run('publish'), /settings drift|wrong setup/);
    assert.equal(f.counts().publications, 0, key);
  }
});

test('authorization denial and cancellation/activity/navigation/expiry prevent the pending click', async () => {
  const changes = [
    () => { throw Error('denied'); },
    f => f.revoke(), f => f.activity(),
    f => { f.document.location.href = task + '?other=1'; },
    f => { f.plan.expiry = 999; },
    f => { f.fields.description.value = 'concurrent settings edit'; }
  ];
  for (const change of changes) {
    const f = fixture({start:'new'});
    f.options.authorize = async phase => { f.phases.push(phase); change(f); };
    await assert.rejects(f.run('publish'));
    assert.equal(f.counts().publications, 0);
  }
});

test('false authorization and Start drift during authorization never publish', async () => {
  for (const authorize of [async () => false, async (_phase, f) => { f.setStart('concurrent Start'); }]) {
    const f = fixture({start:'new'});
    f.options.authorize = phase => authorize(phase, f);
    await assert.rejects(f.run('publish'), /authorization denied|Start changed/);
    assert.equal(f.counts().publications, 0);
  }
});

test('revocation after the full modal inspection blocks the pending write',async()=>{
  const f=fixture({start:'new'});let calls=0;
  f.options.authorize=async()=>++calls===1;
  await assert.rejects(f.run('publish'),/authorization denied/);
  assert.equal(calls,2);assert.equal(f.counts().publications,0);
});

test('product changes during final native authorization refuse before the snapshot click',async()=>{
  for(const mutate of [f=>{f.fields.description.value='changed';},f=>{f.status.ownText='Environment changed';},
    f=>f.setStart('changed Start'),f=>{f.publish.disabled=true;}]){
    const f=fixture({start:'new'});let calls=0;
    f.options.authorize=async()=>{if(++calls===2)mutate(f);return true;};
    await assert.rejects(f.run('publish'),/setup changed|control disabled/);
    assert.equal(f.counts().publications,0);assert.equal(calls,2);
  }
});

test('editor changes during final Save authorization remain unsaved',async()=>{
  const f=fixture();let saves=0;
  f.options.authorize=async phase=>{if(phase==='save-start'&&++saves===2)f.fields.description.value='changed';return true;};
  await assert.rejects(f.run('apply-start'),/setup changed/);
  assert.deepEqual(f.counts(),{saves:0,applies:0,publications:0});
});

test('Apply has no asynchronous state inspection after its final authority check',async()=>{
  const f=fixture({actualShape:true});let authorizations=0,inspectedBeforeApply=false;
  f.options.authorize=async phase=>{
    if(phase==='apply-start'&&++authorizations===2){
      f.document.defaultView.crypto={subtle:{digest:async(...args)=>{
        const value=await webcrypto.subtle.digest(...args);
        if(f.counts().applies===0){inspectedBeforeApply=true;f.status.ownText='Environment changed';f.fields.description.value='changed';}
        return value;
      }}};
    }
    return true;
  };
  await f.run('apply-start');
  assert.equal(inspectedBeforeApply,false);assert.equal(authorizations,2);
  assert.deepEqual(f.counts(),{saves:1,applies:1,publications:0});
});

test('same-operation caller plan changes are refused before its pending write', async () => {
  const f = fixture({start:'new'});
  f.options.authorize = async () => { f.plan.expiry += 1000; };
  await assert.rejects(f.run('publish'), /interrupted/);
  assert.equal(f.counts().publications, 0);
});

test('uncertain publication stays a failed single attempt with no replay', async () => {
  const f = fixture({start:'new'});
  f.publish.onClick = () => { f.status.ownText = '00:00 elapsed'; f.publish.ownText = 'Publishing…'; f.publish.disabled = true; };
  await assert.rejects(f.run('publish'), /timed out/);
  assert.deepEqual(f.phases, ['publish', 'publish']);
});

test('a timer alone or enabled Publishing control is not publication evidence', async () => {
  for (const change of [f => { f.status.ownText = '00:00 elapsed'; },
    f => { f.status.ownText = '00:00 elapsed'; f.publish.ownText = 'Publishing…'; }]) {
    const f = fixture({start:'new'});
    f.publish.onClick = () => change(f);
    await assert.rejects(f.run('publish'), /unexpected publication state/);
    assert.deepEqual(f.phases, ['publish', 'publish']);
  }
});

test('wrong Start hash and arbitrary query reject without content writes', async () => {
  for (const mutate of [f => f.setStart('unreviewed'), f => { f.plan.text = 'other'; },
    f => { f.document.location.href = task + '?hostId=other'; }]) {
    const f = fixture({start:'new'}); mutate(f);
    await assert.rejects(f.run('publish'));
    assert.deepEqual(f.counts(), {saves:0, applies:0, publications:0});
  }
});
