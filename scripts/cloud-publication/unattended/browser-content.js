// This content script requests ownership before inspecting any page content.
(() => {
  const CAP = 2 * 1024 * 1024;
  const RESPONSE = '[data-final-response="true"][data-completed-response-item][data-response-annotation-conversation][data-response-annotation-turn]';
  const INNER = '[data-markdown-text-style="assistant-message"]';
  let port, assignment, active, stopped = false, assignmentAttempts = 0;
  let freshWatched=false,freshTouched=false,scriptInsertionTarget;
  const size = value => new TextEncoder().encode(JSON.stringify(value)).length;
  const send = m => { if (size(m)>CAP) throw Error('browser response exceeds message cap'); port.postMessage(m); };
  const stop = reason => {
    stopped = true;
    if (active) {
      const current = active; active = undefined;
      for (const pending of current.permissions.values()) pending.reject(Error(reason));
      current.cleanup?.();
      try { send({type:'result',id:current.id,ok:false,pending:true,error:reason}); } catch {}
    }
  };
  const connect = () => {
    port = chrome.runtime.connect({name:'agent-os-unattended:'+publisherBuildId});
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      // A newly created tab can boot before tabs.create resolves in the worker.
      // Retry ownership only; no operation, DOM read or prompt has begun.
      if (!active && ++assignmentAttempts < 10) {
        // Reacquire idle ownership without touching the page or replaying work.
        // A stale build still fails the worker's exact build-ID assignment gate.
        assignment=undefined;setTimeout(connect,250);return;
      }
      stop('assigned connection lost');
    });
    port.onMessage.addListener(async m => {
      if (m.type === 'assignment') {
        assignment=m;
        if(m.role==='fresh'&&!freshWatched){
          freshWatched=true;
          // Retain adoption across idle gaps; only this script's exact insertion is exempt.
          const adopted=e=>{
            if(!e.isTrusted||(['beforeinput','input'].includes(e.type)&&scriptInsertionTarget&&e.target===scriptInsertionTarget))return;
            freshTouched=true;try{send({type:'adopted'});}catch{}
          };
          for(const name of ['pointerdown','keydown','paste','beforeinput','input','change'])document.addEventListener(name,adopted,true);
        }
        return;
      }
      if (!assignment || size(m)>CAP) return;
      if (m.type === 'cancel') { if (m.id===active?.id) stop('native cancellation'); return; }
      if (m.type === 'authorization') {
        const pending = active?.permissions.get(m.requestId);
        if (pending && m.id===active.id && m.phase===pending.phase) {
          active.permissions.delete(m.requestId);
          m.allowed===true ? pending.resolve() : pending.reject(Error('native authorization denied'));
        }
        return;
      }
      if (m.type!=='request' || active || stopped) return;
      const current = active = {id:m.id,permissions:new Map(),expiry:m.expiry,sequence:0};
      const initialURL = location.href;
      let permanentURL = null, intermediateURL = null, ownInsertion = false, sent = false;
      const permanent = value => /^https:\/\/chatgpt\.com\/local\/[a-f0-9-]{36}$/.test(value);
      const intermediate = value => /^https:\/\/chatgpt\.com\/local\/client-new-thread:[a-f0-9-]{36}$/.test(value);
      const guard = () => {
        if (active!==current || stopped || Date.now()>=current.expiry) throw Error('operation interrupted or expired');
        if (m.operation==='verify-fresh') {
          if (location.href===initialURL && (intermediateURL||permanentURL)) throw Error('fresh task returned to launch page');
          if (location.href!==initialURL) {
            if (!permanentURL && sent && intermediate(location.href)) {
              if (!intermediateURL) intermediateURL=location.href;
              if (location.href!==intermediateURL) throw Error('fresh intermediate task changed');
            } else if (!permanentURL && sent && permanent(location.href) && location.href!==m.plan.task) permanentURL=location.href;
            if (location.href!==permanentURL && !(sent && !permanentURL && location.href===intermediateURL)) throw Error('owned fresh task navigated');
          }
        } else if (location.href!==initialURL) throw Error('setup navigated');
      };
      const activity = e => { if(e.isTrusted && !(ownInsertion && e.type==='beforeinput')) stop('user activity interrupted operation'); };
      const pagehide = () => stop('page navigation interrupted operation');
      // setup.js installs its own insertion-aware trusted-input guard.
      const events=['probe','verify-fresh'].includes(m.operation)?['pointerdown','keydown','paste','beforeinput']:[];
      events.forEach(name=>document.addEventListener(name,activity,true));
      addEventListener('pagehide',pagehide);
      current.cleanup=()=>{events.forEach(name=>document.removeEventListener(name,activity,true));removeEventListener('pagehide',pagehide);};
      const wait = async (probe, timeout=120000) => {
        const deadline=Math.min(Date.now()+timeout,current.expiry);
        while(Date.now()<deadline) { guard(); const value=await probe(); if(value)return value; await new Promise(r=>setTimeout(r,150)); }
        throw Error('browser transition timed out');
      };
      const authorize = async phase => {
        guard();
        const requestId=current.id+':'+(++current.sequence);
        await new Promise((resolve,reject)=>{
          current.permissions.set(requestId,{resolve,reject,phase});
          send({type:'authorize',id:current.id,requestId,phase});
          setTimeout(()=>{if(current.permissions.delete(requestId))reject(Error('authorization timed out'));},Math.min(30000, current.expiry-Date.now()));
        });
        guard();
      };
      const visible = el => el && el.getClientRects().length && getComputedStyle(el).visibility!=='hidden' && getComputedStyle(el).display!=='none';
      const all = (selector,root=document)=>[...root.querySelectorAll(selector)].filter(visible);
      const label = el => (el.getAttribute('aria-label') || el.innerText || el.textContent || '').replace(/\s+/g,' ').trim();
      const one = (items,name)=>{if(items.length!==1)throw Error('missing or ambiguous '+name);return items[0];};
      const control = (role,name)=>one(all(role==='button'?'button':'[role="'+role+'"]').filter(el=>label(el)===name),name);
      const disabled = el=>el.disabled===true || el.getAttribute('aria-disabled')==='true';
      const click = el=>{guard();if(!visible(el)||disabled(el))throw Error('disabled control');el.click();};
      const idle = () => {
        if(all('button').some(el=>/^(Stop|Stop generating)$/.test(label(el)) && !disabled(el)))throw Error('active turn');
        if(all('[role="dialog"]').length)throw Error('unexpected open dialog');
        if(all('button').some(el=>label(el)==='Apply to this chat'&&!disabled(el)))throw Error('pending configuration edits');
      };
      try {
        if(!Number.isSafeInteger(m.expiry)||m.expiry<=Date.now()||m.plan?.expiry!==m.expiry)throw Error('invalid command expiry');
        // Only the documented local-host selector may decorate the bound setup.
        // Reject other queries/fragments before touching a composer or sending a prompt.
        if(assignment.role==='setup'&&(!permanent(assignment.task)||m.plan.task!==assignment.task||
          (initialURL!==assignment.task&&initialURL!==assignment.task+'?hostId=local')))
          throw Error('unsupported setup URL');
        let result;
        if(['inspect','apply-start','publish'].includes(m.operation)) {
          if(assignment.role!=='setup' || m.plan.task!==assignment.task)throw Error('wrong setup assignment');
          const {setupOperation}=await import(chrome.runtime.getURL('setup.js'));
          result=await setupOperation(document,{operation:m.operation,plan:m.plan,authorize,cancelled:()=>active!==current||stopped,wait});
        } else if(m.operation==='retire-fresh'){
          const o=m.plan.retirement?.ownership;
          const retirementIdle=()=>{
            guard();idle();
            if(assignment.role!=='fresh'||freshTouched||!permanent(location.href)||o?.url!==location.href||
              o.task!==location.href.split('/').at(-1)||o.buildId!==publisherBuildId)throw Error('fresh cleanup ownership or activity changed');
            const fields=all('[role="textbox"],textarea');
            const composerText=el=>{
              if(typeof el.value==='string')return el.value;
              const ghost='[data-cumberbatch][inert][aria-hidden="true"][contenteditable="false"]';
              if(el.querySelector?.(ghost)&&el.querySelectorAll('[data-empty-paragraph="true"]').length===1){
                const copy=el.cloneNode(true);copy.querySelectorAll(ghost).forEach(node=>node.remove());
                if(!copy.textContent.trim())return '';
              }
              return el.innerText;
            };
            if(fields.length!==1||String(composerText(fields[0])??'').trim())throw Error('fresh composer is not empty');
            const completed=all(RESPONSE).filter(el=>el.getAttribute('data-response-annotation-conversation')===o.task);
            if(!completed.length||completed.at(-1).getAttribute('data-response-annotation-turn')!==o.turn)throw Error('fresh completed turn changed');
          };
          retirementIdle();await authorize('retire-fresh');retirementIdle();
          result={ready:true};
        } else if(m.operation==='read-primary') {
          if(!['setup','fresh'].includes(assignment.role)||(assignment.role==='setup'
            ?m.plan.readTaskUrl!==assignment.task:!permanent(location.href)||location.href!==m.plan.readTaskUrl))
            throw Error('wrong native evidence ownership');
          const {readPrimaryToolResults}=await import(chrome.runtime.getURL('primary.js'));
          result=await readPrimaryToolResults(document,{taskId:m.plan.primaryTaskId,turnId:m.plan.primaryTurnId,
            expected:m.plan.primaryExpected,requireFullCoverage:true,expiry:m.expiry,authorize,cancelled:()=>active!==current||stopped,wait});
        } else if(['probe','verify-fresh'].includes(m.operation)) {
          const fresh=m.operation==='verify-fresh', p=m.plan;
          if((fresh&&assignment.role!=='fresh')||(!fresh&&assignment.role!=='setup'))throw Error('wrong composer ownership');
          if(!/^[a-f0-9]{32,64}$/.test(p.nonce)||typeof p.prompt!=='string'||p.prompt.length>65536||!/^[a-f0-9]{64}$/.test(p.promptHash))throw Error('invalid probe plan');
          const digest=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(p.prompt)))].map(n=>n.toString(16).padStart(2,'0')).join('');
          if(digest!==p.promptHash || !p.prompt.includes('BEGIN_AGENT_OS_'+p.nonce)||!p.prompt.includes('END_AGENT_OS_'+p.nonce))throw Error('prompt binding mismatch');
          const logical = value=>String(value).replace(/\r\n?/g,'\n').replace(/\n$/,'');
          const hashText = async value=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value)))].map(n=>n.toString(16).padStart(2,'0')).join('');
          if(fresh && (typeof p.text!=='string' || !/^[a-f0-9]{64}$/.test(p.hash) || await hashText(logical(p.text))!==p.hash))throw Error('invalid fresh Start binding');
          idle();
          // Narrow owner windows can hide the composer behind the setup panel.
          // Close only this owned task's unchanged panel before sending a probe.
          if(!fresh && all('[role="tabpanel"][aria-label="Cloud environment"]').length) {
            await authorize('show-composer'); idle();
            click(control('button','Close panel'));
            await wait(()=>!all('[role="tabpanel"][aria-label="Cloud environment"]').length);
          }
          if(fresh) {
            if(location.href!=='https://chatgpt.com/')throw Error('fresh launch not root');
            await authorize('select-environment'); idle(); click(control('button','Location'));
            const cloud=await wait(()=>all('[role="menuitem"]').find(el=>label(el)==='Cloud agent-os'));
            guard(); cloud.dispatchEvent(new MouseEvent('mouseover',{bubbles:true}));
            cloud.focus(); cloud.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',code:'ArrowRight',bubbles:true}));
            const entry=await wait(()=>{const matches=all('[role="menuitem"]').filter(el=>label(el)==='agent-os');return matches.length===1?matches[0]:null;});
            click(entry);
          }
          const compose=()=>one(all('[role="textbox"],textarea').filter(el=>label(el)===(fresh?'Do anything':'Ask for follow-up changes') || el.getAttribute('placeholder')===(fresh?'Do anything':'Ask for follow-up changes')), 'owned composer');
          idle(); const field=compose();
          const content=el=>{
            if(typeof el.value==='string')return el.value;
            // The product renders a suggested follow-up inside an otherwise
            // empty editor as an inert, aria-hidden widget. It is not a draft.
            const ghost='[data-cumberbatch][inert][aria-hidden="true"][contenteditable="false"]';
            if(el.querySelector?.(ghost)&&el.querySelectorAll('[data-empty-paragraph="true"]').length===1){
              const copy=el.cloneNode(true);copy.querySelectorAll(ghost).forEach(node=>node.remove());
              if(!copy.textContent.trim())return '';
            }
            return el.innerText;
          };
          if(content(field).trim())throw Error('nonempty composer');
          const modelAssignment=label(one(all('button').filter(el=>/^GPT-/.test(label(el))),'model assignment'));
          if(modelAssignment!=='GPT-6.3 Astra Medium')throw Error('unsupported model assignment; retain pending');
          const existing=new Set(all(RESPONSE));
          await authorize(fresh?'send-verification':'send-probe'); idle();
          if(compose()!==field||content(field).trim())throw Error('composer changed during authorization');
          field.focus(); ownInsertion=true;
          scriptInsertionTarget=field;
          try { if(!document.execCommand('insertText',false,p.prompt))throw Error('prompt insertion failed'); }
          finally {ownInsertion=false;scriptInsertionTarget=undefined;}
          if(content(field).replace(/\r\n/g,'\n')!==p.prompt.replace(/\r\n/g,'\n'))throw Error('prompt insertion mismatch');
          const sendButton=control('button','Send'); guard(); sent=true; click(sendButton);
          const response=await wait(()=>{
            if(fresh&&!permanent(location.href))return null;
            const uuid=new URL(location.href).pathname.split('/').at(-1);
            const candidates=all(RESPONSE).filter(el=>!existing.has(el)&&el.getAttribute('data-response-annotation-conversation')===uuid);
            const found=candidates.filter(el=>all(INNER,el).some(inner=>(inner.innerText||'').includes('BEGIN_AGENT_OS_'+p.nonce)));
            if(found.length>1)throw Error('multiple matching own responses');
            return found.length===1?found[0]:null;
          },p.timeoutMs||600000);
          const inner=one(all(INNER,response),'assistant response');
          const rawResponse=inner.innerText;
          const begin='BEGIN_AGENT_OS_'+p.nonce,end='END_AGENT_OS_'+p.nonce;
          if(rawResponse.split(begin).length!==2||rawResponse.split(end).length!==2)throw Error('ambiguous response sentinel');
          const text=rawResponse.split(begin)[1].split(end)[0].trim().replace(/^```(?:json)?\s*\n/,'').replace(/\n```$/,'');
          const payload=JSON.parse(text);
          if(payload.nonce!==p.nonce)throw Error('response nonce mismatch');
          guard();
          result={rawResponse,payload,modelAssignment,taskUrl:fresh?location.href:assignment.task,responseId:response.id||response.getAttribute('data-completed-response-item'),task:response.getAttribute('data-response-annotation-conversation'),turn:response.getAttribute('data-response-annotation-turn')};
          if(!result.responseId||!result.turn)throw Error('missing response identity');
          if(fresh) {
            // Read the restored panel directly, independently of model output.
            // Never close a preexisting modal or apply an existing draft.
            idle();
            let summaryTransition=false;
            const panelSelector='[role="tabpanel"][aria-label="Cloud environment"]';
            if(!all(panelSelector).length) {
              const openers=all('button').filter(el=>label(el)==='Open environment panel');
              if(openers.length)click(one(openers,'fresh environment launcher'));
              else {
                // Ordinary restored tasks expose the environment through Summary.
                // Bind the observed Environment header and presentation section,
                // rather than any same-named repository or page-wide control.
                const summary=control('button','Summary');
                if(summary.getAttribute('aria-pressed')!=='true') {
                  await authorize('show-fresh-summary');idle();click(summary);
                }
                const summaryPanel=await wait(()=>{
                  const mains=all('main,[role="main"]').filter(el=>all('[role="heading"],h1,h2,h3',el).some(h=>label(h)==='Summary'));
                  if(mains.length>1)throw Error('ambiguous fresh Summary main');
                  if(!mains.length||summary.getAttribute('aria-pressed')!=='true')return null;
                  const panels=all('aside,[role="complementary"]',mains[0]).filter(el=>
                    all('[role="separator"],hr',el).some(s=>label(s)==='Resize summary panel'));
                  if(panels.length>1)throw Error('ambiguous fresh Summary region');
                  return panels[0];
                });
                const environment=one(all('button',summaryPanel).filter(el=>label(el)==='Environment'),'Summary Environment');
                const summaryEntry=()=>{
                  guard();
                  if(!visible(summaryPanel)||summary.getAttribute('aria-pressed')!=='true'||
                    one(all('button',summaryPanel).filter(el=>label(el)==='Environment'),'Summary Environment')!==environment)
                    throw Error('Summary Environment scope changed');
                  if(environment.getAttribute('aria-expanded')!=='true')throw Error('unknown Summary Environment state');
                  let header=environment.parentElement;
                  while(header&&summaryPanel.contains(header)&&header.tagName!=='HEADER')header=header.parentElement;
                  const section=header?.parentElement;
                  if(!header||section?.tagName!=='SECTION'||section.getAttribute('role')!=='presentation'||!summaryPanel.contains(section))
                    throw Error('unexpected Summary Environment section');
                  const items=all('[data-slot="thread-summary-panel-item-button"]',section);
                  if(items.length!==2||items.some(el=>el.tagName!=='BUTTON'))throw Error('ambiguous Summary Environment items');
                  const itemName=el=>label(one(all('[data-slot="thread-summary-panel-item-label"]',el),'Summary item label'));
                  const entry=one(items.filter(el=>itemName(el)==='agent-os'),'scoped Summary environment entry');
                  const desktop=one(items.filter(el=>itemName(el)==='Desktop'),'Summary Desktop item');
                  const content=entry.parentElement;
                  if(content?.tagName!=='DIV'||desktop.parentElement!==content||!section.contains(content)||header.contains(content))
                    throw Error('unexpected Summary Environment content');
                  return entry;
                };
                const entry=summaryEntry();await authorize('open-fresh-environment');idle();
                if(summaryEntry()!==entry)throw Error('Summary environment entry changed');
                click(entry);summaryTransition=true;
              }
            }
            // Only the Summary surface opened above may wait for convergence.
            // The no-Sources settled shape is bounded from the observed initial
            // Summary; Loading branch is accepted only while waiting, never ready.
            const transitionClear=()=>{
              guard();
              const dialogs=all('[role="dialog"]');if(!dialogs.length)return true;
              if(!summaryTransition||dialogs.length!==1)throw Error('unexpected or ambiguous fresh transition dialog');
              const buttons=all('button',dialogs[0]),names=buttons.map(label);
              const branchNames=['agent-os \u00b7 work','agent-os \u00b7 work +0 -0','Loading branch\u2026 +0 -0'];
              const suffix=['Environment','agent-os','Desktop'];
              const sources=['Sources','Attach files or connect apps','View all'];
              const expected=['Changes',names[1],...(names.length===8?sources:[]),...suffix];
              if(![5,8].includes(names.length)||!branchNames.includes(names[1])||
                names.some((name,index)=>name!==expected[index])||
                buttons.filter(button=>['Changes','Sources','Environment'].includes(label(button))).some(button=>button.getAttribute('aria-expanded')!=='true'))
                throw Error('unrelated fresh transition dialog');
              return false;
            };
            const panelButton=(panel,name)=>one(all('button',panel).filter(el=>label(el)===name),name);
            const panelState=panel=>{
              guard();
              const repos=all('button[aria-label^="Remove "]',panel);
              if(repos.length!==1||label(repos[0])!=='Remove Amitdvl/agent-os')throw Error('fresh repository mismatch');
              const apply=panelButton(panel,'Apply to this chat');
              const bar=apply.parentElement?.parentElement?.parentElement;
              if(!bar||!panel.contains(bar)||bar.children.length!==2||!bar.lastElementChild.contains(apply)||label(bar.firstElementChild)!=='Started from agent-os'||!disabled(apply))throw Error('fresh restored footer or Apply mismatch');
              return {startedFrom:'agent-os',applyDisabled:true};
            };
            // Modal classification and populated-panel readiness share one wait.
            // Repeat it synchronously after await, immediately before Start, so a
            // panel and modal arriving together cannot bypass the modal guard.
            const readyPanel=()=>{
              guard();
              const panels=all(panelSelector);
              if(panels.length>1)throw Error('ambiguous fresh panel');
              if(!transitionClear()||!panels.length)return null;
              const panel=panels[0],buttons=all('button',panel);
              if(!['Start skill','Apply to this chat'].every(name=>buttons.some(el=>label(el)===name))||
                !all('button[aria-label^="Remove "]',panel).length)return null;
              panelState(panel);panelButton(panel,'Start skill');
              return transitionClear()?panel:null;
            };
            const panel=await wait(readyPanel);
            const start=panelButton(panel,'Start skill');
            if(readyPanel()!==panel)throw Error('fresh panel changed before Start');
            click(start);
            const dialog=await wait(()=>{const dialogs=all('[role="dialog"]');if(dialogs.length>1)throw Error('ambiguous Start modal');return dialogs[0];});
            let closed=false,identified=false;
            try {
              if(label(dialog)!=='Start skill' && !String(dialog.innerText||'').includes('Start skill'))throw Error('unexpected fresh modal');
              identified=true;
              const editors=()=>[dialog,...all('diffs-container',dialog).map(el=>el.shadowRoot).filter(Boolean)].flatMap(root=>all('[role="textbox"][aria-label="Start skill"]',root));
              if(!editors().length)click(one(all('button',dialog).filter(el=>label(el)==='Edit'),'Start Edit'));
              const editor=one(editors(),'fresh Start editor');
              const lines=[...editor.children].map(el=>el.textContent);
              if(!lines.length||lines.some(line=>/[\r\n]/.test(line)))throw Error('unexpected fresh Start layout');
              const startText=logical(lines.join('\n')),startHash=await hashText(startText);
              guard();
              if(startHash!==p.hash||startText!==logical(p.text))throw Error('fresh Start mismatch');
              Object.assign(result,{startHash,startText,...panelState(panel)});
              click(one(all('button',dialog).filter(el=>label(el)==='Cancel'),'Start Cancel'));
              closed=true;await wait(()=>!dialog.isConnected);panelState(panel);
            } finally {
              // Cancel only the exact modal opened above, and only while ownership
              // is still current. User activity leaves the user's state intact.
              if(identified&&!closed&&active===current&&!stopped&&dialog.isConnected) {
                const cancel=all('button',dialog).filter(el=>label(el)==='Cancel');
                if(cancel.length===1)click(cancel[0]);
              }
            }
          }
        } else throw Error('unsupported browser operation');
        guard(); send({type:'result',id:current.id,ok:true,result:{...result,observedTaskUrl:location.href}});
      } catch(error) {
        if(active===current) { try {send({type:'result',id:current.id,ok:false,pending:true,error:String(error.message||error)});}catch{} }
      } finally {current.cleanup(); if(active===current)active=undefined;}
    });
  };
  connect();
})();
