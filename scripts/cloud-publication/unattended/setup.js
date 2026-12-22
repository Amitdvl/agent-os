// DOM-only adapter for the dedicated setup task. It never uses product state,
// storage, network requests, chat text, or the ordinary Update environment route.
// The caller includes this reviewed map in plan.settingsSelectors when bundling
// setupOperation alone. Empty settings use public leaf markers, never contents.
export const defaultSettingsSelectors = {
  description: {selector:'textarea[placeholder="Describe when to use this environment"]', read:'value'},
  branch: {selector:'span[title="main"]', read:'text'},
  privacy: {selector:'button[aria-haspopup="menu"]', exactText:'Only me', read:'text'},
  install: {selector:'span', exactText:'Not set', read:'text'},
  publicInternet: {selector:'button[role="switch"][aria-label="Allow unrestricted internet access"]', read:'checked'},
  packageDomains: {selector:'button[role="switch"][aria-label="Allow package manager domains"]', read:'checked'},
  packageDomainsDisabled: {selector:'button[role="switch"][aria-label="Allow package manager domains"]', read:'disabled'},
  gitLimitation: {selector:'button[role="switch"][aria-label="Limit Git access to selected repositories"]', read:'checked'},
  gitLimitationDisabled: {selector:'button[role="switch"][aria-label="Limit Git access to selected repositories"]', read:'disabled'},
  ssh: {selector:'button[role="switch"][aria-label="SSH access"]', read:'checked'},
  extraDomains: {selector:'span', exactText:'No additional domains', leaf:true, read:'empty'},
  httpPorts: {selector:'div', exactText:'No HTTP ports', leaf:true, read:'empty'},
  secrets: {selector:'div', exactText:'No HTTP secrets added', leaf:true, read:'empty'},
  variables: {selector:'div', exactText:'No environment variables added', leaf:true, read:'empty'}
};

export async function setupOperation(document, {
  operation, plan, authorize, cancelled = () => false, now = Date.now,
  wait = async (probe, timeoutMs) => {
    const deadline = Date.now() + timeoutMs;
    do {
      const value = await probe();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 150));
    } while (Date.now() < deadline);
    throw Error('setup transition timed out');
  }
}) {
  // The reviewed plan supplies exact, visible field locators. Each locator has
  // selector and read (text/value/checked/disabled/list/empty); list also has
  // items. Optional exactText and leaf restrict matches before uniqueness.
  // Every semantic field is required, including empty lists and description.
  const fields = ['description', 'branch', 'privacy', 'install', 'publicInternet',
    'packageDomains', 'packageDomainsDisabled', 'gitLimitation',
    'gitLimitationDisabled', 'ssh', 'extraDomains', 'httpPorts', 'secrets', 'variables'];
  const boundPlan = JSON.stringify(plan);
  const normalize = text => String(text).replace(/\s+/g, ' ').trim();
  const logical = text => String(text).replace(/\r\n?/g, '\n').replace(/\n$/, '');
  const view = document.defaultView;
  const visible = el => !!el && el.getClientRects().length > 0 &&
    view.getComputedStyle(el).visibility !== 'hidden' &&
    view.getComputedStyle(el).display !== 'none';
  const text = el => normalize(el.innerText ?? el.textContent ?? '');
  const label = el => normalize(el.getAttribute('aria-label') || el.innerText || el.textContent || '');
  const all = (root, selector) => [...root.querySelectorAll(selector)].filter(visible);
  const single = (items, name) => {
    if (items.length !== 1) throw Error('missing or ambiguous ' + name);
    return items[0];
  };
  const button = (root, name) => single(all(root, 'button').filter(el => label(el) === name), name);
  const disabled = el => el.disabled === true || el.getAttribute('aria-disabled') === 'true';
  const modals = () => all(document, '[role="dialog"]').filter(el => el.getAttribute('aria-modal') !== 'false');
  const digest = async value => [...new Uint8Array(await view.crypto.subtle.digest(
    'SHA-256', new TextEncoder().encode(value)))].map(n => n.toString(16).padStart(2, '0')).join('');
  let activity = 0;
  let ownInsertion = false;
  let editorForInsertion;
  const activityListener = event => {
    if (event.isTrusted && !(ownInsertion && event.type === 'beforeinput' && event.target === editorForInsertion)) activity++;
  };
  const events = ['pointerdown', 'keydown', 'paste', 'beforeinput'];
  for (const event of events) document.addEventListener(event, activityListener, true);
  const initialActivity = activity;
  const guard = () => {
    const actual = new URL(document.location.href);
    const expected = new URL(plan.task);
    const validQuery = actual.search === '' || actual.search === '?hostId=local';
    if (JSON.stringify(plan) !== boundPlan || actual.origin !== expected.origin || actual.pathname !== expected.pathname || !validQuery || actual.hash ||
        cancelled() || activity !== initialActivity || now() >= plan.expiry) throw Error('setup interrupted or expired');
    // Readiness and native authorization can yield while another turn starts.
    // Every click, editor action and guarded read must recheck the live control.
    if (all(document, 'button').some(el => /^(Stop|Stop generating)$/.test(label(el)) && !disabled(el)))
      throw Error('active setup turn');
  };
  const click = el => {
    guard();
    if (!visible(el) || disabled(el)) throw Error('setup control disabled');
    el.click();
  };
  const panel = () => single(all(document, '[role="tabpanel"][aria-label="Cloud environment"]'), 'Cloud environment panel');
  const footer = scope => {
    const apply = button(scope, 'Apply to this chat');
    const bar = apply.parentElement?.parentElement?.parentElement;
    if (!bar || !scope.contains(bar) || bar.children.length !== 2 || !bar.lastElementChild.contains(apply))
      throw Error('unexpected setup footer');
    const save = single(all(bar, 'button').filter(el =>
      ['Save for future chats', 'Publishing…', 'Publishing...'].includes(label(el))), 'dedicated publication control');
    return {apply, save, saveLabel: label(save), state: text(bar.firstElementChild), bar};
  };
  const readSettings = scope => {
    const repos = all(scope, 'button[aria-label^="Remove "]');
    if (repos.length !== 1 || label(repos[0]) !== 'Remove Amitdvl/agent-os') throw Error('wrong setup repository');
    const value = {};
    for (const key of fields) {
      const field = plan.settingsSelectors[key];
      if (!field || typeof field.selector !== 'string') throw Error('missing setup field ' + key);
      const node = single(all(scope, field.selector).filter(el =>
        (field.leaf !== true || el.children.length === 0) &&
        (field.exactText === undefined || text(el) === field.exactText)), key);
      if (field.read === 'text') value[key] = text(node);
      else if (field.read === 'value') {
        if (typeof node.value !== 'string') throw Error('invalid setup value ' + key);
        value[key] = node.value;
      } else if (field.read === 'checked') {
        const checked = node.getAttribute('aria-checked');
        if (checked === 'true' || checked === 'false') value[key] = checked === 'true';
        else if (typeof node.checked === 'boolean') value[key] = node.checked;
        else throw Error('invalid setup toggle ' + key);
      } else if (field.read === 'disabled') value[key] = disabled(node);
      else if (field.read === 'list' && typeof field.items === 'string') value[key] = all(node, field.items).map(text);
      else if (field.read === 'empty' && typeof field.exactText === 'string' && field.leaf === true) value[key] = [];
      else throw Error('unsupported setup field ' + key);
    }
    if (value.branch !== 'main' || value.privacy !== 'Only me' || value.install !== 'Not set')
      throw Error('wrong setup branch, privacy or Install');
    return value;
  };
  const settings = async scope => {
    const value = readSettings(scope);
    const serialized = JSON.stringify(value);
    const hash = await digest(serialized);
    guard();
    if (hash !== plan.settingsHash) throw Error('setup settings drift');
    return {settings: value, settingsHash: hash};
  };
  const state = async (allowed, allowModal = false) => {
    guard();
    const scope = panel();
    if (/Environment changed|Load latest base/.test(text(scope))) throw Error('setup base changed');
    const f = footer(scope);
    if (!allowed.includes(f.state) || (!allowModal && modals().length)) throw Error('unexpected setup state');
    return {scope, ...f, ...await settings(scope)};
  };
  const permit = async (phase, allowed, check) => {
    const before = await state(allowed, phase === 'edit-start' || phase === 'save-start');
    if (await authorize(phase) === false) throw Error('setup authorization denied');
    guard();
    const after = await state(allowed, phase === 'edit-start' || phase === 'save-start');
    await check?.(after);
    if (after.settingsHash !== before.settingsHash) throw Error('setup settings changed during authorization');
    const authorizedPanelText = after.scope.textContent;
    const authorizedControls = [disabled(after.apply),disabled(after.save)];
    const authorizedModals = modals();
    const authorizedEditors = authorizedModals.flatMap(editorFields);
    const authorizedTexts = authorizedEditors.map(editorText);
    // Modal inspection may await hashing and rendering. Recheck machine authority
    // after those reads so a revoked or retired writer cannot perform the click.
    if (await authorize(phase) === false) throw Error('setup authorization denied');
    guard();
    // Do not await between this exact DOM recheck and the caller's write.
    // A native authority round trip may allow another product update to render.
    const scope = panel(), current = footer(scope), dialogs = modals();
    const editors = dialogs.flatMap(editorFields);
    if (scope !== after.scope || current.apply !== after.apply || current.save !== after.save ||
        disabled(current.apply)!==authorizedControls[0] || disabled(current.save)!==authorizedControls[1] ||
        current.state !== after.state || !allowed.includes(current.state) ||
        /Environment changed|Load latest base/.test(text(scope)) ||
        scope.textContent !== authorizedPanelText ||
        JSON.stringify(readSettings(scope)) !== JSON.stringify(after.settings) ||
        dialogs.length !== authorizedModals.length || dialogs.some((value,i)=>value!==authorizedModals[i]) ||
        editors.length !== authorizedEditors.length || editors.some((value,i)=>value!==authorizedEditors[i] || editorText(value)!==authorizedTexts[i]))
      throw Error('setup changed during final authorization');
    return after;
  };
  const transition = probe => wait(async () => { guard(); return probe(); }, Math.min(120000, plan.expiry - now()));
  const editorFields = dialog => {
    const roots = [dialog, ...all(dialog, 'diffs-container').map(el => el.shadowRoot).filter(Boolean)];
    return roots.flatMap(root => all(root, '[role="textbox"][aria-label="Start skill"]'));
  };
  const editorText = field => {
    const lines = [...field.children].map(el => el.textContent);
    if (!lines.length || lines.some(line => /[\r\n]/.test(line))) throw Error('unexpected Start line layout');
    return logical(lines.join('\n'));
  };
  const openStart = async () => {
    if (modals().length) throw Error('unexpected setup modal');
    click(button(panel(), 'Start skill'));
    const dialog = await transition(() => {
      const dialogs = modals();
      if (dialogs.length > 1) throw Error('unexpected setup modal');
      return dialogs.length === 1 ? dialogs[0] : null;
    });
    if (label(dialog) !== 'Start skill' && !text(dialog).includes('Start skill')) throw Error('wrong setup dialog');
    if (!editorFields(dialog).length) click(button(dialog, 'Edit'));
    const field = await transition(() => {
      const candidates = editorFields(dialog);
      if (candidates.length > 1) throw Error('ambiguous Start editor');
      return candidates[0]?.children.length ? candidates[0] : null;
    });
    return {dialog, field};
  };
  const closeStart = async dialog => {
    click(button(dialog, 'Cancel'));
    await transition(() => !dialog.isConnected);
  };
  const readStart = async () => {
    const {dialog, field} = await openStart();
    const startText = editorText(field);
    const hash = await digest(startText);
    guard();
    await closeStart(dialog);
    return {startText, hash};
  };
  try {
    if (!['inspect', 'apply-start', 'publish'].includes(operation) || typeof authorize !== 'function' ||
        !plan || !/^https:\/\/chatgpt\.com\/local\/[a-f0-9-]{36}$/.test(plan.task) ||
        !Number.isSafeInteger(plan.expiry) || !/^[a-f0-9]{64}$/.test(plan.hash) ||
        !/^[a-f0-9]{64}$/.test(plan.previousHash) || !/^[a-f0-9]{64}$/.test(plan.settingsHash) ||
        !plan.settingsSelectors || typeof plan.text !== 'string' || plan.text.length > 8192)
      throw Error('invalid setup plan');
    guard();
    if (await digest(logical(plan.text)) !== plan.hash) throw Error('Start plan hash mismatch');
    // A newly owned tab can connect before the exact setup launcher hydrates.
    // Wait within the existing expiry; never guess another control or dismiss
    // a modal. The observed Summary has one or two identical launchers.
    const discoverSetup = () => {
      guard();
      if (modals().length) throw Error('unexpected setup modal');
      const panels = all(document, '[role="tabpanel"][aria-label="Cloud environment"]');
      if (panels.length > 1) throw Error('ambiguous Cloud environment panel');
      if (panels.length) return {scope:panels[0]};
      const triggers = all(document, 'button').filter(el => label(el) === 'Open environment panel');
      if (triggers.length > 2) throw Error('ambiguous dedicated setup launcher');
      return triggers.length ? {triggers} : null;
    };
    const ready = await transition(discoverSetup);
    if (!ready.scope) {
      // Recheck synchronously after the awaited readiness result, before click.
      const current = discoverSetup();
      if (!current?.triggers || current.triggers.length !== ready.triggers.length ||
          current.triggers.some((el, i) => el !== ready.triggers[i]))
        throw Error('dedicated setup launcher changed');
      click(current.triggers[0]);
      await transition(() => discoverSetup()?.scope);
    }
    const cleanStates = ['All changes saved', 'Draft saved · Not published'];
    const initialStates = operation === 'publish' ? cleanStates : [...cleanStates, 'Published'];
    let current = await state(initialStates);
    if (!disabled(current.apply)) throw Error('setup has pending edits');
    const before = await readStart();
    if (before.hash !== plan.previousHash && before.hash !== plan.hash) throw Error('Start drift');
    if (operation === 'apply-start' && before.hash !== plan.hash) {
      const {dialog, field} = await openStart();
      await permit('edit-start', initialStates, () => {
        if (modals().length !== 1 || !dialog.isConnected || editorText(field) !== before.startText) throw Error('Start editor drift');
      });
      guard();field.focus();
      const root = field.getRootNode();
      const selection = root.getSelection?.() ?? view.getSelection();
      guard();selection.selectAllChildren(field);
      if ((root.activeElement ?? document.activeElement) !== field || !selection.rangeCount ||
          !field.contains(selection.getRangeAt(0).commonAncestorContainer)) throw Error('Start editor focus');
      guard();
      ownInsertion = true;
      editorForInsertion = field;
      try {
        if (!document.execCommand('insertText', false, logical(plan.text))) throw Error('Start insertion failed');
      } finally { ownInsertion = false; }
      if (editorText(field) !== logical(plan.text)) throw Error('Start insertion readback failed');
      await permit('save-start', initialStates, () => {
        if (modals().length !== 1 || !dialog.isConnected || editorText(field) !== logical(plan.text)) throw Error('Start editor drift');
      });
      click(button(dialog, 'Save'));
      await transition(() => !dialog.isConnected);
      current = await state(['1 change']);
      if (disabled(current.apply)) throw Error('Start Apply unavailable');
      const pending = await readStart();
      if (pending.hash !== plan.hash) throw Error('pending Start drift');
      current = await permit('apply-start', ['1 change'], async f => {
        if (disabled(f.apply)) throw Error('Start Apply unavailable');
        if ((await readStart()).hash !== plan.hash) throw Error('pending Start drift');
      });
      if (disabled(current.apply)) throw Error('Start Apply unavailable');
      click(current.apply);
      await transition(async () => {
        if (modals().length) throw Error('unexpected Apply modal');
        const f = footer(panel());
        return cleanStates.includes(f.state) && disabled(f.apply);
      });
    }
    current = await state(initialStates);
    if (!disabled(current.apply)) throw Error('setup has pending edits');
    const verified = await readStart();
    if (operation !== 'inspect' && verified.hash !== plan.hash) throw Error('new Start not applied');
    let witness = null;
    if (operation === 'publish') {
      current = await permit('publish', cleanStates, async f => {
        if (!disabled(f.apply) || disabled(f.save)) throw Error('snapshot publication unavailable');
        if ((await readStart()).hash !== plan.hash) throw Error('Start changed during publication authorization');
      });
      if (!disabled(current.apply) || disabled(current.save)) throw Error('snapshot publication unavailable');
      // The caller must journal this authorization durably. This function has
      // no retry and contains exactly one snapshot-publication click.
      click(current.save);
      const observations = [];
      const controls = [];
      await transition(() => {
        if (modals().length) throw Error('unexpected publication modal');
        const f = footer(panel());
        if (f.state !== observations.at(-1)) observations.push(f.state);
        const observation = {footer:f.state, saveLabel:f.saveLabel,
          saveDisabled:disabled(f.save), applyDisabled:disabled(f.apply)};
        if (JSON.stringify(observation) !== JSON.stringify(controls.at(-1))) controls.push(observation);
        const publishing = ['Publishing…', 'Publishing...'].includes(f.saveLabel) && disabled(f.save) &&
          disabled(f.apply) && /^\d{2,}:\d{2}(?::\d{2})? elapsed$/.test(f.state);
        const published = f.state === 'Published' && f.saveLabel === 'Save for future chats' &&
          disabled(f.save) && disabled(f.apply);
        if (!publishing && !published && !(cleanStates.includes(f.state) && f.saveLabel === 'Save for future chats'))
          throw Error('unexpected publication state');
        return published;
      });
      current = await state(['Published']);
      const after = await readStart();
      if (after.hash !== plan.hash) throw Error('published Start drift');
      witness = {states: observations, controls, published: true, saveDisabled: true, applyDisabled: true};
    }
    guard();
    return {operation, task: plan.task, ...verified, settings: current.settings,
      settingsHash: current.settingsHash, footer: current.state,
      applyDisabled: disabled(current.apply), saveDisabled: disabled(current.save), witness};
  } finally {
    for (const event of events) document.removeEventListener(event, activityListener, true);
  }
}
