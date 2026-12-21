// Read original native tool envelopes only through the completed turn's visible
// activity disclosures. This adapter never reads assistant summaries or app state.
export async function readPrimaryToolResults(document, {
  taskId, turnId, expected = {status: 1, draft: 1}, requireFullCoverage = true, expiry,
  authorize, cancelled = () => false, now = Date.now, wait
}) {
  const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
  const callId = /^exec-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
  const definitions = {
    status: {label: 'Environment status', tool: 'cloud_environment.environment_status'},
    draft: {label: 'Read environment config draft', tool: 'cloud_environment_onboarding.read_environment_config_draft'},
    commands: {}
  };
  const combinedLaunchers = ['Used Cloud Environment and Cloud Environment Onboarding integrations',
    'Used Cloud Environment Onboarding and Cloud Environment integrations'];
  const launchers = [...combinedLaunchers, ...combinedLaunchers.map(value => value + ', ran a command'),
    'Used Cloud Environment integration', 'Used Cloud Environment integration, ran a command',
    'Used Cloud Environment Onboarding integration'];
  if (!uuid.test(taskId) || !uuid.test(turnId) || !Number.isSafeInteger(expiry) ||
      typeof authorize !== 'function' || typeof requireFullCoverage !== 'boolean' || !expected || Array.isArray(expected) ||
      !Object.keys(expected).length || Object.keys(expected).some(kind => !definitions[kind] ||
        !Number.isSafeInteger(expected[kind]) || expected[kind] < 0) ||
      !Object.values(expected).some(count => count > 0)) throw Error('invalid primary reader binding');
  const binding = JSON.stringify({taskId, turnId, expected, requireFullCoverage, expiry});
  const view = document.defaultView;
  const label = element => String(element.getAttribute('aria-label') || element.innerText || element.textContent || '').replace(/\s+/g, ' ').trim();
  const logical = value => String(value).replace(/\r\n?/g, '\n').replace(/\n$/, '');
  const visible = element => !!element && element.isConnected !== false && element.getClientRects().length > 0 &&
    view.getComputedStyle(element).display !== 'none' && view.getComputedStyle(element).visibility !== 'hidden';
  const all = (root, selector) => [...root.querySelectorAll(selector)].filter(visible);
  const single = (elements, description) => {
    if (elements.length !== 1) throw Error('missing or ambiguous ' + description);
    return elements[0];
  };
  let activity = false, ownedDialog = null;
  const toggles = [];
  const onActivity = event => { if (event.isTrusted) activity = true; };
  const events = ['pointerdown', 'keydown', 'paste', 'beforeinput'];
  const guard = () => {
    if (cancelled() || activity || now() >= expiry ||
        binding !== JSON.stringify({taskId, turnId, expected, requireFullCoverage, expiry})) throw Error('primary read interrupted or expired');
    const location = new URL(document.location.href);
    if (location.origin !== 'https://chatgpt.com' || location.pathname !== '/local/' + taskId ||
        (location.search !== '' && location.search !== '?hostId=local') || location.hash) throw Error('primary task navigated');
  };
  // Authorization and cancellation are checked again after every awaited decision.
  const action = async (element, phase) => {
    guard();
    await authorize(phase);
    guard();
    if (!visible(element) || element.disabled === true || element.getAttribute('aria-disabled') === 'true') throw Error('primary disclosure unavailable');
    element.click();
    guard();
  };
  const transition = async probe => {
    const checked = async () => { guard(); return probe(); };
    if (wait) {
      const result = await wait(checked, Math.max(0, Math.min(15000, expiry - now())));
      guard();
      if (!result) throw Error('primary disclosure transition incomplete');
      return result;
    }
    const deadline = Math.min(expiry, now() + 15000);
    do {
      const result = await checked();
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 100));
    } while (now() < deadline);
    throw Error('primary disclosure transition timed out');
  };
  const dialogs = () => all(document, '[role="dialog"]');
  const rawButtons = root => all(root, 'button').filter(element => label(element) === 'Show raw tool call output');
  const kindOf = element => {
    const tool = Object.keys(definitions).find(kind => definitions[kind].label && label(element) === definitions[kind].label);
    if (tool) return tool;
    // A probe may contain Git/key shell calls that are deliberately outside its
    // requested evidence. A requested command must be an actual native leaf,
    // never a broad Ran activity-group launcher with undisclosed descendants.
    if (!Object.hasOwn(expected, 'commands') || !/^Ran\s+\S/.test(label(element))) return undefined;
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      if (parent.getAttribute('data-transcript-key')?.startsWith('activity-agent-activity-group:')) return undefined;
      if (parent.hasAttribute('data-local-conversation-item-target-ids')) return 'commands';
    }
    return undefined;
  };
  const canonical = value => {
    if (value === null || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  };
  const contentObject = content => {
    if (!Array.isArray(content) || content.length !== 1 || content[0]?.type !== 'text' || typeof content[0].text !== 'string') throw Error('unexpected native content representation');
    return JSON.parse(content[0].text);
  };
  const validate = (rawText, kind, ids) => {
    if (new TextEncoder().encode(rawText).length > 2 * 1024 * 1024) throw Error('native envelope exceeds capture limit');
    const envelope = JSON.parse(rawText);
    const invocation = envelope.invocation;
    if (!callId.test(envelope.callId) || !ids.includes(envelope.callId) ||
        invocation?.server !== 'codex_apps' || invocation?.tool !== definitions[kind].tool ||
        !invocation.arguments || Array.isArray(invocation.arguments) || Object.keys(invocation.arguments).length ||
        !Number.isFinite(envelope.durationMs) || envelope.durationMs < 0 || envelope.result?.type !== 'success') throw Error('native envelope invocation or call identity mismatch');
    const result = envelope.result;
    if (!result.structuredContent || typeof result.structuredContent !== 'object' || Array.isArray(result.structuredContent) ||
        !result.raw || typeof result.raw !== 'object' || !result.raw.structuredContent) throw Error('missing native structured representations');
    const representations = [result.structuredContent, contentObject(result.content), result.raw.structuredContent, contentObject(result.raw.content)];
    if (representations.some(value => canonical(value) !== canonical(representations[0]))) throw Error('native payload representations disagree');
    // This enrolled setup has no secret or variable requirements. Stop before
    // exporting a newly changed, potentially sensitive native configuration.
    for(const name of ['secrets','runtime_variables','outbound_identities']){
      const value=result.structuredContent[name];
      if(value!==undefined&&(!Array.isArray(value)||value.length))throw Error('native configuration scope changed; private review required');
    }
    return envelope;
  };
  // An already expanded leaf is usable only when its visible raw button has a
  // unique DOM ancestor containing this one native tool control, inside its group.
  const existingLeafRaw = (button, group) => {
    for (let parent = button.parentElement; parent && group.contains(parent); parent = parent.parentElement) {
      const controls = all(parent, 'button').filter(kindOf);
      const raw = rawButtons(parent);
      if (controls.length === 1 && controls[0] === button && raw.length === 1) return raw[0];
      if (parent === group) break;
    }
    return null;
  };
  const commandBody = (button, wrapper) => {
    for (let parent = button.parentElement; parent && wrapper.contains(parent); parent = parent.parentElement) {
      const controls = all(parent, 'button').filter(kindOf);
      const bodies = all(parent, '[data-testid="exec-shell-body"]');
      if (controls.length === 1 && controls[0] === button && bodies.length === 1) return {body: bodies[0], scope: parent};
      if (parent === wrapper) break;
    }
    return null;
  };
  guard();
  for (const event of events) document.addEventListener(event, onActivity, true);
  try {
    guard();
    if (dialogs().length) throw Error('unrelated dialog already open');
    if (all(document, 'button').some(button => /^(Stop|Stop generating)$/.test(label(button)) &&
        !button.disabled && button.getAttribute('aria-disabled') !== 'true')) throw Error('turn is still active');
    const turn = single(all(document, '[data-content-search-turn-key]').filter(element =>
      element.getAttribute('data-content-search-turn-key') === turnId), 'bound completed turn');
    const transcript = single(all(turn, '[data-turn-transcript]'), 'bound turn transcript');
    const worked = all(transcript, 'button').filter(button => /^Worked for\s+\S.*$/.test(label(button)));
    if (worked.length > 1) throw Error('ambiguous completed activity disclosure');
    if (worked.length && !all(transcript, '[data-transcript-key]').length) {
      await action(worked[0], 'primary:open-activity');
      toggles.push(worked[0]);
      await transition(() => all(transcript, '[data-transcript-key]').length);
    }
    const groups = all(transcript, '[data-transcript-key]').filter(element =>
      element.getAttribute('data-transcript-key').startsWith('activity-agent-activity-group:'));
    if (!groups.length) throw Error('missing native activity groups');
    const seenGroups = new Set(), seenCalls = new Set(), records = [], counts = {status: 0, draft: 0, commands: 0};
    const groupInventories = new Map(), capturedWrappers = new Map(), capturedControls = [];
    const nativeGroup = element => {
      for (let parent = element.parentElement; parent && parent !== transcript; parent = parent.parentElement)
        if (parent.getAttribute('data-transcript-key')?.startsWith('activity-agent-activity-group:')) return parent;
      return null;
    };
    const targetIds = wrapper => {
      const ids = wrapper.getAttribute('data-local-conversation-item-target-ids').trim().split(/\s+/);
      if (!ids.length || ids.some(id => !callId.test(id)) || new Set(ids).size !== ids.length) throw Error('invalid native target inventory');
      return ids;
    };
    // Only public target-ID attributes are read for collapsed descendants. Their
    // hidden result contents are never consumed or credited as captured proof.
    const inventory = (group, firstCall) => [...new Set([firstCall,
      ...[...group.querySelectorAll('[data-local-conversation-item-target-ids]')]
        .filter(wrapper => nativeGroup(wrapper) === group).flatMap(targetIds)])].sort();
    const captured = (wrapper, button, kind, id) => {
      if (!capturedWrappers.has(wrapper)) capturedWrappers.set(wrapper, new Set());
      capturedWrappers.get(wrapper).add(id);
      capturedControls.push({wrapper, button, kind});
    };
    for (const group of groups) {
      guard();
      const groupKey = group.getAttribute('data-transcript-key');
      const identity = JSON.parse(groupKey.slice('activity-agent-activity-group:'.length));
      if (!Array.isArray(identity) || identity.length !== 3 || identity[0] !== taskId || identity[1] !== turnId ||
          !callId.test(identity[2]) || seenGroups.has(groupKey)) throw Error('foreign or ambiguous activity identity');
      seenGroups.add(groupKey);
      let controls = all(group, 'button').filter(kindOf);
      if (!controls.some(control => kindOf(control) !== 'commands')) {
        const launch = all(group, 'button').filter(button => launchers.includes(label(button)));
        if (launch.length > 1) throw Error('ambiguous native integration disclosure');
        if (launch.length) {
          await action(launch[0], 'primary:open-integration');
          toggles.push(launch[0]);
          controls = await transition(() => {
            const found = all(group, 'button').filter(kindOf);
            return found.length ? found : null;
          });
        }
      }
      if (!controls.length) {
        if (expected.commands > 0 && all(group, 'button').some(button => /^Ran\s+\S/.test(label(button))))
          throw Error('unrecognized collapsed command activity; native leaf call wrapper required');
        if (requireFullCoverage) throw Error('unrecognized or undisclosed native activity group');
        continue;
      }
      if (requireFullCoverage) groupInventories.set(groupKey, inventory(group, identity[2]));
      const wrappers = all(group, '[data-local-conversation-item-target-ids]');
      const groupIds = wrappers.flatMap(element => element.getAttribute('data-local-conversation-item-target-ids').trim().split(/\s+/));
      if (!groupIds.length || groupIds.some(id => !callId.test(id)) || !groupIds.includes(identity[2])) throw Error('missing or invalid activity call membership');
      for (const button of controls) {
        guard();
        const kind = kindOf(button);
        if (!(kind in expected) || ++counts[kind] > expected[kind]) throw Error('unexpected native tool count');
        // Bind to the nearest native result wrapper rather than its assistant text.
        let wrapper = button.parentElement;
        while (wrapper && wrapper !== group && !wrapper.hasAttribute('data-local-conversation-item-target-ids')) wrapper = wrapper.parentElement;
        if (!wrapper || !wrapper.hasAttribute('data-local-conversation-item-target-ids')) throw Error('unbound native tool control');
        const ids = wrapper.getAttribute('data-local-conversation-item-target-ids').trim().split(/\s+/);
        if (!ids.length || ids.some(id => !callId.test(id)) || new Set(ids).size !== ids.length) throw Error('invalid native leaf call membership');
        if (kind === 'commands') {
          // The displayed Ran label may truncate the command. Only the expanded
          // native code leaves supply the exact command and captured stdout.
          if (ids.length !== 1) throw Error('ambiguous native command call membership');
          let leaf = commandBody(button, wrapper);
          if (!leaf) {
            await action(button, 'primary:open-command');
            toggles.push(button);
            leaf = await transition(() => commandBody(button, wrapper));
          }
          const codes = all(leaf.body, 'code');
          const copies = all(leaf.scope, 'button');
          const success = all(leaf.scope, '*').filter(element => element.children.length === 0 && label(element) === 'Success');
          if (codes.length !== 2 || copies.filter(element => label(element) === 'Copy command').length !== 1 ||
              copies.filter(element => label(element) === 'Copy output').length !== 1 || success.length !== 1 ||
              codes.some(code => code.getAttribute('aria-busy') === 'true')) throw Error('incomplete native command result');
          const command = codes[0].textContent, output = codes[1].textContent;
          if (typeof command !== 'string' || !command.trim() || typeof output !== 'string' || !output.trim() ||
              logical(codes[0].innerText ?? command) !== logical(command) || logical(codes[1].innerText ?? output) !== logical(output) ||
              new TextEncoder().encode(command + output).length > 2 * 1024 * 1024 ||
              /\u2026|\[(?:\.\.\.|output )?truncated\]|output truncated|tokens truncated/i.test(command + '\n' + output)) throw Error('missing or truncated native command text');
          if (seenCalls.has(ids[0])) throw Error('duplicate native call');
          seenCalls.add(ids[0]);
          captured(wrapper, button, kind, ids[0]);
          records.push({kind, taskId, turnId, groupKey, groupCallIds: ids, callId: ids[0], command, output,
            commandLogicalText: codes[0].innerText ?? command, outputLogicalText: codes[1].innerText ?? output, success: true});
          continue;
        }
        let rawButton = existingLeafRaw(button, group);
        if (!rawButton) {
          const before = new Set(rawButtons(group));
          await action(button, 'primary:open-' + kind);
          toggles.push(button);
          rawButton = await transition(() => {
            const fresh = rawButtons(group).filter(element => !before.has(element));
            if (fresh.length > 1) throw Error('ambiguous native raw disclosure');
            return fresh[0];
          });
        }
        if (dialogs().length) throw Error('unexpected dialog before native raw read');
        await action(rawButton, 'primary:open-raw-' + kind);
        const title = 'Raw codex_apps.' + definitions[kind].tool + ' tool call output';
        const dialog = await transition(() => {
          const found = dialogs();
          if (found.length > 1 || (found.length === 1 && found[0].getAttribute('aria-label') !== title)) throw Error('foreign raw tool dialog');
          return found[0];
        });
        ownedDialog = dialog;
        guard();
        const code = single(all(dialog, 'code'), 'complete native raw JSON');
        const rawText = code.textContent;
        if (typeof rawText !== 'string' || !rawText.trim() || code.getAttribute('aria-busy') === 'true' ||
            logical(code.innerText ?? rawText) !== logical(rawText)) throw Error('missing or incomplete raw envelope');
        const envelope = validate(rawText, kind, ids);
        if (seenCalls.has(envelope.callId)) throw Error('duplicate native call');
        seenCalls.add(envelope.callId);
        captured(wrapper, button, kind, envelope.callId);
        records.push({kind, taskId, turnId, groupKey, groupCallIds: ids, callId: envelope.callId,
          dialogTitle: title, rawText, logicalText: code.innerText ?? rawText, envelope});
        await action(single(all(dialog, 'button').filter(element => label(element) === 'Close dialog'), 'owned raw Close dialog'), 'primary:close-raw');
        await transition(() => !visible(dialog));
        ownedDialog = null;
      }
    }
    if (Object.keys(expected).some(kind => counts[kind] !== expected[kind])) throw Error('required native tool count mismatch');
    let coverage = {complete: false};
    if (requireFullCoverage) {
      const nativeIds = new Set();
      const everyGroup = [...turn.querySelectorAll('[data-transcript-key]')].filter(element =>
        element.getAttribute('data-transcript-key').startsWith('activity-agent-activity-group:'));
      if (everyGroup.length !== seenGroups.size) throw Error('undisclosed or changed native activity group');
      for (const group of everyGroup) {
        const key = group.getAttribute('data-transcript-key'), identity = JSON.parse(key.slice('activity-agent-activity-group:'.length));
        if (!visible(group) || !seenGroups.has(key) || !groupInventories.has(key) ||
            canonical(inventory(group, identity[2])) !== canonical(groupInventories.get(key))) throw Error('native target inventory changed during read');
        for (const id of groupInventories.get(key)) {
          if (nativeIds.has(id)) throw Error('native target ID belongs to multiple activity groups');
          nativeIds.add(id);
        }
      }
      for (const wrapper of turn.querySelectorAll('[data-local-conversation-item-target-ids]')) {
        const group = nativeGroup(wrapper);
        if (!group || !seenGroups.has(group.getAttribute('data-transcript-key'))) throw Error('unattributed native target wrapper');
        const ids = targetIds(wrapper);
        // Aggregate wrappers can repeat their descendant IDs. Every terminal
        // native wrapper must itself have been captured, including shared leaves.
        if (!wrapper.querySelectorAll('[data-local-conversation-item-target-ids]').length &&
            ids.some(id => !capturedWrappers.get(wrapper)?.has(id))) throw Error('unaccounted native target activity');
      }
      if (nativeIds.size !== seenCalls.size || [...nativeIds].some(id => !seenCalls.has(id)) ||
          capturedControls.some(({wrapper, button, kind}) => !visible(button) || !wrapper.contains(button) || kindOf(button) !== kind))
        throw Error('native target coverage is incomplete or changed');
      coverage = {complete: true, targetIds: [...nativeIds].sort(), groupKeys: [...seenGroups]};
    }
    guard();
    return {taskId, turnId, expected: {...expected}, coverage, records};
  } finally {
    // Trusted user interaction/cancellation transfers control immediately. Never
    // close a dialog or disclosure after ownership is lost, even for cleanup.
    try {
      guard();
      if (ownedDialog && visible(ownedDialog) && dialogs().length === 1 && dialogs()[0] === ownedDialog) {
        const close = all(ownedDialog, 'button').filter(element => label(element) === 'Close dialog');
        if (close.length === 1) await action(close[0], 'primary:close-raw');
      }
      if (!dialogs().length) {
        for (const toggle of toggles.reverse()) if (visible(toggle)) await action(toggle, 'primary:restore-disclosure');
      }
    } finally {
      for (const event of events) document.removeEventListener(event, onActivity, true);
    }
  }
}
