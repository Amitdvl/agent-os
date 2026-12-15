// Isolated world. Never receive page messages, read storage, or inspect chat text.
(() => {
  const here = () => location.href === task || location.href === task + '?hostId=local';
  const visible = el => el.getClientRects().length && getComputedStyle(el).visibility === 'visible';
  const one = (selector, label, root = document) => {
    const candidates = [...root.querySelectorAll(selector)].filter(el => visible(el) &&
      (el.getAttribute('aria-label') || el.innerText).trim() === label);
    if (candidates.length !== 1) throw Error('control');
    return candidates[0];
  };
  const button = (name, root) => one('button', name, root);
  const modal = () => [...document.querySelectorAll('[role=dialog]')]
    .filter(el => visible(el) && el.getAttribute('aria-modal') !== 'false');
  function startField(dialog) {
    const roots = [dialog, ...Array.from(dialog.querySelectorAll('diffs-container'), el => el.shadowRoot).filter(Boolean)];
    const fields = roots.flatMap(root => [...root.querySelectorAll('[role=textbox][aria-label="Start skill"]')]).filter(visible);
    if (fields.length !== 1 || !fields[0].children.length) throw Error('editor');
    return fields[0];
  }
  const click = el => {
    if (!here() || el.disabled || el.getAttribute('aria-disabled') === 'true') throw Error('held');
    el.click();
  };
  async function wait(find, attempts = 50) {
    for (let i = 0; i < attempts; i++) {
      if (!here()) throw Error('navigation');
      try { return find(); } catch { await new Promise(done => setTimeout(done, 150)); }
    }
    throw Error('timeout');
  }
  function panel() {
    const repo = button('Remove Amitdvl/agent-os');
    const skill = button('Start skill');
    let root = repo.parentElement;
    while (root && !root.contains(skill)) root = root.parentElement;
    if (!root || root === document.body ||
        root.querySelectorAll('button[aria-label^="Remove "]').length !== 1) throw Error('scope');
    return skill;
  }
  const saved = () => [...document.querySelectorAll('[role=status]')].some(el =>
    visible(el) && el.textContent.replace(/\s+/g,' ').trim() === 'Updated agent-os for future chats');
  async function inspect(request, session, plan = null) {
    const start = activity;
    const assertActive = () => {
      if (!here() || start !== activity || !session.live || Date.now() >= request.expiry) throw Error('interrupted');
    };
    assertActive();
    const footer = expected => {
      assertActive();
      const apply = button('Apply to this chat');
      const scope = apply.closest('[role=tabpanel]');
      const bar = apply.parentElement.parentElement;
      if (scope?.getAttribute('aria-label') !== 'Cloud environment' || !scope.contains(panel()) ||
          !scope.contains(bar) || bar.children.length !== 2 || !bar.lastElementChild.contains(apply) ||
          !expected.includes(bar.firstElementChild.innerText.trim()) || modal().length) throw Error('pending changes');
      return {apply,bar};
    };
    const update = (applied = false) => {
      assertActive();
      const {apply,bar} = footer(applied ? ['No pending edits'] : ['No pending edits', 'Started from agent-os']);
      const publish = button('Update environment',bar);
      if (saved() || publish.title !== 'agent-os' || !apply.disabled || publish.disabled ||
          publish.getAttribute('aria-disabled') === 'true') throw Error('scope');
      return publish;
    };
    if (plan && (
          plan.private !== true || plan.branch !== 'main' || plan.repository !== 'Amitdvl/agent-os')) throw Error('scope');
    if (modal().length) throw Error('busy');
    let opened = false;
    if (![...document.querySelectorAll('button')].some(el => visible(el) && el.getAttribute('aria-label') === 'Start skill')) {
      if (document.querySelector('button[aria-label="Close panel"]')) throw Error('busy');
      const sidebar = [...document.querySelectorAll('[role=dialog][aria-modal=false]')]
        .filter(el => visible(el) && el.innerText.includes('Environment') && el.innerText.includes('Desktop'));
      if (sidebar.length > 1) throw Error('ambiguous sidebar');
      const trigger = button('agent-os', sidebar[0] || document);
      if (!sidebar.length) {
        const environment = button('Environment');
        if (environment.compareDocumentPosition(trigger) & Node.DOCUMENT_POSITION_PRECEDING ||
            !(trigger.compareDocumentPosition(button('Desktop')) & Node.DOCUMENT_POSITION_FOLLOWING))
          throw Error('sidebar');
      }
      click(trigger);
      opened = true;
    }
    try {
      const skill = await wait(panel);
      assertActive();
      let ready = false;
      if (plan) update();
      else { try { update(); ready = true; } catch { assertActive(); } }
      click(skill);
      const dialog = await wait(() => {
        const dialogs = modal();
        if (dialogs.length !== 1 || !dialogs[0].innerText.includes('Start skill')) throw Error('dialog');
        return dialogs[0];
      });
      try {
        const editor = await wait(() => startField(dialog));
        const lines = [...editor.children].map(el => el.textContent);
        if (lines.some(s => /[\r\n]/.test(s))) throw Error('lines');
        const bytes = new TextEncoder().encode(lines.join('\n').replace(/\n$/, ''));
        const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
          .map(n => n.toString(16).padStart(2, '0')).join('');
        assertActive();
        if (!plan) return { hash, lines: lines.length, ready };
        if (hash !== plan.previousHash) throw Error('drift');
        if (hash !== plan.hash) {
          await session.authorize(plan.id,'edit');
          if (request.expiry - Date.now() < 294000) throw Error('time budget');
          assertActive();
          const selection = editor.getRootNode().getSelection?.() ?? window.getSelection();
          editor.focus();
          selection.selectAllChildren(editor);
          if (editor.getRootNode().activeElement !== editor || !selection.rangeCount ||
              !editor.contains(selection.getRangeAt(0).commonAncestorContainer)) throw Error('focus');
          assertActive();
          if (!document.execCommand('insertText', false, plan.text)) throw Error('input');
          await wait(() => {
            const value = [...startField(dialog).children].map(el => el.textContent).join('\n').replace(/\n$/, '');
            if (value !== plan.text.replace(/\n$/, '')) throw Error('draft');
            return true;
          });
          assertActive();
          await session.authorize(plan.id,'save');
          if (request.expiry - Date.now() < 280000) throw Error('time budget');
          assertActive();
          click(button('Save', dialog));
          await wait(() => { if (dialog.isConnected) throw Error('saving'); return true; });
        }
      } finally {
        assertActive();
        if (dialog.isConnected) click(button('Cancel', dialog));
        await wait(() => { if (dialog.isConnected) throw Error('closing'); return true; });
        assertActive();
      }
      await wait(() => { if (modal().length) throw Error('closing'); return true; });
      const before = await inspect(request, session);
      if (before.hash !== plan.hash) throw Error('draft');
      assertActive();
      if (plan.hash !== plan.previousHash) {
        // A changed Start must be applied to this task before the publish control appears.
        const singleChange = () => {
          assertActive();
          const {apply,bar} = footer(['1 change']);
          if (!button('Discard edits',bar) || apply.disabled) throw Error('pending changes');
          return apply;
        };
        singleChange();
        await session.authorize(plan.id,'apply');
        if (request.expiry - Date.now() < 260000) throw Error('time budget');
        click(singleChange());
        await wait(() => {
          const target = update(true);
          if (target.disabled)
            throw Error('applying');
          return true;
        }, 550);
        const applied = await inspect(request, session);
        if (applied.hash !== plan.hash) throw Error('applied drift');
        assertActive();
      }
      await session.authorize(plan.id,'update');
      if (request.expiry - Date.now() < 155000) throw Error('time budget');
      click(update(plan.hash !== plan.previousHash));
      await wait(() => {
        if (!saved()) throw Error('receipt');
        return true;
      }, 900);
      assertActive();
      const result = await inspect(request, session);
      if (result.hash !== plan.hash || !button('Apply to this chat').disabled) throw Error('postcheck');
      return { ...result, published: true };
    } finally {
      if (activity === start && opened && here()) {
        await wait(() => { if (modal().length) throw Error('closing'); return true; });
        assertActive();
        panel();
        click(button('Close panel'));
        await wait(() => { if (document.querySelector('button[aria-label="Close panel"]')) throw Error('closing'); return true; });
        assertActive();
      }
    }
  }
  let activity = 0;
  for (const event of ['pointerdown','keydown','paste','beforeinput']) {
    document.addEventListener(event, e => { if (e.isTrusted) activity++; }, true);
  }
  function connect() {
    if (!here() || !chrome.runtime.id) return;
    const port = chrome.runtime.connect({name:'agent-os'});
    port.postMessage({type:'ready',protocol:5});
    let pending;
    const session = {live:true, authorize(id,phase) {
      return new Promise((resolve,reject) => {
        const timer = setTimeout(() => {pending = null; reject(Error('permission timeout'));},2000);
        pending = answer => {
          clearTimeout(timer);
          pending = null;
          if (answer.id === id && answer.phase === phase && answer.ok === true && session.live) resolve();
          else reject(Error('held'));
        };
        port.postMessage({type:'authorize',id,phase});
      });
    }};
    const guard = setInterval(() => {
      if (!here()) { session.live = false; clearInterval(guard); port.disconnect(); }
    }, 5000);
    port.onDisconnect.addListener(() => {
      session.live = false;
      clearInterval(guard);
      void chrome.runtime.lastError;
      setTimeout(connect, 60000);
    });
    let busy = false;
    port.onMessage.addListener(async message => {
      if (message.type === 'permission') { pending?.(message); return; }
      if (!here() || busy || !['inspect','publish'].includes(message.type)) return;
      busy = true;
      try { port.postMessage({type:'editor',id:message.id, ...await inspect(message, session, message.type === 'publish' ? message : null)}); }
      catch (error) { port.postMessage({type:'unavailable',id:message.id,reason:error.message}); }
      finally { busy = false; }
    });
  }
  connect();
})();
