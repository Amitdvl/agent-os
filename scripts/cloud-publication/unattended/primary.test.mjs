import test from 'node:test';
import assert from 'node:assert/strict';
import {readPrimaryToolResults} from './primary.js';

const taskId = '11111111-1111-1111-1111-111111111111';
const turnId = '22222222-2222-2222-2222-222222222222';
const id = number => 'exec-' + String(number).padStart(8, '0') + '-0000-0000-0000-000000000000';
const definitions = {
  status: ['Environment status', 'cloud_environment.environment_status'],
  draft: ['Read environment config draft', 'cloud_environment_onboarding.read_environment_config_draft']
};

// These fixtures model only public DOM attributes, visible disclosures and click
// transitions. No app state, browser internals or tool-summary text is available.
class Element {
  constructor(tag, attributes = {}, text = '') {
    this.tag = tag;
    this.attributes = attributes;
    this.textContent = text;
    this.innerText = text;
    this.children = [];
    this.hidden = false;
    this.isConnected = true;
  }
  append(...children) {
    for (const child of children) { child.parentElement = this; this.children.push(child); }
    return this;
  }
  getAttribute(name) { return this.attributes[name] ?? null; }
  hasAttribute(name) { return name in this.attributes; }
  contains(element) { return element === this || this.children.some(child => child.contains(element)); }
  getClientRects() {
    for (let element = this; element; element = element.parentElement) if (element.hidden || !element.isConnected) return [];
    return [{}];
  }
  querySelectorAll(selector) {
    const match = element => selector === '*' || selector === element.tag || (/^\[([^=\]]+)(?:="([^"]*)")?\]$/.test(selector) && (() => {
      const [, attribute, value] = selector.match(/^\[([^=\]]+)(?:="([^"]*)")?\]$/);
      return element.hasAttribute(attribute) && (value === undefined || element.getAttribute(attribute) === value);
    })());
    return this.children.flatMap(child => [...(match(child) ? [child] : []), ...child.querySelectorAll(selector)]);
  }
  click() { this.clicked = (this.clicked || 0) + 1; this.onClick?.(); }
}
const button = label => new Element('button', {'aria-label': label}, label);

function fixture({kinds = ['status', 'draft'], activityOpen = false, integrationOpen = false,
  expanded = [], mutate, foreignTurn = false, unrelatedDialog = false, duplicateRaw = false,
  active = false, wrapperIds, extraTool = false} = {}) {
  const document = new Element('document'), listeners = new Map(), calls = [], actions = [];
  let reads = 0;
  document.location = {href: 'https://chatgpt.com/local/' + taskId};
  document.defaultView = {getComputedStyle: () => ({display: 'block', visibility: 'visible'})};
  const query = document.querySelectorAll.bind(document);
  document.querySelectorAll = selector => { reads++; return query(selector); };
  document.addEventListener = (name, listener) => listeners.set(name, listener);
  document.removeEventListener = name => listeners.delete(name);
  const turn = new Element('section', {'data-content-search-turn-key': turnId});
  const transcript = new Element('div', {'data-turn-transcript': ''});
  const worked = button('Worked for 53s');
  const group = new Element('div', {'data-transcript-key': 'activity-agent-activity-group:' + JSON.stringify([taskId, foreignTurn ? taskId : turnId, id(1)])});
  const integration = button('Used Cloud Environment and Cloud Environment Onboarding integrations');
  const targets = new Element('div', {'data-local-conversation-item-target-ids': kinds.map((_, index) => id(index + 1)).join(' ')});
  group.hidden = !activityOpen;
  targets.hidden = !integrationOpen;
  worked.onClick = () => { group.hidden = !group.hidden; };
  integration.onClick = () => { targets.hidden = !targets.hidden; };
  document.append(turn.append(transcript.append(worked, group.append(integration, targets))));
  kinds.forEach((kind, index) => {
    if (kind === 'commands') {
      const leaf = new Element('div', {'data-local-conversation-item-target-ids': wrapperIds || id(index + 1)});
      const toolButton = button('Ran node [truncated visible title]');
      const detail = new Element('div'); detail.hidden = !expanded.includes(index);
      const body = new Element('div', {'data-testid': 'exec-shell-body'});
      const commandCode = new Element('code', {}, 'node /workspace/agent-os/exact-reviewed-command.mjs --nonce abc');
      const outputCode = new Element('code', {}, 'BEGIN_abc\neyJvcmlnaW5hbCI6dHJ1ZX0=\nEND_abc\n');
      const success = new Element('span', {}, 'Success');
      body.append(commandCode, outputCode, button('Copy command'), button('Copy output'));
      detail.append(body, success);
      toolButton.onClick = () => { detail.hidden = !detail.hidden; };
      targets.append(leaf.append(toolButton, detail));
      calls.push({leaf, toolButton, detail, body, commandCode, outputCode, success});
      return;
    }
    const [label, tool] = definitions[kind], call = id(index + 1);
    const payload = kind === 'status' ? {source_config_id: 'saved', source_version_id: 'version', observed: index} : {draft_id: 'draft', revision: 1, start_skill: 'complete\nStart', secrets: []};
    const envelope = {callId: call, invocation: {server: 'codex_apps', tool, arguments: {}}, durationMs: 500,
      result: {type: 'success', structuredContent: payload, content: [{type: 'text', text: JSON.stringify(payload)}],
        raw: {structuredContent: payload, content: [{type: 'text', text: JSON.stringify(payload)}]}}};
    mutate?.(envelope, index);
    const leaf = new Element('div', {'data-local-conversation-item-target-ids': wrapperIds || call});
    const toolButton = button(label), detail = new Element('div'), rawButton = button('Show raw tool call output');
    detail.hidden = !expanded.includes(index);
    toolButton.onClick = () => { detail.hidden = !detail.hidden; };
    const dialog = new Element('div', {role: 'dialog', 'aria-label': 'Raw codex_apps.' + tool + ' tool call output'});
    dialog.isConnected = false;
    const code = new Element('code', {}, JSON.stringify(envelope, null, 2));
    const close = button('Close dialog');
    close.onClick = () => { dialog.isConnected = false; };
    dialog.append(code, close);
    rawButton.onClick = () => { dialog.isConnected = true; };
    detail.append(rawButton);
    if (duplicateRaw && index === 0) detail.append(button('Show raw tool call output'));
    targets.append(leaf.append(toolButton, detail));
    document.append(dialog);
    calls.push({envelope, code, leaf, toolButton, detail, rawButton, dialog, close});
  });
  if (extraTool) {
    const leaf = new Element('div', {'data-local-conversation-item-target-ids': id(99)});
    targets.append(leaf.append(button('Environment status')));
  }
  let foreignDialog;
  if (unrelatedDialog) { foreignDialog = new Element('div', {role: 'dialog', 'aria-label': 'User draft'}); document.append(foreignDialog); }
  if (active) document.append(button('Stop'));
  const options = {taskId, turnId, expected: {status: kinds.filter(kind => kind === 'status').length, draft: kinds.filter(kind => kind === 'draft').length,
    commands: kinds.filter(kind => kind === 'commands').length},
    expiry: Date.now() + 10000, authorize: async phase => { actions.push(phase); },
    wait: async probe => { const result = await probe(); if (!result) throw Error('fixture transition incomplete'); return result; }};
  return {document, options, calls, actions, worked, integration, targets, group, listeners, foreignDialog,
    get reads() { return reads; }, activity() { listeners.get('pointerdown')?.({isTrusted: true}); }};
}

test('reads exact original status and draft envelopes, retains raw logical text, restores disclosures', async () => {
  const f = fixture(), result = await readPrimaryToolResults(f.document, f.options);
  assert.deepEqual(result.records.map(record => record.kind), ['status', 'draft']);
  for (let index = 0; index < 2; index++) {
    const record = result.records[index];
    assert.equal(record.taskId, taskId);
    assert.equal(record.turnId, turnId);
    assert.equal(record.callId, id(index + 1));
    assert.equal(record.rawText, f.calls[index].code.textContent);
    assert.equal(record.logicalText, record.rawText);
    assert.deepEqual(record.envelope, f.calls[index].envelope);
    assert.equal(f.calls[index].dialog.isConnected, false);
    assert.equal(f.calls[index].detail.hidden, true);
  }
  assert.equal(f.group.hidden, true);
  assert.equal(f.targets.hidden, true);
  assert.equal(f.worked.clicked, 2);
  assert.equal(f.listeners.size, 0);
});

test('preexpanded activity, integration and two tool leaves remain unchanged', async () => {
  const f = fixture({activityOpen: true, integrationOpen: true, expanded: [0, 1]});
  const result = await readPrimaryToolResults(f.document, f.options);
  assert.equal(result.records.length, 2);
  assert.equal(f.worked.clicked, undefined);
  assert.equal(f.integration.clicked, undefined);
  assert.equal(f.calls[0].toolButton.clicked, undefined);
  assert.equal(f.calls[1].toolButton.clicked, undefined);
  assert.equal(f.calls.every(call => !call.detail.hidden), true);
});

test('fresh reader preserves two ordered original status calls', async () => {
  const f = fixture({kinds: ['status', 'status']});
  const result = await readPrimaryToolResults(f.document, f.options);
  assert.deepEqual(result.records.map(record => record.callId), [id(1), id(2)]);
  assert.deepEqual(result.records.map(record => record.envelope.result.structuredContent.observed), [0, 1]);
});

test('cancellation and expiry refuse before DOM reads or authorization', async () => {
  for (const override of [{cancelled: () => true}, {expiry: Date.now() - 1}]) {
    const f = fixture();
    await assert.rejects(readPrimaryToolResults(f.document, {...f.options, ...override}), /interrupted or expired/);
    assert.equal(f.reads, 0);
    assert.equal(f.actions.length, 0);
  }
});

test('authorization revocation and trusted user activity prevent pending click', async () => {
  for (const mode of ['denial', 'activity', 'cancel']) {
    const f = fixture();
    let cancelled = false;
    const authorize = async () => {
      if (mode === 'denial') throw Error('revoked');
      if (mode === 'activity') f.activity();
      if (mode === 'cancel') cancelled = true;
    };
    await assert.rejects(readPrimaryToolResults(f.document, {...f.options, authorize, cancelled: () => cancelled}), /revoked|interrupted/);
    assert.equal(f.worked.clicked, undefined);
  }
});

test('existing unrelated dialog and active turn are preserved without clicking', async () => {
  for (const options of [{unrelatedDialog: true}, {active: true}]) {
    const f = fixture(options);
    await assert.rejects(readPrimaryToolResults(f.document, f.options), /dialog already open|still active/);
    assert.equal(f.worked.clicked, undefined);
    if (f.foreignDialog) assert.equal(f.foreignDialog.isConnected, true);
  }
});

test('foreign turn, changed task URL and duplicate native counts fail closed', async () => {
  const foreign = fixture({foreignTurn: true});
  await assert.rejects(readPrimaryToolResults(foreign.document, foreign.options), /activity identity/);
  const navigated = fixture(); navigated.document.location.href = 'https://chatgpt.com/local/' + turnId;
  await assert.rejects(readPrimaryToolResults(navigated.document, navigated.options), /task navigated/);
  const duplicate = fixture({extraTool: true});
  await assert.rejects(readPrimaryToolResults(duplicate.document, duplicate.options), /unexpected native tool count/);
});

test('missing expected calls and ambiguous raw disclosures cannot qualify', async () => {
  const missing = fixture({kinds: ['status']});
  await assert.rejects(readPrimaryToolResults(missing.document, {...missing.options, expected: {status: 1, draft: 1}}), /count mismatch/);
  const ambiguous = fixture({duplicateRaw: true});
  await assert.rejects(readPrimaryToolResults(ambiguous.document, ambiguous.options), /ambiguous native raw disclosure/);
  assert.equal(ambiguous.calls[0].dialog.isConnected, false);
});

test('wrong call membership, invocation, arguments and failed results are rejected', async () => {
  const mutations = [envelope => { envelope.callId = id(90); },
    envelope => { envelope.invocation.tool = 'cloud_environment.delete'; },
    envelope => { envelope.invocation.server = 'foreign'; },
    envelope => { envelope.invocation.arguments = {task: 'foreign'}; },
    envelope => { envelope.result.type = 'error'; }];
  for (const mutate of mutations) {
    const f = fixture({mutate});
    await assert.rejects(readPrimaryToolResults(f.document, f.options), /invocation or call identity/);
    assert.equal(f.calls[0].dialog.isConnected, false);
    assert.equal(f.group.hidden, true);
  }
});

test('all four original payload representations must agree', async () => {
  const mutations = [
    envelope => { envelope.result.content[0].text = '{}'; },
    envelope => { envelope.result.raw.structuredContent = {}; },
    envelope => { envelope.result.raw.content = [{type: 'text', text: '{}'}]; },
    envelope => { delete envelope.result.raw.structuredContent; }
  ];
  for (const mutate of mutations) {
    const f = fixture({mutate});
    await assert.rejects(readPrimaryToolResults(f.document, f.options), /representations disagree|missing native/);
    assert.equal(f.calls[0].close.clicked, 1);
  }
});

test('truncated raw JSON and wrong dialog identity fail without closing another dialog', async () => {
  const truncated = fixture(); truncated.calls[0].code.textContent = truncated.calls[0].code.innerText = '{"callId":';
  await assert.rejects(readPrimaryToolResults(truncated.document, truncated.options), SyntaxError);
  assert.equal(truncated.calls[0].dialog.isConnected, false);
  const foreign = fixture(); foreign.calls[0].dialog.attributes['aria-label'] = 'Raw foreign.tool tool call output';
  await assert.rejects(readPrimaryToolResults(foreign.document, foreign.options), /foreign raw tool dialog/);
  assert.equal(foreign.calls[0].dialog.isConnected, true);
  assert.equal(foreign.calls[0].close.clicked, undefined);
});

test('cancellation after raw opening preserves current UI for human takeover', async () => {
  const f = fixture(); let cancelled = false;
  const rawClick = f.calls[0].rawButton.onClick;
  f.calls[0].rawButton.onClick = () => { rawClick(); cancelled = true; };
  await assert.rejects(readPrimaryToolResults(f.document, {...f.options, cancelled: () => cancelled}), /interrupted/);
  assert.equal(f.calls[0].dialog.isConnected, true);
  assert.equal(f.calls[0].close.clicked, undefined);
  assert.equal(f.worked.clicked, 1);
});

test('duplicate envelope call IDs and mutable expected binding cannot qualify', async () => {
  const duplicate = fixture({wrapperIds: id(1) + ' ' + id(2), mutate: (envelope, index) => { if (index === 1) envelope.callId = id(1); }});
  await assert.rejects(readPrimaryToolResults(duplicate.document, duplicate.options), /duplicate native call/);
  const changed = fixture();
  await assert.rejects(readPrimaryToolResults(changed.document, {...changed.options, authorize: async () => { changed.options.expected.status = 2; }}), /interrupted/);
  assert.equal(changed.worked.clicked, undefined);
});

test('hidden unrelated turns and assistant-shaped JSON are never read', async () => {
  const f = fixture();
  const unrelated = new Element('section', {'data-content-search-turn-key': taskId});
  unrelated.querySelectorAll = () => { throw Error('unrelated turn scraped'); };
  // The document query traverses descendants, as a browser selector does, so use
  // a plain unrelated sibling with a throwing text getter instead of app state.
  unrelated.querySelectorAll = Element.prototype.querySelectorAll;
  const assistant = new Element('div', {'data-markdown-text-style': 'assistant-message'});
  Object.defineProperty(assistant, 'textContent', {get() { throw Error('assistant summary scraped'); }});
  unrelated.append(assistant); f.document.append(unrelated);
  assert.equal((await readPrimaryToolResults(f.document, f.options)).records.length, 2);
});

test('collects one exact native command result among two ordered statuses', async () => {
  const f = fixture({kinds: ['status', 'commands', 'status']});
  const result = await readPrimaryToolResults(f.document, f.options);
  assert.deepEqual(result.records.map(record => record.kind), ['status', 'commands', 'status']);
  const command = result.records[1];
  assert.equal(command.callId, id(2));
  assert.equal(command.command, f.calls[1].commandCode.textContent);
  assert.equal(command.output, f.calls[1].outputCode.textContent);
  assert.equal(command.success, true);
  assert.equal(f.calls[1].detail.hidden, true);
  assert.equal(result.coverage.complete,true);
  assert.deepEqual(result.coverage.targetIds,[id(1),id(2),id(3)]);
});

test('already expanded native command remains open without clicking Copy controls', async () => {
  const f = fixture({kinds: ['commands'], activityOpen: true, integrationOpen: true, expanded: [0]});
  // A command-only group has no integration launcher in the native DOM.
  f.group.children = f.group.children.filter(element => element !== f.integration);
  const result = await readPrimaryToolResults(f.document, f.options);
  assert.equal(result.records[0].success, true);
  assert.equal(f.calls[0].toolButton.clicked, undefined);
  assert.equal(f.calls[0].detail.hidden, false);
  assert.equal(f.calls[0].body.querySelectorAll('button').some(element => element.clicked), false);
});

test('native command missing success, extra code, ambiguous call or truncation fails closed', async () => {
  for (const alteration of ['success', 'code', 'call', 'truncated']) {
    const f = fixture({kinds: ['commands']});
    f.group.children = f.group.children.filter(element => element !== f.integration);
    f.targets.hidden = false;
    if (alteration === 'success') f.calls[0].success.textContent = f.calls[0].success.innerText = 'Failed';
    if (alteration === 'code') f.calls[0].body.append(new Element('code', {}, 'extra'));
    if (alteration === 'call') f.calls[0].leaf.attributes['data-local-conversation-item-target-ids'] += ' ' + id(2);
    if (alteration === 'truncated') f.calls[0].outputCode.textContent = 'Output truncated';
    await assert.rejects(readPrimaryToolResults(f.document, f.options), /incomplete native command|ambiguous native command|truncated native command/);
  }
});

test('rendered native text cannot omit part of the raw JSON or command output', async () => {
  const raw = fixture(); raw.calls[0].code.innerText = '{}';
  await assert.rejects(readPrimaryToolResults(raw.document, raw.options), /incomplete raw envelope/);
  const command = fixture({kinds: ['commands']});
  command.group.children = command.group.children.filter(element => element !== command.integration);
  command.targets.hidden = false;
  command.calls[0].outputCode.innerText = 'truncated visible output';
  await assert.rejects(readPrimaryToolResults(command.document, command.options), /truncated native command/);
});

test('a status/draft probe ignores unrequested shell leaves without opening or reading them', async () => {
  const f = fixture({kinds: ['commands', 'status', 'commands', 'draft']});
  for (const index of [0, 2]) {
    Object.defineProperty(f.calls[index].commandCode, 'textContent', {get() { throw Error('unrequested command read'); }});
    Object.defineProperty(f.calls[index].outputCode, 'textContent', {get() { throw Error('unrequested output read'); }});
  }
  const result = await readPrimaryToolResults(f.document, {...f.options, expected: {status: 1, draft: 1}, requireFullCoverage:false});
  assert.deepEqual(result.records.map(record => record.kind), ['status', 'draft']);
  assert.equal(result.coverage.complete,false);
  assert.equal(f.calls[0].toolButton.clicked, undefined);
  assert.equal(f.calls[2].toolButton.clicked, undefined);
  const strict = fixture({kinds: ['status', 'commands', 'commands', 'draft']});
  await assert.rejects(readPrimaryToolResults(strict.document, {...strict.options, expected: {status: 1, draft: 1, commands: 1}}), /unexpected native tool count/);
});

test('both observed integration orders support the observed ran-a-command suffix', async () => {
  for (const label of [
    'Used Cloud Environment and Cloud Environment Onboarding integrations',
    'Used Cloud Environment Onboarding and Cloud Environment integrations',
    'Used Cloud Environment and Cloud Environment Onboarding integrations, ran a command',
    'Used Cloud Environment Onboarding and Cloud Environment integrations, ran a command'
  ]) {
    const f = fixture({kinds: ['status', 'commands', 'draft']});
    f.integration.attributes['aria-label'] = label;
    const result = await readPrimaryToolResults(f.document, {...f.options, expected: {status: 1, draft: 1}, requireFullCoverage:false});
    assert.deepEqual(result.records.map(record => record.kind), ['status', 'draft']);
    assert.equal(f.integration.clicked, 2);
    assert.equal(f.calls[1].toolButton.clicked, undefined);
  }
});

test('observed single Cloud Environment command launcher captures exactly the original three fresh calls',async()=>{
  const f=fixture({kinds:['status','commands','status']});
  f.integration.attributes['aria-label']='Used Cloud Environment integration, ran a command';
  const result=await readPrimaryToolResults(f.document,f.options);
  assert.equal(result.coverage.complete,true);
  assert.deepEqual(result.records.map(row=>row.kind),['status','commands','status']);
  assert.deepEqual(result.coverage.targetIds,[id(1),id(2),id(3)]);
});

test('Codex Tasks launcher and a fourth metadata target never qualify as automatic fresh proof',async()=>{
  for(const expanded of [false,true]) {
    const f=fixture({kinds:['status','commands','status'],integrationOpen:expanded});
    f.integration.attributes['aria-label']='Used Cloud Environment and Codex Tasks integrations, ran a command';
    const metadata=button('Read task metadata');
    f.targets.append(new Element('div',{'data-local-conversation-item-target-ids':id(99)}).append(metadata));
    await assert.rejects(readPrimaryToolResults(f.document,f.options),/unrecognized or undisclosed native activity group|unaccounted native target activity/);
    assert.equal(metadata.clicked,undefined);
    if(!expanded)assert.equal(f.integration.clicked,undefined);
  }
});

test('a collapsed Ran activity launcher cannot substitute for an expanded command leaf', async () => {
  const f = fixture({kinds: ['commands'], activityOpen: true, integrationOpen: false});
  f.integration.attributes['aria-label'] = 'Ran a command';
  // The group launcher deliberately sits outside the native call-ID wrapper.
  // Its expansion contract is unobserved, so the adapter must not click it.
  await assert.rejects(readPrimaryToolResults(f.document, f.options), /unrecognized collapsed command activity/);
  assert.equal(f.integration.clicked, undefined);
  assert.equal(f.calls[0].toolButton.clicked, undefined);
  assert.equal(f.targets.hidden, true);
});

test('strict default rejects the reviewer fourth Edited a file target among status/command/status', async () => {
  const f=fixture({kinds:['status','commands','status']});
  const extra=new Element('div',{'data-local-conversation-item-target-ids':id(99)}).append(button('Edited a file'));
  f.targets.append(extra);
  await assert.rejects(readPrimaryToolResults(f.document,f.options),/unaccounted native target activity/);
  assert.equal(extra.children[0].clicked,undefined);
  assert.equal(f.group.hidden,true);
  assert.equal(f.calls.every(call=>call.detail.hidden),true);
});

test('strict mode rejects hidden or duplicate-ID unknown native leaves without reading their hidden content', async () => {
  for(const variant of ['hidden','duplicate']) {
    const f=fixture({kinds:['status','commands','status']});
    const extra=new Element('div',{'data-local-conversation-item-target-ids':variant==='hidden'?id(99):id(1)});
    const edited=button('Edited a file');extra.append(edited);extra.hidden=variant==='hidden';
    Object.defineProperty(extra,'textContent',{get(){throw Error('hidden native result contents were read');}});
    f.targets.append(extra);
    await assert.rejects(readPrimaryToolResults(f.document,f.options),/unaccounted native target activity/);
    assert.equal(edited.clicked,undefined);
  }
});

test('unknown and undisclosed activity groups cannot disappear from strict turn coverage', async () => {
  for(const hidden of [false,true]) {
    const f=fixture({kinds:['status','commands','status']});
    const unknown=new Element('div',{'data-transcript-key':'activity-agent-activity-group:'+JSON.stringify([taskId,turnId,id(99)])});
    unknown.hidden=hidden;
    const edit=button('Edited a file');unknown.append(edit);f.group.parentElement.append(unknown);
    await assert.rejects(readPrimaryToolResults(f.document,f.options),/unrecognized or undisclosed native activity group|undisclosed or changed native activity group/);
    assert.equal(edit.clicked,undefined);
  }
});

test('native wrappers outside an attributed activity group are refused', async () => {
  for(const outsideTranscript of [false,true]) {
    const f=fixture({kinds:['status','commands','status']});
    const scope=outsideTranscript?f.group.parentElement.parentElement:f.group.parentElement;
    scope.append(new Element('div',{'data-local-conversation-item-target-ids':id(99)}).append(button('Edited a file')));
    await assert.rejects(readPrimaryToolResults(f.document,f.options),/unattributed native target wrapper/);
  }
});

test('a target appearing during the read invalidates the coverage inventory', async () => {
  const f=fixture({kinds:['status','commands','status']});let inserted=false;
  const authorize=async phase=>{
    if(phase==='primary:close-raw'&&!inserted) {
      inserted=true;
      f.targets.append(new Element('div',{'data-local-conversation-item-target-ids':id(99)}).append(button('Edited a file')));
    }
  };
  await assert.rejects(readPrimaryToolResults(f.document,{...f.options,authorize}),/native target inventory changed during read/);
});

test('partial generic collection requires explicit false and cannot claim complete coverage', async () => {
  const full=fixture({kinds:['status','commands','draft']});
  await assert.rejects(readPrimaryToolResults(full.document,{...full.options,expected:{status:1,draft:1}}),/unaccounted native target activity/);
  const partial=fixture({kinds:['status','commands','draft']});
  const result=await readPrimaryToolResults(partial.document,{...partial.options,expected:{status:1,draft:1},requireFullCoverage:false});
  assert.equal(result.records.length,2);
  assert.deepEqual(result.coverage,{complete:false});
  const invalid=fixture();
  await assert.rejects(readPrimaryToolResults(invalid.document,{...invalid.options,requireFullCoverage:'false'}),/invalid primary reader binding/);
  assert.equal(invalid.reads,0);
});
