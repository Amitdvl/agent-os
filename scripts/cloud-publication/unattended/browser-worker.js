// This service worker routes only the bound setup and tabs it created itself.
// target.js binds this loaded worker to the reviewed source and exact target scope.
importScripts('target.js');
(() => {
  const CAP = 2 * 1024 * 1024;
  const host = 'local.agent_os.publisher';
  const ports = new Map(), owned = new Set(), freshTasks = new Map(), seen = new Set();
  let native, active, reconnectAttempts = 0;
  const size = m => new TextEncoder().encode(JSON.stringify(m)).length;
  const setupURL = value => value === task || value === task + '?hostId=local';
  const intermediateURL = value => /^https:\/\/chatgpt\.com\/local\/client-new-thread:[a-f0-9-]{36}$/.test(value);
  const taskURL = value => /^https:\/\/chatgpt\.com\/local\/[a-f0-9-]{36}$/.test(value);
  const send = m => { if (native && size(m) <= CAP) { try {native.postMessage(m);} catch {} } };
  const fail = reason => {
    if (!active) return;
    const current = active; active = undefined;
    clearTimeout(current.timer);
    ports.get(current.tabId)?.postMessage({type:'cancel', id:current.id});
    send({type:'result', id:current.id, ok:false, pending:true, error:reason});
  };
  const dispatch = tabId => {
    const port = ports.get(tabId);
    if (!active || active.tabId !== tabId || !port || active.dispatched) return;
    active.dispatched = true;
    port.postMessage({type:'request', id:active.id, operation:active.operation, plan:active.plan, expiry:active.expiry});
  };
  chrome.runtime.onConnect.addListener(port => {
    const s = port.sender, tabId = s?.tab?.id;
    const assigned = s?.id === chrome.runtime.id && s.frameId === 0 && Number.isInteger(tabId) &&
      s.url === s.tab.url && (setupURL(s.url) || (owned.has(tabId) && (s.url === 'https://chatgpt.com/' || taskURL(s.url))));
    // No page content is sent or read before this ownership decision.
    if (port.name !== 'agent-os-unattended:'+publisherBuildId || !assigned || ports.has(tabId)) { port.disconnect(); return; }
    ports.set(tabId, port);
    port.postMessage({type:'assignment', role:setupURL(s.url)?'setup':'fresh', task:setupURL(s.url)?task:null});
    port.onDisconnect.addListener(() => {
      if (ports.get(tabId) === port) ports.delete(tabId);
      if (freshTasks.get(tabId)?.port === port) freshTasks.delete(tabId);
      if (active?.tabId === tabId) fail('assigned page disconnected; reconcile before retry');
    });
    port.onMessage.addListener(m => {
      if (!m || size(m) > CAP || !active || active.tabId !== tabId || m.id !== active.id) return;
      if (m.type === 'authorize') {
        if (typeof m.phase !== 'string' || typeof m.requestId !== 'string') return fail('invalid authorization request');
        if (active.authorization) return fail('overlapping authorization');
        active.authorization = m.requestId;
        active.authorizationPhase = m.phase;
        send({...m, taskUrl:s.url});
      } else if (m.type === 'result') {
        if (!m.ok) return fail(m.error || 'page operation failed');
        if(active.operation==='verify-fresh'){
          const result=m.result;
          // SPA navigation does not update MessagePort.sender. Retain only the
          // authorized permanent URL and matching completed content identity.
          if(!active.sent||!active.permanent||!owned.has(tabId)||
            result?.taskUrl!==active.permanent||result.task!==active.permanent.split('/').at(-1)||
            typeof result.turn!=='string'||!result.turn.trim())return fail('fresh result identity mismatch');
          freshTasks.set(tabId,{url:active.permanent,task:result.task,turn:result.turn,port});
        }
        const current = active; active = undefined; clearTimeout(current.timer);
        send({type:'result', id:current.id, ok:true, result:m.result});
      }
    });
    dispatch(tabId);
  });
  chrome.tabs.onRemoved.addListener(id => { owned.delete(id); freshTasks.delete(id); if(active?.tabId === id) fail('owned tab closed'); });
  // Any navigation while a command owns the page is interrupted. A fresh task's
  // initial root-to-permanent URL transition is the sole expected navigation.
  chrome.tabs.onUpdated.addListener((id, change) => {
    if(change.url&&freshTasks.has(id)&&change.url!==freshTasks.get(id).url)freshTasks.delete(id);
    if (!active || active.tabId !== id || !change.url) return;
    if(!active.dispatched && ((active.operation==='verify-fresh' && change.url==='https://chatgpt.com/') || (active.operation!=='verify-fresh' && setupURL(change.url))))return;
    if (active.operation === 'verify-fresh' && active.sent && !active.permanent) {
      if(intermediateURL(change.url)&&!active.intermediate) {active.intermediate=change.url;return;}
      if(taskURL(change.url)&&change.url!==task) {active.permanent=change.url;return;}
    }
    fail('page navigated during operation');
  });
  const connect = () => {
    const channel = native = chrome.runtime.connectNative(host);
    channel.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if(native!==channel)return;
      const uncertain=!!active;
      fail('native connection lost'); native = undefined;
      // Only an idle connection may reconnect. An interrupted operation must be
      // reconciled by the durable native journal, never automatically replayed.
      if(!uncertain && ++reconnectAttempts<=5)setTimeout(()=>{if(!native&&!active)connect();},1000);
    });
    native.onMessage.addListener(async m => {
      try {
        if (!m || size(m) > CAP) return fail('native message too large');
        if (m.type === 'authorization') {
          if (active && m.id === active.id && m.requestId === active.authorization && m.phase === active.authorizationPhase) {
            if(m.allowed===true && active.authorizationPhase==='send-verification')active.sent=true;
            active.authorization = undefined;
            ports.get(active.tabId)?.postMessage(m);
          }
          return;
        }
        if (m.type === 'cancel') { if (m.id === active?.id) fail('native cancellation'); return; }
        if (typeof m.id !== 'string' || !m.id || seen.has(m.id) || active ||
            !['inspect','apply-start','publish','probe','verify-fresh','read-primary'].includes(m.operation) ||
            !Number.isSafeInteger(m.expiry) || m.expiry <= Date.now() || m.expiry > Date.now()+900000 ||
            !m.plan || m.plan.task !== task) {
          send({type:'result',id:m.id,ok:false,pending:true,error:'invalid, replayed or busy request'}); return;
        }
        seen.add(m.id);
        active = {...m, dispatched:false};
        active.timer = setTimeout(() => fail('operation expired'), m.expiry-Date.now());
        if(m.operation==='read-primary'){
          const target=m.plan.readTaskUrl;
          const candidates=[...ports].filter(([id,p])=>target===task?setupURL(p.sender.url):
            owned.has(id)&&freshTasks.get(id)?.port===p&&freshTasks.get(id).url===target);
          if(candidates.length!==1)return fail('primary read target missing, foreign or ambiguous');
          const [tabId,port]=candidates[0],identity=freshTasks.get(tabId),current=active;
          if(target!==task&&(m.plan.primaryTaskId!==identity.task||m.plan.primaryTurnId!==identity.turn))
            return fail('primary read target identity mismatch');
          active.tabId=tabId;
          const tab=await chrome.tabs.get(tabId);
          if(active!==current)return;
          if(ports.get(tabId)!==port||tab?.id!==tabId||
            (target===task?!setupURL(tab.url):freshTasks.get(tabId)!==identity||tab.url!==identity.url))
            return fail('primary read target changed before dispatch');
          dispatch(tabId);
        } else if (m.operation === 'verify-fresh') {
          const tab = await chrome.tabs.create({url:'https://chatgpt.com/',active:false});
          if (!active || active.id !== m.id) return;
          owned.add(tab.id); active.tabId = tab.id; dispatch(tab.id);
        } else {
          const candidates = [...ports].filter(([,p]) => setupURL(p.sender.url));
          if(candidates.length>1)return fail('bound setup page ambiguous');
          if(candidates.length===1) {
            active.tabId = candidates[0][0]; dispatch(active.tabId);
          } else {
            // Host permission exposes only matching URLs. Never navigate,
            // inject into, reload or close an existing user tab.
            if(!chrome.permissions?.contains || !await chrome.permissions.contains({origins:['https://chatgpt.com/*']}))return fail('bound setup host permission unavailable');
            if(!active||active.id!==m.id)return;
            const existing=await chrome.tabs.query({url:task});
            if(!active||active.id!==m.id)return;
            if(!Array.isArray(existing)||existing.length>1)return fail('bound setup tab discovery ambiguous');
            if(existing.length===1) {
              const tab=existing[0];
              if(!Number.isInteger(tab.id)||!setupURL(tab.url)||!['loading','complete'].includes(tab.status))return fail('bound setup tab visibility unavailable');
              active.tabId=tab.id;dispatch(tab.id);
            } else {
              const tab=await chrome.tabs.create({url:task,active:false});
              if(!active||active.id!==m.id)return;
              if(!Number.isInteger(tab?.id))return fail('owned setup tab creation unavailable');
              owned.add(tab.id);active.tabId=tab.id;dispatch(tab.id);
            }
          }
        }
      } catch(error) { fail(String(error.message || error)); }
    });
    send({type:'hello',protocol:6,url:task,buildId:publisherBuildId});
  };
  connect();
})();
