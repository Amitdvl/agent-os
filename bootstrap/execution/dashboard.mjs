import { createHash } from 'node:crypto';

// Keep unrelated fields from the private ledger out of the exported snapshot.
function project({ id, session, root, updated, version, state, result }) {
  return {
    id, session, root, updated, version,
    request: state.request, tier: state.tier, owner: state.owner,
    requirements: state.requirements.map(({ id, outcome }) => ({ id, outcome })),
    tasks: state.tasks.map(({ id, title, requires, deps, owner, status, evidence, blocker, hold }) =>
      ({ id, title, requires, deps, owner, status, evidence: evidence?.summary,
        blocker: hold ? [hold.kind, hold.reason, hold.owner, hold.next].filter(Boolean).join(' · ') : blocker })),
    status: result.status, ready: result.ready, next: result.next, complete: result.complete,
  };
}

// This function runs inside the offline file. Only create text nodes for ledger values.

function render() {
  const $ = selector => document.querySelector(selector);
  const rows = JSON.parse($('#data').textContent);
  const [search, status, owner] = document.querySelectorAll('input,select');
  const list = $('nav'), main = $('main'), details = $('article');
  const narrow = matchMedia('(max-width: 760px)');
  const storageKey = 'execution-view:' + location.pathname;
  let view = {};
  try { view = JSON.parse(sessionStorage.getItem(storageKey)) || {}; } catch {}
  let selected, inspected, graphObserver;

  function add(parent, tag, text = '', className = '') {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    parent.append(node);
    return node;
  }

  function tone(state) {
    if (['blocked', 'waiting', 'paused'].includes(state)) return 'amber';
    if (['verified', 'complete'].includes(state)) return 'green';
    if (['active', 'ready', 'audit'].includes(state)) return 'blue';
    return '';
  }

  function badge(parent, state) {
    add(parent, 'span', state, 'badge ' + tone(state));
  }

  function expandable(parent, tag, text, limit) {
    const field = add(parent, tag, text);
    if (text.length <= limit && text.split('\n').length < 4) return;
    const toggle = add(parent, 'button', '', 'link');
    function expand(open) {
      field.classList.toggle('clamp', !open);
      toggle.textContent = open ? 'Show less' : 'Show more';
      toggle.setAttribute('aria-expanded', String(open));
    }
    expand(false);
    toggle.onclick = () => expand(field.classList.contains('clamp'));
  }

  function press(container, button) {
    container.querySelector('[aria-pressed=true]')?.setAttribute('aria-pressed', 'false');
    button.setAttribute('aria-pressed', 'true');
  }

  // Adjacent dependencies run straight down. Longer edges share a gutter,
  // with a separate lane for each overlapping span up to the available width.
  function draw(graph, tasks, nodes) {
    const svg = graph.querySelector('svg');
    svg.replaceChildren();
    const lanes = [];
    const centers = new Map([...nodes].map(([id, node]) => [id, node.offsetTop + node.offsetHeight / 2]));
    if (!nodes.size) return;
    const x = nodes.values().next().value.querySelector('i').offsetLeft + 10;
    for (const task of tasks) {
      const end = centers.get(task.id);
      for (const dep of task.deps) {
        const start = centers.get(dep);
        if (start == null) continue;
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        let line = 'M ' + x + ' ' + start;
        if (nodes.get(dep).nextElementSibling !== nodes.get(task.id)) {
          let lane = lanes.findIndex(last => last <= start);
          if (lane < 0) lane = lanes.length;
          lanes[lane] = end;
          const bend = 14 + Math.min(lane, 2) * 7;
          line += ' l -' + bend + ' 18 V ' + (end - 18);
        }
        path.setAttribute('d', line + ' L ' + x + ' ' + end);
        if (task.id === inspected || dep === inspected) path.classList.add('highlight');
        svg.append(path);
      }
    }
  }

  function open(row, initial) {
    graphObserver?.disconnect();
    selected = row.id;
    inspected = null;
    main.replaceChildren();
    main.scrollTop = 0;
    details.replaceChildren();
    const meta = add(main, 'div', '', 'meta');
    badge(meta, row.status);
    add(meta, 'span', row.owner || 'Unassigned');
    add(meta, 'span', row.tasks.filter(t => t.status === 'verified').length + ' / ' + row.tasks.length + ' verified');
    expandable(main, 'h2', row.request, 100);
    const info = add(main, 'details');
    add(info, 'summary', row.root);
    for (const [label, value] of Object.entries({
      Execution: row.id, Tier: row.tier, Version: row.version, Session: row.session, Updated: row.updated,
    })) add(info, 'p', label + ' · ' + (value ?? '—'));
    const action = add(main, 'div', '', 'action');
    add(action, 'strong', 'Next action');
    expandable(add(action, 'div'), 'p', row.next || (row.complete ? 'Complete' : 'None recorded'), 160);

    const heading = add(main, 'div', '', 'heading');
    add(heading, 'span', 'Graph');
    add(heading, 'span', 'Task dependencies');
    add(heading, 'span', 'Status');
    const graph = add(main, 'section');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('aria-hidden', 'true');
    graph.append(svg);
    const nodes = new Map();
    const requirements = new Map(row.requirements.map(r => [r.id, r.outcome]));

    function inspect(task, jump = false) {
      inspected = task.id;
      press(graph, nodes.get(task.id));
      details.replaceChildren();
      details.scrollTop = 0;
      const top = add(details, 'div', '', 'meta');
      add(top, 'strong', 'Task · ' + task.id);
      badge(top, task.status);
      add(details, 'h3', task.title);
      add(details, 'p', 'Owner · ' + (task.owner || 'Unassigned'), 'muted');
      if (task.blocker) {
        add(details, 'h4', 'On hold');
        add(details, 'p', task.blocker, 'reason');
      }
      add(details, 'h4', 'Evidence');
      add(details, 'p', task.evidence || 'None recorded');
      add(details, 'h4', 'Requirements');
      if (!task.requires.length) add(details, 'p', 'None linked');
      for (const id of task.requires) add(details, 'p', id + ' · ' + (requirements.get(id) ?? 'Missing'));
      const children = row.tasks.filter(t => t.deps.includes(task.id)).map(t => t.id);
      for (const [label, ids] of [['Prerequisites', task.deps], ['Dependents', children]]) {
        add(details, 'h4', label);
        if (!ids.length) add(details, 'p', 'None');
        for (const id of ids) {
          const target = nodes.get(id);
          if (!target) add(details, 'p', id + ' · Missing');
          else add(details, 'button', target.querySelector('strong').textContent, 'link').onclick = () => {
            target.focus();
            target.click();
          };
        }
      }
      draw(graph, row.tasks, nodes);
      if (jump && innerWidth <= 1050) details.focus();
    }

    for (const task of row.tasks) {
      const state = row.ready.includes(task.id) ? 'ready' : task.status;
      const node = add(graph, 'button', '', 'node ' + tone(state));
      node.setAttribute('aria-pressed', 'false');
      nodes.set(task.id, node);
      add(node, 'i', '', state === 'verified' ? 'check' : task.blocker ? 'hold' : '');
      const title = add(node, 'span');
      add(title, 'strong', task.id + ' · ' + task.title, 'clamp');
      if (task.deps.length) add(title, 'small', 'After ' + task.deps.join(', '));
      badge(node, state);
      node.onclick = () => inspect(task, true);
    }
    const first = initial ?? row.tasks.find(t => t.blocker)
      ?? row.tasks.find(t => row.ready.includes(t.id)) ?? row.tasks[0];
    if (first) {
      inspect(first);
      graphObserver = new ResizeObserver(() => draw(graph, row.tasks, nodes));
      graphObserver.observe(graph);
    } else add(graph, 'p', 'No tasks recorded');
    const linked = new Set(row.tasks.flatMap(t => t.requires));
    const unlinked = row.requirements.filter(r => !linked.has(r.id));
    if (unlinked.length) {
      add(main, 'h4', 'Unlinked requirements');
      for (const r of unlinked) add(main, 'p', r.id + ' · ' + r.outcome);
    }
  }

  function filter(restore = false) {
    graphObserver?.disconnect();
    list.replaceChildren();
    main.replaceChildren();
    details.replaceChildren();
    selected = inspected = null;
    const query = search.value.trim().toLowerCase();
    const matches = (...fields) => fields.some(value => String(value ?? '').toLowerCase().includes(query));
    let first;
    for (const row of rows) {
      const { tasks, requirements, ready, complete, ...fields } = row;
      const held = tasks.filter(task => task.blocker);
      if (owner.value && owner.value !== row.owner) continue;
      if (status.value === 'held' ? !held.length : status.value && row.status !== status.value) continue;
      const ids = new Set(requirements.filter(r => matches(r.id, r.outcome)).map(r => r.id));
      const hit = query && tasks.find(t => matches(t.id, t.title, t.status, ready.includes(t.id) ? 'ready' : '',
        t.owner, t.blocker, t.evidence) || t.requires.some(id => ids.has(id)));
      if (!hit && !ids.size && !matches(...Object.values(fields))) continue;
      const item = add(list, 'button', '', 'run ' + tone(row.status));
      item.setAttribute('aria-pressed', 'false');
      add(item, 'strong', row.request, 'clamp');
      add(item, 'small', [row.status, held.length ? held.length + ' on hold' : '', row.owner, row.root].filter(Boolean).join(' · '));
      const choose = task => {
        press(list, item);
        open(row, task || hit || undefined);
      };
      item.onclick = () => {
        choose();
        if (narrow.matches) main.focus();
      };
      if (restore && row.id === view.selected) first = () => choose(tasks.find(t => t.id === view.inspected));
      else first ??= choose;
    }
    $('#count').textContent = list.childElementCount;
    if (first) first();
    else add(main, 'h2', rows.length ? 'No matching executions' : 'No executions recorded');
  }

  for (const [control, values, saved] of [
    [status, rows.map(r => r.status), view.status], [owner, rows.map(r => r.owner), view.owner],
  ]) {
    for (const value of [...new Set(values.filter(Boolean))].sort()) control.add(new Option(value, value));
    control.value = saved || '';
    if (control.selectedIndex < 0) control.selectedIndex = 0;
    control.onchange = () => filter();
  }
  // Return to the selected result without leaving a focused search field
  // indefinitely suspending refresh after a keyboard search.
  search.onkeydown = event => {
    if (event.key === 'Enter' && !event.isComposing) list.querySelector('[aria-pressed=true]')?.focus();
  };
  search.value = view.query || '';
  search.oninput = () => filter();
  filter(true);
  if (view.focus === 'run') list.querySelector('[aria-pressed=true]')?.focus({ preventScroll: true });
  if (view.focus === 'node') main.querySelector('[aria-pressed=true]')?.focus({ preventScroll: true });
  const panes = [list, main, details, document.scrollingElement];
  if (view.scroll) panes.forEach((pane, index) => { pane.scrollTop = view.scroll[index] || 0; });

  function refresh() {
    try {
      sessionStorage.setItem(storageKey, JSON.stringify({
        selected, inspected, query: search.value, status: status.value, owner: owner.value,
        focus: document.activeElement.matches('.node,.run') ? document.activeElement.classList[0] : '',
        scroll: panes.map(pane => pane.scrollTop),
      }));
    } catch { return false; }
    location.reload();
    return true;
  }
  $('#refresh').onclick = () => { if (!refresh()) location.reload(); };
  if (location.protocol === 'file:') {
    let lastInteraction = 0;
    for (const event of ['keydown', 'pointerdown', 'scroll']) {
      document.addEventListener(event, () => { lastInteraction = Date.now(); }, true);
    }
    setInterval(() => {
      if (Date.now() - lastInteraction < 5000) return;
      if (document.hidden || document.activeElement.matches('input,select') ||
          !getSelection().isCollapsed || $('details[open], [aria-expanded=true]')) return;
      refresh();
    }, 30000);
  }
}

const css = `
*{box-sizing:border-box}
:root{--paper:#fcfaf6;--line:#dcdad3;--muted:#595e59;--pine:#064930;--mint:#dcf5e3;--gold:#fff0d0}
body{margin:0;background:var(--paper);color:#161b18;font:15px/1.45 "Segoe UI",system-ui,sans-serif;overflow-wrap:anywhere}
header,.meta,.heading,.controls,.action{display:flex;align-items:center;gap:14px}
header{height:60px;padding:0 22px;background:#f6f4ef;border-bottom:1px solid var(--line);font-size:21px;letter-spacing:-.03em}
header span{color:var(--muted)}
header small{margin:0 0 0 auto;letter-spacing:normal}header small+button{margin-left:0}header button{margin-left:auto;display:grid;place-items:center;width:42px;height:42px}
.layout{display:grid;grid-template-columns:clamp(292px,23%,430px) minmax(0,1fr) clamp(305px,28%,510px);height:calc(100dvh - 60px)}
aside{display:flex;flex-direction:column;min-height:0;padding:18px 8px 0;border-right:1px solid var(--line)}
main,article{overflow:auto;padding:24px;min-width:0}
article{border-left:1px solid var(--line);background:#fffefa}
h1,h2,h3,h4,p{margin:0}
h1{font-size:20px;margin:0 10px;letter-spacing:-.03em}
#count{display:inline-block;margin-left:6px;padding:2px 7px;font-size:14px;font-weight:500;background:#eeece7;border-radius:5px;vertical-align:middle}
h2{font-size:clamp(26px,2.45vw,44px);letter-spacing:-.035em;line-height:1.14;margin:14px 0 8px;white-space:pre-line}
h3{font-size:24px;line-height:1.2;letter-spacing:-.025em;margin:15px 0 6px}
h4{border-top:1px solid var(--line);font-size:17px;letter-spacing:-.02em;padding-top:15px;margin:20px 0 7px}
p{white-space:pre-wrap}
p+p{margin-top:8px}
input,button,select{color:inherit;background:transparent;font:inherit;text-align:left;border:none;padding:0;overflow-wrap:anywhere}
input,select{border:1px solid #c7c6bf;border-radius:7px;min-width:0;padding:7px 10px;font-size:14px;min-height:38px}
input{margin:15px 10px 10px}
input::placeholder{color:var(--muted)}
.controls{margin:0 10px 16px;gap:8px}
select{flex:1;cursor:pointer}
button,summary{cursor:pointer}
button:hover,summary:hover{background:#efeee7}
button:focus-visible,input:focus-visible,select:focus-visible,summary:focus-visible{outline:2px solid #1269a3;outline-offset:-2px}
nav{overflow:auto}
.run,.node{width:100%;position:relative;display:block;border-bottom:1px solid var(--line);padding:14px 12px 14px 37px}
.run:before{content:"";position:absolute;left:13px;top:21px;width:10px;height:10px;border-radius:50%;background:var(--dot,#818882)}
.run[aria-pressed=true]{background:var(--pine);color:white;border-radius:7px;--dot:#8df1af}
.run[aria-pressed=true] small{color:#e0f3e5}
.clamp{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
h2.clamp,p.clamp{-webkit-line-clamp:3}
small,.muted,summary,.heading,.meta{color:var(--muted)}
small,summary{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-size:13px;margin-top:4px}
summary{display:list-item;font-size:15px}
details[open] summary{white-space:normal}
details p{font-size:14px;margin:7px 0}
.meta{flex-wrap:wrap;gap:8px 14px;font-size:14px}
.meta strong{color:#262e29}
article .meta{justify-content:space-between}
.action{margin:20px 0;font-size:15px}
.action strong{flex-shrink:0}
.action div{background:var(--mint);padding:11px 15px;font-weight:600;color:#0a4027;border-radius:7px;flex:1;min-width:0}
.heading{border-block:1px solid var(--line);font-size:14px;padding:11px 6px}
.heading span:last-child{margin-left:auto;padding-right:12px}
section{position:relative;isolation:isolate}
section svg{position:absolute;width:100%;height:100%;pointer-events:none;z-index:1;stroke:#8baca0;stroke-width:1.6;fill:none}
.highlight{stroke:var(--pine);stroke-width:2.5}
.node{display:grid;grid-template-columns:1fr auto;align-items:center;gap:10px;padding:11px 10px 11px 64px;min-height:58px}
.node span:first-of-type{min-width:0}
.node i{position:absolute;z-index:2;left:28px;width:20px;height:20px;border-radius:50%;background:var(--dot,var(--paper));border:2px solid var(--dot,#89958f)}
.check:before,.hold:before{content:"";position:absolute;left:4px;top:2px;width:5px;height:9px;border:solid white;border-width:0 2px 2px 0;transform:rotate(45deg)}
.hold:before{transform:none;border-width:0 2px;left:4px;top:3px;width:4px;height:10px}
.node[aria-pressed=true]{background:var(--shade,#eae9e3);border-radius:7px}
.node[aria-pressed=true] i{outline:2px solid var(--pine);outline-offset:2px}
.green{--dot:#086639;--shade:var(--mint);--ink:#07502a}
.amber{--dot:#b56700;--shade:var(--gold);--ink:#754100}
.blue{--dot:#23669a;--shade:#dfedf9;--ink:#194c73}
.badge{font-weight:700;text-transform:uppercase;font-size:12px;letter-spacing:.025em;background:var(--shade,#edede9);color:var(--ink,#424944);border-radius:5px;padding:4px 8px}
.reason{background:var(--gold);padding:12px 14px;border-radius:7px;color:#663c00}
.link{display:block;font-weight:600;color:var(--pine);text-decoration:underline;text-underline-offset:3px;padding:7px 0}
@media(max-width:1150px){main,article{padding:18px}.node{font-size:14px}}
@media(max-width:1050px){.layout{grid-template-columns:290px minmax(0,1fr);grid-template-rows:56% 44%}aside{grid-row:1/3}article{border-top:1px solid var(--line);border-left:none}}
@media(max-width:760px){.layout{display:block;height:auto}header small{display:none}header{padding:0 14px;height:52px;font-size:18px}aside{padding-top:12px;border:0;border-bottom:1px solid var(--line)}nav{max-height:25dvh}main,article{overflow:visible;padding:18px 14px}input,select{font-size:16px;min-height:44px}.action{display:block}.action div{margin-top:6px}.node{gap:5px;padding-right:4px;padding-left:56px}.heading{gap:10px}.badge{font-size:11px;padding:4px 5px}.link{min-height:44px}}
`;

export function dashboard(rows) {
  const data = JSON.stringify(rows.map(project)).replaceAll('<', '\\u003c');
  const script = `(${render.toString()})();`.replaceAll('\r\n', '\n');
  const digest = createHash('sha256').update(script).digest('base64');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'sha256-${digest}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Execution dashboard</title><style>${css}</style></head>
<body><header><strong>Agent OS</strong><span>/</span>Executions
<small>Local journal</small><button id="refresh" aria-label="Refresh dashboard" title="Refresh dashboard">
<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 4v6h-6M21 10a9 9 0 1 0-1 7"/></svg></button></header>
<div class="layout"><aside>
<h1>Executions <span id="count" aria-live="polite"></span></h1>
<input type="search" aria-label="Search executions" placeholder="Search executions…" autocomplete="off" spellcheck="false">
<div class="controls"><select aria-label="Status"><option value="">All statuses</option><option value="held">On hold</option></select>
<select aria-label="Owner"><option value="">All owners</option></select></div>
<nav aria-label="Executions"></nav></aside><main tabindex="-1"></main><article tabindex="-1" aria-label="Task inspector"></article></div>
<script id="data" type="application/json">${data}</script>
<script>${script}</script></body></html>`;
}
