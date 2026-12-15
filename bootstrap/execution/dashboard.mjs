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
  const rows = JSON.parse(document.querySelector('#data').textContent);
  const search = document.querySelector('input');
  const list = document.querySelector('nav');
  const main = document.querySelector('main');
  const matches = (...fields) => fields.some(value =>
    String(value ?? '').toLowerCase().includes(search.value.trim().toLowerCase()));

  function add(parent, tag, text, className = '') {
    const node = document.createElement(tag);
    node.className = className;
    node.textContent = text;
    parent.append(node);
    return node;
  }

  function badge(parent, status) {
    const tone = /blocked|failed|hold/i.test(status) ? 'red'
      : /^(done|verified|completed?|passed)$/i.test(status) ? 'green'
        : /active|running|progress|ready/i.test(status) ? 'blue' : '';
    add(parent, 'span', status, 'badge ' + tone);
  }

  function select(container, button) {
    for (const item of container.querySelectorAll('button')) {
      item.setAttribute('aria-pressed', String(item === button));
    }
  }

  function open(row, initial) {
    main.replaceChildren();
    add(main, 'h2', row.request);
    add(main, 'code', [row.root, row.id].join('  /  '));
    const meta = add(main, 'div', '', 'meta');
    for (const [label, key] of Object.entries({
      Owner: 'owner', Tier: 'tier', Version: 'version', Session: 'session', Updated: 'updated',
    })) {
      const field = add(meta, 'span');
      add(field, 'strong', label + ' ');
      add(field, 'code', row[key] ?? '—');
    }
    const action = add(main, 'div', '', 'action');
    add(action, 'strong', 'Next action');
    add(action, 'code', row.next || (row.complete ? 'Complete' : 'None recorded'));
    const split = add(main, 'div', '', 'split');
    const graph = add(split, 'section');
    add(graph, 'h3', 'Task dependencies');
    const details = add(split, 'article');
    const nodes = new Map();
    const requirements = new Map(row.requirements.map(r => [r.id, r.outcome]));

    function inspect(task) {
      select(graph, nodes.get(task.id));
      details.replaceChildren();
      add(details, 'h3', task.id + ' · ' + task.title);
      badge(details, task.status);
      add(details, 'code', 'Owner  ' + (task.owner || 'Unassigned'));
      for (const [label, value] of [['Evidence', task.evidence], ['Blocker', task.blocker]]) {
        add(details, 'h4', label);
        add(details, 'p', value || 'None recorded');
      }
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
          else add(details, 'button', '→ ' + target.firstElementChild.textContent, 'link').onclick = () => {
            target.click();
            target.focus();
          };
        }
      }
    }

    for (const [index, task] of row.tasks.entries()) {
      const node = add(graph, 'button', '', 'node');
      nodes.set(task.id, node);
      // Draw a continuous edge only when adjacent tasks actually depend on each other.
      if (row.tasks[index + 1]?.deps.includes(task.id)) node.classList.add('connected');
      if (task.status === 'verified') node.classList.add('verified');
      add(node, 'strong', task.id + ' · ' + task.title);
      badge(node, task.status);
      if (row.ready.includes(task.id) && task.status !== 'ready') badge(node, 'Ready');
      if (task.deps.length) add(node, 'code', task.deps.join(' + ') + ' → ' + task.id);
      node.onclick = () => inspect(task);
    }
    const first = initial ?? row.tasks.find(t => t.blocker)
      ?? row.tasks.find(t => row.ready.includes(t.id)) ?? row.tasks[0];
    if (first) inspect(first);
    else add(graph, 'p', 'No tasks recorded');
    const linked = new Set(row.tasks.flatMap(t => t.requires));
    const unlinked = row.requirements.filter(r => !linked.has(r.id));
    if (unlinked.length) {
      add(graph, 'h4', 'Unlinked requirements');
      for (const r of unlinked) add(graph, 'p', r.id + ' · ' + r.outcome);
    }
  }

  function filter() {
    list.replaceChildren();
    main.replaceChildren();
    for (const row of rows) {
      const { tasks, requirements, ready, complete, ...fields } = row;
      const ids = new Set(requirements.filter(r => matches(r.id, r.outcome)).map(r => r.id));
      const hit = search.value.trim() && tasks.find(t =>
        matches(t.id, t.title, t.status, ready.includes(t.id) ? 'Ready' : '', t.owner, t.blocker, t.evidence) || t.requires.some(id => ids.has(id)));
      if (!hit && !ids.size && !matches(...Object.values(fields))) continue;
      const item = add(list, 'button', '', 'run');
      badge(item, row.status);
      const held = tasks.filter(task => task.blocker);
      if (held.length && row.status === 'active') badge(item, held.length + ' on hold');
      add(item, 'strong', row.request);
      add(item, 'code', row.root);
      add(item, 'small', [row.owner || 'Unassigned', row.id].join(' · '));
      item.onclick = () => {
        select(list, item);
        open(row, hit || undefined);
      };
    }
    if (list.firstChild) list.firstChild.click();
    else add(main, 'h2', rows.length ? 'No matching executions' : 'No executions recorded');
  }
  search.oninput = filter;
  filter();
}

const css = `
*{box-sizing:border-box}
body{--line:#dce0ea;--tint:#edf0ff;--accent:#394ae4;margin:0 auto;max-width:1700px;color:#0c1430;background:white;font:16px/1.45 "Segoe UI",sans-serif;overflow-wrap:anywhere}
header,.meta,.action{display:flex;align-items:center;gap:12px;flex-wrap:wrap}
header{justify-content:space-between;border-bottom:1px solid var(--line);padding:16px 26px}
h1,h2,h3,h4,p{margin:0}
h1{font-size:30px;letter-spacing:-1px}
h2{font-size:26px;letter-spacing:-.6px}
h3{font-size:21px;margin-bottom:16px}
h4{border-top:1px solid var(--line);margin-top:16px;padding-top:12px}
code,small{display:block;font:14px/1.5 Consolas,monospace;color:#47536d;white-space:pre-wrap}
.meta{margin:16px 0 20px}
.meta code{display:inline}
.meta span+span{padding-left:12px;border-left:1px solid var(--line)}
.action code{flex:1;background:var(--tint);padding:10px 14px;border-radius:8px;color:#162278;font-size:16px}
.layout,.split{display:grid;grid-template-columns:29% minmax(0,1fr)}
.split{grid-template-columns:39% minmax(0,1fr);border-top:1px solid var(--line);padding-top:20px;margin-top:20px}
aside,main{padding:22px}
aside,section{border-right:1px solid var(--line)}
aside{min-height:calc(100vh - 77px)}
section{padding-right:20px}
article{padding-left:24px}
article code,.run code{margin-top:6px}
p{white-space:pre-wrap;margin-top:4px}
input,button{width:100%;text-align:left;color:inherit;background:white;font:inherit;border:0;padding:13px;overflow-wrap:anywhere}
input{padding:10px 14px;border:1px solid #bbc4d4;border-radius:8px;margin-bottom:16px}
button{cursor:pointer;display:block}
button:hover{background:#f5f6fb}
button:focus-visible,input:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
.run{display:flow-root;border-bottom:1px solid var(--line);padding:16px}
.run[aria-pressed=true]{box-shadow:inset 4px 0 var(--accent)}
[aria-pressed=true]{background:var(--tint);border-radius:8px;border-color:transparent}
.badge{display:inline-block;background:#eff1f6;color:#34405a;border-radius:6px;font:600 13px/1.5 Consolas,monospace;padding:3px 9px;margin-right:4px;max-width:100%}
.run .badge{float:right;margin:0 0 4px 6px}
.red{background:#ffe6e5;color:#9e2018}
.green{background:#def6e4;color:#146437}
.blue{background:#dae0ff;color:#222fa5}
.node{position:relative;padding-left:35px;margin:6px 0}
.node:before{content:"";position:absolute;left:10px;top:18px;width:12px;height:12px;border-radius:50%;border:2px solid #64708a}
.node.verified:before{content:'✓';font:bold 12px/14px sans-serif;color:white;text-align:center;background:#23834a;border-color:#23834a}
.node.connected:after{content:'';position:absolute;z-index:1;left:14px;top:38px;bottom:-20px;width:8px;background:#687793;clip-path:polygon(40% 0,60% 0,60% calc(100% - 6px),100% calc(100% - 6px),50% 100%,0 calc(100% - 6px),40% calc(100% - 6px))}
.node[aria-pressed=true]:before{background:var(--accent);border-color:white;box-shadow:0 0 0 2px var(--accent)}
.node strong{display:block;margin-bottom:6px}
.node code{margin-top:5px}
.link{color:#2738c4;padding:7px 0}
@media(max-width:1000px){.layout{grid-template-columns:32% minmax(0,1fr)}aside,main{padding:14px}.split{display:block}section{border:0;padding:0;max-height:40vh;overflow:auto}article{padding:18px 0}}
@media(max-width:720px){.layout{display:block}aside{min-height:0;border:0;border-bottom:1px solid var(--line)}nav{max-height:26vh;overflow:auto}header{padding:14px}h1{font-size:24px}h2{font-size:22px}.meta span+span{border:0;padding:0}.meta{gap:8px}.action{display:block}.action code{margin-top:6px}}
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
<body><header><h1>Execution dashboard</h1><code>Offline snapshot</code></header>
<div class="layout"><aside>
<input type="search" aria-label="Search executions" placeholder="Search executions…" autocomplete="off" spellcheck="false">
<nav aria-label="Executions"></nav></aside><main></main></div>
<script id="data" type="application/json">${data}</script>
<script>${script}</script></body></html>`;
}
