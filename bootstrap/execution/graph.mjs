// This module is deliberately pure. Artifact hashes are supplied and refreshed by
// the host; a matching digest identifies evidence but does not prove its quality.
const clone = value => JSON.parse(JSON.stringify(value));
const fail = message => { throw new Error(message); };
const text = (value, label) => {
  if (typeof value !== 'string' || !value.trim()) fail(`${label} must be a nonempty string`);
  return value;
};
const list = (value, label) => {
  if (!Array.isArray(value)) fail(`${label} must be an array`);
  return value;
};
const unique = (values, label) => {
  if (new Set(values).size !== values.length) fail(`duplicate ${label}`);
};

// Validate references and use a topological walk to reject cyclic plans.
function validatePlan(requirements, tasks) {
  list(requirements, 'requirements'); list(tasks, 'tasks');
  if (!requirements.length) fail('at least one requirement is required');
  for (const item of requirements) { text(item.id, 'requirement id'); text(item.outcome, 'outcome'); }
  unique(requirements.map(item => item.id), 'requirement id');
  unique(tasks.map(item => item.id), 'task id');
  const requirementIds = new Set(requirements.map(item => item.id));
  const taskIds = new Set(tasks.map(item => item.id));
  for (const task of tasks) {
    if (task.gate !== undefined) text(task.gate, 'acceptance scope');
    text(task.id, 'task id'); text(task.title, 'title'); text(task.owner, 'task owner');
    list(task.requires, 'requires'); list(task.deps, 'deps');
    unique(task.requires, 'requirement reference'); unique(task.deps, 'dependency');
    if (!task.requires.length) fail(`task ${task.id} must cover a requirement`);
    if (task.requires.some(id => !requirementIds.has(id))) fail(`unknown requirement in ${task.id}`);
    if (task.deps.some(id => !taskIds.has(id))) fail(`unknown dependency in ${task.id}`);
  }
  const resolved = new Set();
  while (resolved.size < tasks.length) {
    const eligible = tasks.filter(task => !resolved.has(task.id) && task.deps.every(id => resolved.has(id)));
    if (!eligible.length) fail('dependency cycle');
    eligible.forEach(task => resolved.add(task.id));
  }
}

function evidenceValid(task) {
  const evidence = task.evidence;
  return Boolean(evidence && (!task.gate || typeof evidence.receipt === 'string' && evidence.receipt) && evidence.generation === task.generation &&
    typeof evidence.summary === 'string' && evidence.summary.trim() &&
    Array.isArray(evidence.files) && evidence.files.length &&
    evidence.files.every(file => typeof file.path === 'string' && file.path.trim() &&
      /^[a-f0-9]{64}$/i.test(file.sha256)) &&
    new Set(evidence.files.map(file => file.path)).size === evidence.files.length);
}

function validate(state) {
  if (!state || state.schemaVersion !== 1) fail('unsupported execution state');
  text(state.request, 'request'); text(state.owner, 'owner');
  if (!['tracked', 'managed', 'supervised'].includes(state.tier)) fail('invalid tier');
  validatePlan(state.requirements, state.tasks);
  if (!Number.isSafeInteger(state.revision) || state.revision < 0) fail('invalid revision');
  if (!state.original || !Array.isArray(state.scopeVersions) || !state.scopeVersions.length) fail('missing original scope');
  if (state.request !== state.original.request || state.tier !== state.original.tier || state.owner !== state.original.owner) {
    fail('original request, tier and owner are immutable');
  }
  validatePlan(state.original.requirements, state.original.tasks);
  if (!Array.isArray(state.history) || state.history.length !== state.revision ||
    state.history.some((item, index) => item.revision !== index + 1 || !item.event?.type)) fail('invalid history continuity');
  let previousRequirements = state.original.requirements;
  for (const [index, version] of state.scopeVersions.entries()) {
    if (version.version !== index + 1) fail('invalid scope version');
    text(version.reason, 'scope reason');
    list(version.requirements, 'version requirements');
    for (const requirement of previousRequirements) {
      if (!version.requirements.some(item => item.id === requirement.id && item.outcome === requirement.outcome)) {
        fail('versioned requirement was dropped or rewritten');
      }
    }
    previousRequirements = version.requirements;
  }
  if (JSON.stringify(state.requirements) !== JSON.stringify(previousRequirements)) fail('current scope differs from versioned scope');
  const retainedTasks = [...state.original.tasks];
  for (const item of state.history) {
    if (['expand', 'amend'].includes(item.event.type) && item.event.tasks) retainedTasks.push(...item.event.tasks);
  }
  if (retainedTasks.length !== state.tasks.length) fail('tasks were dropped or added without a plan event');
  for (const definition of retainedTasks) {
    const current = state.tasks.find(item => item.id === definition.id);
    if (!current || ['id', 'title', 'owner', 'requires', 'deps', 'gate'].some(key =>
      JSON.stringify(current[key]) !== JSON.stringify(definition[key]))) fail('retained task definition was changed or dropped');
  }
  if (state.audit) {
    const audit = state.audit;
    text(audit.reviewer, 'audit reviewer'); text(audit.summary, 'audit summary');
    if (audit.reviewer === state.owner || state.tasks.some(item => item.owner === audit.reviewer)) fail('audit reviewer must be independent');
    const recorded = state.history.at(-1)?.event;
    if (audit.revision !== state.revision || recorded?.type !== 'audit' || recorded.reviewer !== audit.reviewer ||
      recorded.result !== audit.result || recorded.summary !== audit.summary || !['accept', 'reject'].includes(audit.result)) {
      fail('audit does not match current revision and history');
    }
    if (audit.result === 'accept' && !workComplete(state)) fail('audit cannot accept incomplete work');
  }
  for (const task of state.tasks) {
    if (!['pending', 'active', 'verified', 'blocked', 'waiting'].includes(task.status)) fail('invalid task status');
    if (!Number.isSafeInteger(task.generation) || task.generation < 0) fail('invalid task generation');
    if (task.status === 'verified' && (!evidenceValid(task) ||
      task.deps.some(id => state.tasks.find(item => item.id === id).status !== 'verified'))) {
      fail(`stale or missing evidence for ${task.id}`);
    }
    if (['blocked', 'waiting'].includes(task.status)) {
      for (const field of ['reason', 'owner', 'next']) text(task.hold?.[field], `hold ${field}`);
    }
  }
}

function newTask(task) {
  return { id: task.id, title: task.title, requires: clone(task.requires), deps: clone(task.deps),
    owner: task.owner, ...(task.gate ? {gate:task.gate} : {}), status: 'pending', generation: 0, evidence: null, hold: null };
}

// Capture the immutable request alongside the current additive scope and plan.
export function create(input) {
  if (!input || typeof input !== 'object') fail('input is required');
  text(input.request, 'request'); text(input.owner, 'owner');
  validatePlan(input.requirements, input.tasks);
  const original = { request: input.request, tier: input.tier, owner: input.owner,
    requirements: clone(input.requirements), tasks: clone(input.tasks) };
  const state = { schemaVersion: 1, ...clone(original), tasks: input.tasks.map(newTask), original,
    revision: 0, scopeVersions: [{ version: 1, reason: 'Original request', requirements: clone(input.requirements) }],
    paused: null, audit: null, history: [] };
  validate(state);
  return state;
}

// Corrections invalidate all transitive consumers, including their prior audit.
function invalidate(state, ids, reason) {
  const affected = new Set(ids);
  let previous;
  do {
    previous = affected.size;
    for (const task of state.tasks) if (task.deps.some(id => affected.has(id))) affected.add(task.id);
  } while (affected.size !== previous);
  for (const task of state.tasks) if (affected.has(task.id)) {
    task.generation += 1;
    // Invalidating proof cannot resolve an access or worker hold implicitly.
    if (!['blocked', 'waiting'].includes(task.status)) { task.status = 'pending'; task.hold = null; }
    task.evidence = null;
    task.correction = reason;
  }
  state.audit = null;
}

// Apply one explicit transition to a copy; failures never mutate caller state.
export function change(input, event) {
  validate(input);
  if (!event || typeof event !== 'object') fail('event is required');
  const state = clone(input);
  const task = state.tasks.find(item => item.id === event.id);
  const taskEvents = ['start', 'verify', 'invalidate', 'reopen', 'block', 'wait', 'recover'];
  if (taskEvents.includes(event.type) && !task) fail(`unknown task ${event.id}`);
  if (state.paused && !['resume', 'invalidate', 'reopen'].includes(event.type)) fail('execution is paused');
  const dependenciesReady = () => task.deps.every(id => state.tasks.find(item => item.id === id).status === 'verified');
  state.revision += 1;
  // Any event changes the candidate; audits apply only to their exact revision.
  state.audit = null;
  switch (event.type) {
    case 'start':
      if (task.status !== 'pending' || !dependenciesReady()) fail('task is not ready');
      task.status = 'active'; break;
    case 'verify': {
      if (!['pending', 'active'].includes(task.status) || !dependenciesReady()) fail('task cannot be verified before recovery or dependencies');
      const supplied = event.evidence;
      if (supplied?.generation !== undefined && supplied.generation !== task.generation) fail('stale evidence generation');
      task.evidence = { summary: supplied?.summary, ...(task.gate ? {receipt:supplied?.receipt} : {}), files: supplied?.files ? clone(supplied.files) : [], generation: task.generation };
      if (!evidenceValid(task)) fail('verification requires summary and unique files with SHA-256 hashes');
      task.status = 'verified'; task.hold = null; break;
    }
    case 'invalidate': case 'reopen':
      if (event.type === 'reopen') text(event.reason, 'reason');
      invalidate(state, [task.id], event.reason || 'Evidence became stale'); break;
    case 'block': case 'wait': {
      text(event.reason, 'reason'); text(event.owner, 'hold owner'); text(event.next, 'next action');
      if (event.type === 'wait' && !['worker', 'recovery', 'dependency'].includes(event.kind)) fail('invalid wait kind');
      invalidate(state, [task.id], event.reason);
      task.status = event.type === 'block' ? 'blocked' : 'waiting';
      task.hold = { ...(event.attempts ? {attempts:event.attempts, proof:event.proof, condition:event.condition} : {}), reason: event.reason, owner: event.owner, next: event.next,
        ...(event.type === 'wait' ? { kind: event.kind } : {}) }; break;
    }
    case 'recover':
      if (!['blocked', 'waiting'].includes(task.status)) fail('task has no hold to recover');
      text(event.summary, 'recovery summary'); task.status = 'pending'; task.hold = null; break;
    case 'pause':
      text(event.reason, 'pause reason'); state.paused = { reason: event.reason }; break;
    case 'resume':
      if (!state.paused) fail('execution is not paused'); state.paused = null; break;
    case 'expand':
      list(event.tasks, 'tasks'); if (!event.tasks.length) fail('expansion requires tasks');
      state.tasks.push(...event.tasks.map(newTask)); break;
    case 'amend': {
      text(event.reason, 'amendment reason'); list(event.requirements, 'requirements');
      for (const requirement of state.requirements) {
        if (!event.requirements.some(item => item.id === requirement.id && item.outcome === requirement.outcome)) {
          fail('amendment cannot drop or rewrite requirements');
        }
      }
      state.requirements = clone(event.requirements);
      if (event.tasks !== undefined) state.tasks.push(...list(event.tasks, 'tasks').map(newTask));
      state.scopeVersions.push({ version: state.scopeVersions.length + 1, reason: event.reason,
        requirements: clone(state.requirements) }); break;
    }
    case 'audit': {
      text(event.reviewer, 'reviewer'); text(event.summary, 'audit summary');
      if (event.reviewer === state.owner || state.tasks.some(item => item.owner === event.reviewer)) fail('audit reviewer must be independent');
      if (!['accept', 'reject'].includes(event.result)) fail('invalid audit result');
      if (event.result === 'accept') {
        if (!workComplete(state)) fail('audit cannot accept incomplete work');
        state.audit = { reviewer: event.reviewer, summary: event.summary, result: 'accept', revision: state.revision };
      } else {
        const ids = event.ids ?? state.tasks.map(item => item.id);
        list(ids, 'audit rejection ids');
        if (!ids.length || ids.some(id => !state.tasks.some(item => item.id === id))) fail('audit rejection requires known tasks');
        invalidate(state, ids, event.summary);
        state.audit = { reviewer: event.reviewer, summary: event.summary, result: 'reject', ids: clone(ids), revision: state.revision };
      }
      break;
    }
    default: fail(`unknown event ${event.type}`);
  }
  state.history.push({ revision: state.revision, event: clone(event) });
  validate(state);
  return state;
}

function uncovered(state) {
  return state.requirements.filter(item => !state.tasks.some(task => task.requires.includes(item.id))).map(item => item.id);
}

function workComplete(state) {
  return !uncovered(state).length && state.tasks.length > 0 && state.tasks.every(task => task.status === 'verified' && evidenceValid(task));
}

// Report eligible work without hiding independent progress behind one hold.
export function evaluate(state) {
  validate(state);
  const ready = state.tasks.filter(task => task.status === 'pending' &&
    task.deps.every(id => state.tasks.find(item => item.id === id).status === 'verified')).map(task => task.id);
  const active = state.tasks.filter(task => task.status === 'active').map(task => task.id);
  const blocked = state.tasks.filter(task => task.status === 'blocked').map(task => ({ id: task.id, ...task.hold }));
  const waiting = state.tasks.filter(task => task.status === 'waiting').map(task => ({ id: task.id, ...task.hold }));
  const missing = uncovered(state);
  let status, next;
  if (state.paused) { status = 'paused'; next = `Resume execution: ${state.paused.reason}`; }
  else if (workComplete(state)) {
    const accepted = state.audit?.result === 'accept' && state.audit.revision === state.revision;
    status = state.tier === 'supervised' && !accepted ? 'audit' : 'complete';
    next = status === 'audit' ? 'Obtain an independent audit of the verified candidate.' : 'All requirements have fresh evidence and required audit acceptance.';
  } else if (missing.length) { status = 'active'; next = `Expand the plan to cover requirements: ${missing.join(', ')}.`; }
  else if (ready.length || active.length) { status = 'active'; next = ready.length ? `Execute ready tasks: ${ready.join(', ')}.` : `Collect fresh evidence for active tasks: ${active.join(', ')}.`; }
  else if (blocked.length) { status = 'blocked'; next = blocked.map(item => `${item.owner}: ${item.next}`).join('; '); }
  else { status = 'waiting'; next = waiting.map(item => `${item.owner}: ${item.next}`).join('; '); }
  return { status, ready: state.paused ? [] : ready, active, blocked, waiting, uncovered: missing,
    next, complete: status === 'complete', revision: state.revision, scopeVersion: state.scopeVersions.length };
}
