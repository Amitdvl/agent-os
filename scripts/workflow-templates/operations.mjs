// Portable operating relationships. Existing worker/evidence ledgers retain batch authority.
import { readFile, writeFile, mkdir, rename, unlink, lstat, realpath, stat, rmdir } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { hostname } from 'node:os';
import { projectState } from './lifecycle.mjs';

const CONFIG = '.agent-os/delivery.json';
const TYPES = ['objective', 'capability', 'assignment', 'turn', 'native-goal', 'request', 'dependency', 'handoff', 'custody', 'search', 'dispatch', 'acceptance'];
const OPERATIONS = ['thread.create', 'thread.read', 'goal.create', 'goal.read', 'goal.update', 'goal.resume', 'message.send', 'wait'];
const ID = /^[a-z][a-z0-9-]{0,79}$/;
const HEX = /^[a-f0-9]{64}$/;
const REV = /^[a-f0-9]{40}$/;
const TERMINAL = new Set(['fulfilled', 'rejected', 'superseded']);
const assert = (value, message) => { if (!value) throw new Error(message); };
const digest = value => createHash('sha256').update(typeof value === 'string' || Buffer.isBuffer(value) ? value : canonical(value)).digest('hex');
function canonical(value) { return JSON.stringify(ordered(value)); }
function ordered(value) { return Array.isArray(value) ? value.map(ordered) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, ordered(value[key])])) : value; }
function object(value, label) { assert(value && typeof value === 'object' && !Array.isArray(value), `${label} must be an object`); return value; }
function keys(value, allowed, label) { object(value, label); for (const key of Object.keys(value)) assert(allowed.includes(key), `${label} has unknown field ${key}`); }
function text(value, label) { assert(typeof value === 'string' && value.trim() && value.length <= 8000 && !value.includes('\0'), `${label} needs bounded text`); return value; }
function id(value) { assert(typeof value === 'string' && ID.test(value), 'Use a safe lowercase identifier'); return value; }
function strings(value, label) { assert(Array.isArray(value) && value.every(item => typeof item === 'string' && item.trim()), `${label} must be a string array`); return value; }
function relative(value) { text(value, 'Path'); assert(!isAbsolute(value) && !/[\\:*?"<>|\x00-\x1f]/.test(value) && value.split('/').every(part => part && part !== '.' && part !== '..' && part.toLowerCase() !== '.git' && !/[ .]$/.test(part)), 'Use a safe project-relative path'); return value; }
function role(config, value) { const found = config.team.roles.find(item => item.id === value); assert(found, `Unknown configured role ${value}`); return found; }
function iso(value) { assert(typeof value === 'string' && Number.isFinite(Date.parse(value)) && /Z$/.test(value), 'Use an absolute UTC observation timestamp'); return value; }

async function regular(path, directory = false) {
  const absolute = resolve(path), parents = [];
  for (let p = absolute;; p = dirname(p)) { parents.push(p); if (dirname(p) === p) break; }
  for (const p of parents.reverse()) {
    let info;
    try { info = await lstat(p); } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
    if (info.isSymbolicLink()) {
      assert(process.platform === 'darwin' && ['/var', '/tmp', '/etc'].includes(p) && await realpath(p) === `/private${p}`, `Redirected path ${p}`);
      info = await lstat(await realpath(p));
    }
    assert(p === absolute ? directory ? info.isDirectory() : info.isFile() : info.isDirectory(), `Unexpected file type ${p}`);
  }
  return true;
}
const MAX_JSON = 8 * 1024 ** 2;
function journalBytes(state) {
  assert(state.journal.length <= 20000, 'Journal event limit reached');
  const pretty = Buffer.from(JSON.stringify(state, null, 2) + '\n');
  const bytes = pretty.length <= MAX_JSON ? pretty : Buffer.from(JSON.stringify(state) + '\n');
  assert(bytes.length <= MAX_JSON, 'Compact journal exceeds its finite limit. Preserve history for reviewed migration');
  return bytes;
}
async function raw(path, missing = false) { if (!await regular(path)) { if (missing) return null; throw new Error(`Missing file ${path}`); } const info = await stat(path); assert(info.size <= MAX_JSON, 'Operational JSON exceeds its finite limit'); return readFile(path); }
async function json(path, missing = false) { const data = await raw(path, missing); return data ? JSON.parse(data) : null; }
async function fileHash(path) { assert(await regular(path), `Missing evidence ${path}`); const hash = createHash('sha256'); for await (const chunk of createReadStream(path)) hash.update(chunk); return hash.digest('hex'); }
async function atomic(path, value) {
  return atomicBytes(path, Buffer.from(JSON.stringify(value, null, 2) + '\n'));
}
async function atomicBytes(path, bytes) {
  assert(bytes.length <= MAX_JSON, 'Operational JSON exceeds its finite limit before write');
  await regular(path); await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${randomUUID()}.tmp`;
  try { await writeFile(tmp, bytes, { flag: 'wx', mode: 0o600 }); await rename(tmp, path); }
  finally { try { await unlink(tmp); } catch (error) { if (error.code !== 'ENOENT') throw error; } }
}
function git(project, args) { return execFileSync('git', args, { cwd: project, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }).trim(); }

export function validateDelivery(config) {
  keys(config, ['schemaVersion', 'charter', 'team', 'domains', 'skills', 'ledger', 'verification'], 'Delivery config');
  assert(config.schemaVersion === 1, 'Unsupported delivery schema');
  keys(config.charter, ['objective', 'beneficiary', 'journey', 'nonGoals', 'specification', 'acceptanceOwner', 'finalAudit', 'acceptance'], 'Charter');
  for (const key of ['objective', 'beneficiary', 'journey', 'specification']) text(config.charter[key], key);
  strings(config.charter.nonGoals, 'Non-goals');
  keys(config.team, ['ceiling', 'integrationOwner', 'testingOwner', 'reviewOwner', 'roles'], 'Team');
  assert(Number.isInteger(config.team.ceiling) && config.team.ceiling >= 0, 'Declare the authorized delegated-worker ceiling');
  assert(Array.isArray(config.team.roles) && config.team.roles.length > 0 && config.team.roles.length <= 200, 'Declare a bounded role inventory');
  const roles = new Set();
  for (const item of config.team.roles) {
    keys(item, ['id', 'kind', 'domains', 'continuing', 'nativeGoalRequired', 'model', 'authority'], 'Role');
    id(item.id); assert(!roles.has(item.id), 'Duplicate role'); roles.add(item.id);
    assert(['integrator', 'domain', 'reviewer', 'specialist'].includes(item.kind), 'Unknown role kind');
    strings(item.domains, 'Role domains').forEach(id); strings(item.authority, 'Role authority');
    assert(typeof item.continuing === 'boolean' && typeof item.nativeGoalRequired === 'boolean', 'Declare goal and continuation requirements');
    keys(item.model, ['name', 'effort'], 'Model policy'); text(item.model.name, 'Model'); text(item.model.effort, 'Reasoning effort');
  }
  for (const owner of [config.team.integrationOwner, config.team.testingOwner, config.team.reviewOwner, config.charter.acceptanceOwner]) role(config, owner);
  assert(role(config, config.team.integrationOwner).kind === 'integrator', 'Integration owner must be an integrator');
  assert(Array.isArray(config.verification) && config.verification.length, 'Declare actual verification commands');
  const commands = new Set();
  for (const command of config.verification) {
    keys(command, ['id', 'argv', 'scope', 'materials', 'environment', 'skipPolicy', 'method', 'protocol'], 'Verification command');
    id(command.id); assert(!commands.has(command.id), 'Duplicate verification command'); commands.add(command.id);
    assert(['command', 'manual'].includes(command.method ?? 'command'), 'Invalid verification method');
    const argv = strings(command.argv, 'Command argv');
    if (command.method === 'manual') { text(command.protocol, 'Manual acceptance protocol'); relative(command.protocol.split('#')[0]); assert(!/[\x00-\x1f]/.test(command.protocol), 'Invalid protocol reference'); }
    else assert(argv.length && command.protocol === undefined, 'Command verification needs argv and no manual protocol');
    assert(['focused', 'combined', 'final'].includes(command.scope), 'Invalid verification scope');
    strings(command.materials, 'Material requirements').forEach(relative); strings(command.environment, 'Environment requirements').forEach(name => assert(/^[A-Z][A-Z0-9_]*$/.test(name) && !/(?:TOKEN|SECRET|PASSWORD|CREDENTIAL|PRIVATE_KEY|API_KEY)/.test(name), 'Environment requirements must name nonsecret variables'));
    text(command.skipPolicy, 'Skip policy');
  }
  assert(Array.isArray(config.charter.acceptance) && config.charter.acceptance.length, 'Declare acceptance criteria');
  const criteria = new Set();
  for (const criterion of config.charter.acceptance) {
    keys(criterion, ['id', 'description', 'scope', 'independent', 'verification'], 'Acceptance criterion');
    id(criterion.id); assert(!criteria.has(criterion.id), 'Duplicate acceptance criterion'); criteria.add(criterion.id);
    text(criterion.description, 'Acceptance description'); assert(['focused', 'combined', 'final'].includes(criterion.scope) && typeof criterion.independent === 'boolean', 'Declare acceptance scope and independence');
    assert(strings(criterion.verification, 'Criterion commands').length && criterion.verification.every(command => commands.has(command)), 'Acceptance references unknown or empty verification commands');
  }
  const audit = config.charter.acceptance.find(item => item.id === config.charter.finalAudit);
  assert(audit?.scope === 'final' && audit.independent, 'Declare an independent final whole-outcome audit');
  assert(Array.isArray(config.domains), 'Declare domains'); const domains = new Set();
  for (const domain of config.domains) {
    keys(domain, ['id', 'objective', 'owner', 'acceptance', 'sources'], 'Domain');
    id(domain.id); assert(!domains.has(domain.id), 'Duplicate domain'); domains.add(domain.id); text(domain.objective, 'Domain objective');
    const owner = role(config, domain.owner); assert(owner.domains.includes(domain.id), 'Domain owner routing disagrees with role');
    assert(strings(domain.acceptance, 'Domain acceptance').length && domain.acceptance.every(key => criteria.has(key)), 'Domain references unknown or empty acceptance'); strings(domain.sources, 'Domain sources').forEach(textValue => text(textValue, 'Source reference'));
  }
  for (const item of config.team.roles) assert(item.domains.every(key => domains.has(key)), 'Role references an unknown domain');
  assert(Array.isArray(config.skills), 'Declare composed skill references');
  for (const skill of config.skills) {
    keys(skill, ['id', 'reference', 'revision', 'sha256'], 'Skill contract'); id(skill.id); relative(skill.reference);
    assert(REV.test(skill.revision) && HEX.test(skill.sha256), 'Skill composition needs tested revision and exact contract hash');
  }
  keys(config.ledger, ['kind', 'entrypoint'], 'Ledger adapter'); assert(config.ledger.kind === 'worker-flow', 'Use the existing worker-flow batch ledger'); relative(config.ledger.entrypoint);
  return config;
}

function empty(config) {
  const records = Object.fromEntries(TYPES.map(type => [type, {}]));
  records.objective.project = { id: 'project', owner: config.charter.acceptanceOwner, parent: null, text: config.charter.objective, acceptance: config.charter.acceptance.map(item => item.id), status: 'active', scope: 'project' };
  for (const domain of config.domains) records.objective[`domain-${domain.id}`] = { id: `domain-${domain.id}`, owner: domain.owner, parent: 'project', text: domain.objective, acceptance: domain.acceptance, status: 'active', scope: 'domain' };
  return { schemaVersion: 1, configHash: digest(config), configSnapshot: structuredClone(config), revision: 0, records, journal: [] };
}
function reference(state, type, value) { const record = state.records[type][value]; assert(record, `Unknown ${type} ${value}`); return record; }
function objective(state, value) { return reference(state, 'objective', value); }
function assertNoCycle(records, field) {
  function visit(key, trail) { assert(!trail.has(key), 'Cyclic relationship'); const item = records[key]; if (!item) return; const next = item[field]; for (const target of Array.isArray(next) ? next : next ? [next] : []) visit(target, new Set([...trail, key])); }
  for (const key of Object.keys(records)) visit(key, new Set());
}

async function evidence(items, required = false) {
  assert(Array.isArray(items) && (!required || items.length), 'Actual evidence is required');
  const result = [];
  for (const item of items) {
    keys(item, ['file', 'sha256', 'kind'], 'Evidence'); assert(isAbsolute(item.file) && HEX.test(item.sha256), 'Evidence needs absolute path and hash');
    assert(['behavior', 'test', 'source', 'integration', 'review', 'custody', 'negative-search', 'scope', 'host-readback', 'communication'].includes(item.kind), 'Unknown evidence kind');
    assert(await fileHash(item.file) === item.sha256, 'Evidence changed'); result.push({ ...item, file: resolve(item.file) });
  }
  return result;
}
function observation(record) {
  iso(record.observedAt); assert(Number.isInteger(record.validForSeconds) && record.validForSeconds > 0 && record.validForSeconds <= 604800, 'Observation requires a finite freshness interval');
  assert(Date.parse(record.observedAt) <= Date.now() + 60000, 'Observation cannot claim future freshness');
  assert(['host-tool', 'worker-report', 'independent-tool'].includes(record.provenance), 'Declare observation provenance');
  text(record.tool, 'Observed tool'); text(record.toolRevision, 'Tool revision');
}
function fresh(record) { return !!record && Date.now() - Date.parse(record.observedAt) <= record.validForSeconds * 1000; }
function allowedActor(config, actor, owner, authority) { const a = role(config, actor); assert(actor === owner || actor === config.team.integrationOwner || a.authority.includes(authority), 'Role has no authority for this relationship'); }
function activeObjective(state, idValue) {
  const item = objective(state, idValue); let cursor = item; const seen = new Set();
  while (cursor) {
    assert(!seen.has(cursor.id), 'Cyclic objective ancestry'); seen.add(cursor.id);
    assert(!['stopped', 'paused', 'complete'].includes(cursor.status), 'Objective or ancestor is stopped, paused or complete');
    cursor = cursor.parent ? objective(state, cursor.parent) : null;
  }
  return item;
}
function assertNativeContinuation(state, target, owner) {
  const ancestry = new Set(); let cursor = objective(state, target);
  while (cursor) { assert(!ancestry.has(cursor.id), 'Cyclic objective ancestry'); ancestry.add(cursor.id); cursor = cursor.parent ? objective(state, cursor.parent) : null; }
  assert(!Object.values(state.records['native-goal']).some(item => (item.pauseHold || item.status === 'paused') && (item.owner === owner || ancestry.has(item.objective))), 'A known native pause remains in force; reconcile explicit human resume authority and fresh supported active readback');
}
function ledgerReference(value) { text(value, 'Existing batch id'); assert(ID.test(value), 'Use a safe existing batch id'); }

async function batchReadback(project, handoff) {
  const common = git(project, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  const database = join(common, 'worker-flow', 'work.sqlite');
  assert(await regular(database), 'Existing batch ledger is unavailable; handoff remains unverified');
  const query = 'import sqlite3,json,sys,pathlib\np=pathlib.Path(sys.argv[1]).resolve().as_uri()+"?mode=ro"\nc=sqlite3.connect(p,uri=True)\ntry:\n r=c.execute("SELECT body FROM work WHERE id=?",(sys.argv[2],)).fetchone()\n print(r[0] if r else "null")\nfinally:c.close()';
  let value;
  for (const executable of process.platform === 'win32' ? ['python', 'python3'] : ['python3', 'python']) {
    try { value = JSON.parse(execFileSync(executable, ['-I', '-S', '-c', query, database, handoff.batch], { encoding: 'utf8', timeout: 10000, windowsHide: true, maxBuffer: 8 * 1024 ** 2, stdio: ['ignore', 'pipe', 'pipe'] })); break; }
    catch { /* A missing interpreter or refused query does not establish a batch. */ }
  }
  assert(value && value.owner === handoff.owner && value.head === handoff.revision, 'Existing batch owner or frozen revision does not match the handoff');
  assert(git(project, ['cat-file', '-t', handoff.revision]) === 'commit', 'Frozen handoff revision is unavailable');
  const expected = handoff.status === 'correction' ? ['working', 'blocked', 'frozen'] : handoff.status === 'submitted' ? ['submitted', 'integrated', 'accepted'] : handoff.status === 'integrated' ? ['integrated', 'accepted'] : ['accepted'];
  assert(expected.includes(value.status), 'Existing batch ledger has not reached the claimed handoff stage');
  if (['integrated', 'accepted'].includes(handoff.status)) {
    assert(value.landed === handoff.landed && git(project, ['cat-file', '-t', handoff.landed]) === 'commit', 'Existing landed commit does not match');
    assert(git(project, ['merge-base', 'HEAD', handoff.landed]) === handoff.landed, 'Landed revision is not contained in the receiving checkout');
  }
  for (const proof of [...Object.values(value.proofs ?? {}), ...(value.review ? [value.review] : []), ...(value.acceptance ? [value.acceptance] : [])]) {
    assert(proof.file && HEX.test(proof.sha256) && await fileHash(proof.file) === proof.sha256, 'Existing batch evidence changed');
  }
  return { batch: handoff.batch, status: value.status, head: value.head, landed: value.landed ?? null, authoritative: 'worker-flow', readOnly: true };
}

async function stamp(project, command) {
  assert(!git(project, ['status', '--porcelain=v1', '--untracked-files=all']), 'Acceptance needs clean committed source and private evidence outside the checkout');
  const revision = git(project, ['rev-parse', 'HEAD']);
  const materials = {};
  for (const file of command.materials) materials[file] = await fileHash(join(project, relative(file)));
  const environment = Object.fromEntries(command.environment.map(name => { assert(process.env[name] !== undefined && process.env[name] !== '', `Required nonsecret environment identity is missing: ${name}`); return [name, digest(process.env[name])]; }));
  const source = digest(revision);
  return { revision, source, materials, environment, signature: digest({ revision, source, materials, environment, command }) };
}
function latestAcceptance(state, target, criterion, command) {
  return Object.values(state.records.acceptance).filter(item => item.objective === target && item.criterion === criterion && item.command === command)
    .sort((a, b) => (b.recordedRevision ?? 0) - (a.recordedRevision ?? 0))[0];
}
async function currentAcceptance(config, state, project, item, cache = null) {
  const { objective: target, criterion: criterionId, command: commandId } = item;
  const goal = objective(state, target), criterion = config.charter.acceptance.find(row => row.id === criterionId);
  const command = config.verification.find(row => row.id === commandId);
  assert(criterion && command, 'Acceptance contract reference is unavailable');
  assert(latestAcceptance(state, target, criterionId, commandId)?.id === item.id && item.contractHash === digest(config), `Current accepted evidence is missing for ${criterionId}/${commandId}`);
  assert(!criterion.independent || item.by !== goal.owner && [config.team.testingOwner, config.team.reviewOwner].includes(item.by), 'Current acceptance lacks independent attribution');
  if (cache && !cache.has(commandId)) cache.set(commandId, stamp(project, command));
  const current = cache ? await cache.get(commandId) : await stamp(project, command);
  assert(item.stamp.signature === current.signature, `Current accepted evidence is missing for ${criterionId}/${commandId}: source or inputs changed`);
  try { await evidence(item.evidence, true); } catch { throw new Error(`Current accepted evidence is missing for ${criterionId}/${commandId}: artifact changed`); }
  return item;
}
async function acceptedGate(config, state, project, target, criterionId, commandId) {
  const item = latestAcceptance(state, target, criterionId, commandId);
  assert(item?.status === 'passed', `Current accepted evidence is missing for ${criterionId}/${commandId}`);
  return currentAcceptance(config, state, project, item);
}

const FIELDS = {
  objective: ['parent', 'text', 'acceptance', 'scope', 'status', 'cause', 'authorityReference', 'dependency', 'alternativeAudit'],
  capability: ['host', 'operations', 'observedAt', 'validForSeconds', 'provenance', 'tool', 'toolRevision', 'capacity'],
  assignment: ['objective', 'role', 'domains', 'status', 'host', 'identity', 'batch', 'next'],
  turn: ['assignment', 'status', 'host', 'identity', 'observedAt', 'validForSeconds', 'provenance', 'tool', 'toolRevision'],
  'native-goal': ['objective', 'host', 'identity', 'status', 'capability', 'observedAt', 'validForSeconds', 'provenance', 'tool', 'toolRevision', 'budget', 'resumeAuthorityReference'],
  request: ['objective', 'from', 'description', 'status', 'dependencies', 'next', 'nextActor', 'decisionOwner', 'outcome', 'replacement', 'acceptance', 'handoff'],
  dependency: ['objective', 'description', 'producer', 'consumer', 'status', 'next', 'dependsOn', 'outcome'],
  handoff: ['objective', 'batch', 'revision', 'receiver', 'status', 'landed', 'consumers', 'outcome', 'correction'],
  custody: ['objective', 'kind', 'reference', 'receiver', 'status', 'reason', 'next', 'inspection'],
  search: ['objective', 'question', 'corpus', 'revision', 'method', 'outcome', 'reopenWhen', 'hypothesis'],
  dispatch: ['role', 'objective', 'operation', 'capability', 'status', 'identity', 'context', 'reconciliation', 'result', 'replaces'],
  acceptance: ['objective', 'criterion', 'command', 'status', 'skips', 'skipJustification', 'outcome', 'exit', 'runtime']
};

async function mutate(config, state, project, type, input, actor, existing = null) {
  assert(TYPES.includes(type), 'Unknown relationship type');
  if (existing) input = { id: existing.id, owner: existing.owner, ...input };
  keys(input, ['id', 'owner', 'note', 'evidence', ...FIELDS[type]], type);
  id(input.id); role(config, input.owner); role(config, actor); text(input.note, 'Decision note');
  if (existing) { assert(input.id === existing.id && input.owner === existing.owner, 'Relationship identity and owner are immutable'); allowedActor(config, actor, existing.owner, type); }
  else allowedActor(config, actor, input.owner, type);
  const row = { ...(existing ?? {}), ...input, evidence: await evidence(input.evidence ?? existing?.evidence ?? []) };
  if (type === 'objective') {
    assert(['project', 'domain', 'milestone'].includes(row.scope) && ['active', 'blocked', 'paused', 'stopped', 'complete'].includes(row.status), 'Invalid objective state');
    text(row.text, 'Objective text'); assert(strings(row.acceptance, 'Objective acceptance').length && row.acceptance.every(key => config.charter.acceptance.some(item => item.id === key)), 'Unknown or empty objective acceptance');
    if (row.parent) objective(state, row.parent);
    if (!existing) assert(row.scope === 'milestone' && row.parent, 'Additional goals must be linked milestones; amend configuration for project or domain identities');
    if (existing) assert(row.parent === existing.parent && row.scope === existing.scope, 'Objective ancestry and kind cannot be changed to evade the continuing goal');
    if (existing?.status === 'complete') assert(row.status === 'complete', 'Completed objective needs an explicit new objective');
    if (existing && (['stopped', 'paused'].includes(existing.status) && row.status !== existing.status || existing.text !== row.text || canonical(existing.acceptance) !== canonical(row.acceptance))) {
      assert((actor === config.team.integrationOwner || row.id !== 'project' && actor === row.owner) && input.cause === 'human' && input.authorityReference
        && input.authorityReference !== existing.authorityReference && input.evidence?.some(item => item.kind === 'scope' && !(existing.evidence ?? []).some(old => old.sha256 === item.sha256)), 'Human resumption or scope amendment needs new explicit authority and evidence');
    }
    if (['stopped', 'paused'].includes(row.status)) assert(row.cause === 'human' && row.authorityReference && row.evidence.some(item => item.kind === 'scope'), 'Preserve an explicit human stop or pause');
    if (row.status === 'blocked') {
      assert(row.dependency && row.alternativeAudit && row.evidence.length, 'Whole-objective block needs a dependency and an audit of alternative work');
      reference(state, 'dependency', row.dependency); text(row.alternativeAudit, 'Alternative-work audit');
    }
    assert(row.status !== 'complete', 'Use complete for whole-objective acceptance');
  } else if (type === 'capability') {
    text(row.host, 'Host'); observation(row); object(row.operations, 'Supported operations');
    assert(row.evidence.length, 'Capability snapshots require actual evidence');
    for (const [operation, status] of Object.entries(row.operations)) assert(OPERATIONS.includes(operation) && ['supported', 'unsupported', 'unknown'].includes(status), 'Unsupported capability declaration');
    if (row.capacity !== undefined) assert(Number.isInteger(row.capacity) && row.capacity >= 0, 'Capacity snapshot must be a nonnegative integer');
  } else if (type === 'assignment') {
    objective(state, row.objective); role(config, row.role); assert(row.role === row.owner, 'Assignment owner must match its configured role');
    assert(['unknown', 'allocated', 'released', 'blocked', 'complete'].includes(row.status), 'Invalid assignment state');
    assert(strings(row.domains, 'Assigned domains').every(domain => role(config, row.role).domains.includes(domain)), 'Assignment expands domain ownership');
    if (row.status === 'allocated') activeObjective(state, row.objective);
    if (row.identity) text(row.identity, 'Host context identity'); if (row.batch) ledgerReference(row.batch);
  } else if (type === 'turn') {
    const assignment = reference(state, 'assignment', row.assignment); assert(assignment.owner === row.owner, 'Turn belongs to another assignment owner');
    assert(['running', 'idle', 'completed', 'failed', 'unknown'].includes(row.status), 'Invalid observed turn state'); observation(row); assert(row.evidence.length, 'Observed turns need evidence');
  } else if (type === 'native-goal') {
    objective(state, row.objective); observation(row); assert(row.evidence.length, 'Native goal readback needs evidence');
    assert(['active', 'paused', 'blocked', 'completed', 'unknown'].includes(row.status), 'Invalid native goal readback');
    text(row.identity, 'Native identity'); const cap = reference(state, 'capability', row.capability);
    assert(cap.host === row.host && (row.status === 'unknown' || cap.operations['goal.read'] === 'supported' && fresh(cap)), 'No fresh supported goal read capability');
    if (existing) assert(row.objective === existing.objective && row.host === existing.host && row.identity === existing.identity, 'Native goal identity and objective are immutable');
    if (row.status === 'paused') row.pauseHold = existing?.pauseHold ?? { observedAt: row.observedAt, evidence: row.evidence.map(item => item.sha256) };
    if (existing?.pauseHold && row.status === 'active') {
      assert((actor === config.team.integrationOwner || row.objective !== 'project' && actor === row.owner && actor === objective(state, row.objective).owner) && fresh(row) && input.resumeAuthorityReference && input.resumeAuthorityReference !== existing.resumeAuthorityReference
        && input.observedAt && Date.parse(input.observedAt) >= Date.parse(existing.pauseHold.observedAt)
        && input.evidence?.some(item => item.kind === 'host-readback' && !existing.pauseHold.evidence.includes(item.sha256))
        && input.evidence?.some(item => item.kind === 'scope' && !existing.pauseHold.evidence.includes(item.sha256)), 'Native pause needs new explicit human resume authority and fresh active readback');
      delete row.pauseHold;
    }
    if (row.budget !== undefined) assert(Number.isFinite(row.budget) && row.budget >= 0, 'Native budget must be a nonnegative observation');
  } else if (type === 'request') {
    if (existing) assert(['objective', 'from', 'description'].every(key => row[key] === existing[key]), 'The original request scope is immutable; supersede it for a changed ask');
    objective(state, row.objective); role(config, row.from); text(row.description, 'Actionable request');
    assert(['accepted', 'deferred', 'fulfilled', 'rejected', 'superseded'].includes(row.status), 'Invalid request disposition');
    if (existing) assert(!TERMINAL.has(existing.status), 'Request is already closed');
    strings(row.dependencies ?? [], 'Request dependencies').forEach(key => reference(state, 'dependency', key));
    if (row.status === 'deferred') assert(row.dependencies?.length && row.next, 'A deferral needs dependency and next owner');
    if (row.next) role(config, row.next);
    if (row.nextActor) role(config, row.nextActor);
    if (row.decisionOwner) role(config, row.decisionOwner);
    if (TERMINAL.has(row.status)) {
      text(row.outcome, 'Actual disposition'); assert(row.evidence.length, 'Terminal request disposition requires evidence');
      if (row.status === 'fulfilled') assert(row.evidence.some(item => !['communication', 'host-readback'].includes(item.kind)), 'Another message or host readback is not request fulfillment');
      if (row.status === 'fulfilled') {
        assert((row.dependencies ?? []).every(key => reference(state, 'dependency', key).status === 'resolved'), 'Deferred dependencies remain unresolved');
        if (row.acceptance) {
          const accepted = reference(state, 'acceptance', row.acceptance);
          assert(accepted.objective === row.objective && accepted.status === 'passed', 'Request acceptance must be a passed result for the same objective');
          assert((await acceptedGate(config, state, project, row.objective, accepted.criterion, accepted.command)).id === accepted.id, 'Request acceptance is no longer the latest authoritative result');
        }
        if (row.handoff) {
          const received = reference(state, 'handoff', row.handoff);
          assert(received.objective === row.objective && ['integrated', 'accepted'].includes(received.status) && received.outcome, 'Request handoff has not produced the related integrated outcome');
          await evidence(received.evidence, true);
          await batchReadback(project, received);
        }
      }
      if (row.status === 'superseded') { assert(row.replacement !== row.id, 'A request cannot supersede itself'); const other = reference(state, 'request', row.replacement); assert(!TERMINAL.has(other.status) && other.owner === row.owner, 'Use an open same-owner replacement'); }
      if (row.acceptance) reference(state, 'acceptance', row.acceptance); if (row.handoff) reference(state, 'handoff', row.handoff);
    }
  } else if (type === 'dependency') {
    if (existing) assert(['objective', 'description', 'producer', 'consumer'].every(key => row[key] === existing[key]), 'Dependency objective and custody are immutable; record a new dependency for changed scope');
    objective(state, row.objective); role(config, row.producer); role(config, row.consumer); role(config, row.next);
    text(row.description, 'Dependency'); assert(['open', 'blocked', 'resolved'].includes(row.status), 'Invalid dependency state');
    strings(row.dependsOn ?? [], 'Dependency predecessors').forEach(key => reference(state, 'dependency', key));
    if (row.status === 'resolved') assert(row.evidence.length && row.outcome, 'Resolved dependency requires actual evidence and outcome');
  } else if (type === 'handoff') {
    objective(state, row.objective); role(config, row.receiver); ledgerReference(row.batch); assert(REV.test(row.revision), 'Handoff needs its actual source revision');
    assert(['submitted', 'correction', 'integrated', 'accepted'].includes(row.status), 'Invalid handoff stage');
    if (row.status === 'correction') { assert(actor === row.receiver && row.correction && row.evidence.length, 'Receiving correction needs the receiver and evidence'); }
    if (['integrated', 'accepted'].includes(row.status)) {
      assert(actor === config.team.integrationOwner && row.evidence.some(item => item.kind === 'integration') && REV.test(row.landed ?? ''), 'Integration needs the actual receiver, landed revision and equivalence evidence');
      strings(row.consumers, 'Affected consumers');
    }
    if (row.status === 'accepted') assert(row.evidence.some(item => item.kind === 'review'), 'Acceptance needs independent combined review evidence');
    row.ledgerReadback = await batchReadback(project, row);
  } else if (type === 'custody') {
    objective(state, row.objective); assert(['checkout', 'service', 'profile', 'artifact'].includes(row.kind), 'Unknown custody kind');
    assert(['owned', 'transferred', 'retained', 'retired'].includes(row.status), 'Invalid custody disposition'); text(row.reference, 'Private owned target reference');
    if (row.status === 'transferred') assert(row.receiver && role(config, row.receiver) && row.evidence.length, 'Custody transfer requires a receiver and evidence');
    if (row.status === 'retired') {
      keys(row.inspection, ['untracked', 'ignored', 'evidence', 'processes', 'unsaved'], 'Custody inspection');
      assert(Object.values(row.inspection).every(value => value === true) && Object.keys(row.inspection).length === 5 && row.evidence.some(item => item.kind === 'custody'), 'Disposal requires complete custody inspection and evidence');
    }
    text(row.reason, 'Custody reason'); if (row.next) role(config, row.next);
  } else if (type === 'search') {
    objective(state, row.objective); for (const key of ['question', 'corpus', 'revision', 'method', 'reopenWhen', 'hypothesis']) text(row[key], key);
    assert(row.outcome === 'negative' && row.evidence.some(item => item.kind === 'negative-search'), 'Negative searches need finite actual evidence');
    assert(!Object.values(state.records.search).some(other => other.id !== row.id && ['question', 'corpus', 'revision', 'hypothesis'].every(key => row[key] === other[key])), 'An unchanged negative search already exists. Reuse its record');
  } else if (type === 'dispatch') {
    if (!existing) activeObjective(state, row.objective); else objective(state, row.objective);
    const assigned = role(config, row.role); assert(row.role === row.owner, 'Dispatch belongs to its configured role');
    assert(['thread.create', 'goal.create', 'message.send'].includes(row.operation), 'This journal does not implement that host control operation');
    assert(['intent', 'unknown', 'succeeded', 'not-created'].includes(row.status), 'Invalid dispatch state');
    if (!existing) {
      assertNativeContinuation(state, row.objective, row.role);
      assert(row.status === 'intent', 'Journal intent before invoking an external tool');
      assert(role(config, actor).authority.includes('dispatch'), 'Dispatch intent needs explicitly configured authority');
      const cap = reference(state, 'capability', row.capability); assert(fresh(cap) && cap.operations[row.operation] === 'supported', 'No fresh supported dispatch capability');
      row.host = cap.host;
      const creation = ['thread.create', 'goal.create'].includes(row.operation);
      const prior = Object.values(state.records.dispatch).filter(other => other.id !== row.id && other.role === row.role && other.status !== 'not-created');
      const assignments = Object.values(state.records.assignment).filter(item => item.role === row.role && item.identity);
      if (creation) {
        assert(!prior.some(other => ['thread.create', 'goal.create'].includes(other.operation) && ['intent', 'unknown'].includes(other.status)), 'Existing or unresolved dispatch must be reconciled and reused before retrying; persistent-owner creation cannot switch objectives or creation operations');
        assert(!prior.some(other => other.operation === row.operation && other.status === 'succeeded'), 'Existing successful creation must be reused across objectives');
        if (row.operation === 'thread.create') assert(!assignments.length && !prior.some(other => other.operation === 'goal.create' && other.status === 'succeeded'), 'A known existing owner must be reused; replacement thread creation is not authorized');
        else {
          text(row.context, 'Existing verified context');
          const created = prior.find(other => other.operation === 'thread.create' && other.status === 'succeeded' && other.identity === row.context && other.host === cap.host);
          const assignedContext = assignments.find(item => item.identity === row.context && item.host === cap.host);
          const observedContext = assignedContext && Object.values(state.records.turn).find(item => item.assignment === assignedContext.id && item.owner === row.role && item.identity === row.context && item.host === cap.host
            && fresh(item) && item.status !== 'unknown' && ['host-tool', 'independent-tool'].includes(item.provenance) && item.evidence?.some(proof => proof.kind === 'host-readback'));
          assert(created || observedContext, 'Initial goal creation must name the same role existing verified context on the same host');
          await evidence((created ?? observedContext).evidence, true);
        }
      } else assert(!prior.some(other => other.objective === row.objective && other.operation === row.operation), 'Existing or unresolved dispatch must be reconciled and reused before retrying');
      const running = new Set([...Object.values(state.records.assignment).filter(item => item.status === 'allocated').map(item => item.role),
        ...Object.values(state.records.dispatch).filter(item => ['intent', 'unknown', 'succeeded'].includes(item.status)).map(item => item.role), row.role]
        .filter(key => role(config, key).kind !== 'integrator'));
      assert(running.size <= config.team.ceiling, 'Dispatch exceeds the authorized delegated-worker ceiling');
      if (cap.capacity !== undefined) assert(running.size <= cap.capacity, 'Dispatch exceeds observed host capacity');
    } else {
      assert(row.role === existing.role && row.objective === existing.objective && row.operation === existing.operation && row.capability === existing.capability && row.context === existing.context, 'Dispatch scope and context are immutable');
      assert(['intent', 'unknown'].includes(existing.status), 'A resolved dispatch cannot be replayed');
      assert(row.status !== 'intent', 'A dispatched or ambiguous intent cannot be retried; reconcile the original result');
      if (row.status === 'succeeded') assert(row.identity && row.evidence.some(item => item.kind === 'host-readback'), 'Success needs actual returned identity and host readback');
      if (row.status === 'not-created') assert(actor !== row.owner && row.reconciliation && row.evidence.some(item => item.kind === 'host-readback'), 'Absent-result reconciliation needs independent evidence before retry');
      if (row.status === 'unknown') assert(row.result, 'Record the lost or ambiguous result');
    }
    assert(assigned, 'Unknown assigned role');
  } else if (type === 'acceptance') {
    if (existing) assert(['objective', 'criterion', 'command'].every(key => row[key] === existing[key]), 'Acceptance objective, criterion and command are immutable; record a new result for changed scope');
    const goal = objective(state, row.objective), criterion = config.charter.acceptance.find(item => item.id === row.criterion);
    assert(criterion && goal.acceptance.includes(criterion.id), 'Acceptance is outside this objective');
    const command = config.verification.find(item => item.id === row.command); assert(command && criterion.verification.includes(command.id), 'Acceptance references an undeclared command');
    assert(['passed', 'failed', 'unrun'].includes(row.status), 'Invalid acceptance result');
    if (row.status !== 'unrun') assert(row.evidence.length && row.outcome, 'Actual verification needs evidence and outcome');
    if (row.status !== 'unrun') { text(row.runtime, 'Actual verification runtime'); assert(Number.isInteger(row.exit) && (row.status === 'passed' ? row.exit === 0 : row.exit !== 0), 'Actual verification exit must match the reported result'); }
    if (command.method === 'manual' && row.status === 'passed') assert(row.evidence.some(item => ['behavior', 'review'].includes(item.kind)), 'Manual acceptance requires actual behavioral or independent review evidence');
    if (criterion.independent) assert(actor !== goal.owner && [config.team.testingOwner, config.team.reviewOwner].includes(actor), 'Acceptance requires the independently assigned testing or review owner');
    strings(row.skips ?? [], 'Actual skipped cases'); if (row.skips?.length) text(row.skipJustification, 'Skip justification under declared policy');
    assert(row.status !== 'passed' || !row.skips?.length, 'Skipped cases cannot receive passed acceptance; reconcile explicit project policy before this gate');
    row.stamp = await stamp(project, command); row.by = actor; row.contractHash = digest(config); row.recordedRevision = state.revision + 1;
  }
  row.updatedAt = new Date().toISOString();
  return row;
}

async function inspectSkills(root, config) {
  const result = [];
  for (const skill of config.skills) {
    let state = 'missing'; try { const bytes = await raw(join(root, relative(skill.reference))); state = digest(bytes.toString('utf8').replace(/\r\n?/g, '\n')) === skill.sha256 ? 'matching' : 'changed'; } catch { /* Keep unavailable explicit. */ }
    result.push({ id: skill.id, reference: skill.reference, testedRevision: skill.revision, state });
  }
  return result;
}
function observations(state) {
  return { capabilities: Object.values(state.records.capability).map(item => ({ ...item, freshness: fresh(item) ? 'fresh' : 'stale', reported: true })),
    nativeGoals: Object.values(state.records['native-goal']).map(item => ({ ...item, freshness: fresh(item) ? 'fresh' : 'stale', reported: true })),
    turns: Object.values(state.records.turn).map(item => ({ ...item, freshness: fresh(item) ? 'fresh' : 'stale', reported: true })) };
}
async function health(root, project, config, state) {
  const observed = observations(state), assignments = Object.values(state.records.assignment);
  const allocated = new Set(assignments.filter(item => item.status === 'allocated' && role(config, item.role).kind !== 'integrator').map(item => item.role));
  const unresolved = Object.values(state.records.dispatch).filter(item => ['intent', 'unknown'].includes(item.status));
  const contexts = new Set(observed.turns.filter(item => item.freshness === 'fresh' && role(config, item.owner).kind !== 'integrator').map(item => `${item.host}/${item.identity}`));
  const issues = [];
  if (allocated.size > config.team.ceiling) issues.push({ kind: 'capacity', count: allocated.size, ceiling: config.team.ceiling });
  for (const item of assignments.filter(row => row.status === 'unknown')) issues.push({ kind: 'allocation-unestablished', id: item.id, owner: item.owner, next: 'Read the existing owner allocation through its supported host adapter; roster identity alone is not engineering allocation' });
  if (contexts.size > config.team.ceiling) issues.push({ kind: 'observed-context-capacity', count: contexts.size, ceiling: config.team.ceiling, next: 'Reconcile authority and actual engineering allocations without changing native goals to alter the count' });
  for (const item of unresolved) issues.push({ kind: 'unresolved-dispatch', id: item.id, owner: item.owner, next: 'Reconcile the existing tool result before another creation attempt' });
  for (const item of [...observed.capabilities, ...observed.nativeGoals, ...observed.turns]) if (item.freshness === 'stale') issues.push({ kind: 'stale-observation', id: item.id, next: 'Refresh through the declared supported tool' });
  for (const item of observed.nativeGoals.filter(row => row.pauseHold || row.status === 'paused')) issues.push({ kind: 'native-pause-preserved', id: item.id, owner: item.owner, next: 'Preserve the known pause until explicit human resume authority and supported active readback are reconciled; this journal never invokes native resume' });
  for (const item of config.team.roles.filter(r => r.continuing && r.nativeGoalRequired)) {
    if (!observed.nativeGoals.some(goal => goal.owner === item.id && goal.freshness === 'fresh' && goal.status === 'active')) issues.push({ kind: 'native-goal-unestablished', owner: item.id, next: 'Read the native current-thread goal through its supported host adapter' });
  }
  const skills = await inspectSkills(root, config); for (const item of skills) if (item.state !== 'matching') issues.push({ kind: 'skill-contract', ...item });
  const acceptance = [], stampCache = new Map();
  for (const goal of Object.values(state.records.objective)) for (const criterionId of goal.acceptance) {
    const criterion = config.charter.acceptance.find(row => row.id === criterionId);
    if (!criterion) { issues.push({ kind: 'acceptance-unverified', objective: goal.id, criterion: criterionId, current: false, currentness: 'unknown', reason: 'The recorded criterion is absent from the current contract' }); continue; }
    for (const commandId of criterion.verification) {
      const item = latestAcceptance(state, goal.id, criterionId, commandId);
      const view = { objective: goal.id, criterion: criterionId, command: commandId, latest: item?.id ?? null, result: item?.status ?? 'unrun', current: false, currentness: 'unknown' };
      if (!item || item.status === 'unrun') view.reason = 'No actual verification result establishes this required gate';
      else {
        try { await currentAcceptance(config, state, project, item, stampCache); view.current = true; view.currentness = 'current'; }
        catch (error) { view.reason = error.message; view.currentness = /clean committed source|environment identity is missing|Missing evidence|Command failed/.test(error.message) ? 'unknown' : 'stale'; }
      }
      acceptance.push(view);
      if (view.result === 'failed') issues.push({ kind: 'acceptance-failed', ...view, next: 'Correct the actual failure and record a qualified new result; retain the failed occurrence' });
      if (!view.current) issues.push({ kind: view.currentness === 'stale' ? 'acceptance-stale' : 'acceptance-unverified', ...view, next: 'Establish the declared source, material, environment and actual evidence before reusing acceptance' });
    }
  }
  for (const item of Object.values(state.records.objective).filter(row => row.status === 'complete')) {
    try { await verifyCompletion(config, state, project, item.id); }
    catch (error) { issues.push({ kind: 'completed-objective-unqualified', id: item.id, reason: error.message, next: 'Retain historical completion and reconcile current source, contract and latest gate results' }); }
  }
  const handoffs = [];
  for (const item of Object.values(state.records.handoff)) {
    try { handoffs.push({ ...item, ledger: await batchReadback(project, item), current: true }); }
    catch (error) { handoffs.push({ ...item, current: false, reason: error.message }); issues.push({ kind: 'handoff-unverified', id: item.id, next: 'Reconcile the authoritative existing batch ledger and its source/evidence' }); }
  }
  return { project, revision: state.revision, configCurrent: state.configHash === digest(config), counts: {
    configuredRoles: config.team.roles.length, configuredDelegatedRoles: config.team.roles.filter(r => r.kind !== 'integrator').length,
    allocatedDelegatedRoles: allocated.size, observedDelegatedContexts: contexts.size, authorizedCeiling: config.team.ceiling,
    observedRunningTurns: observed.turns.filter(item => item.status === 'running' && item.freshness === 'fresh').length,
    observedActiveNativeGoals: observed.nativeGoals.filter(item => item.status === 'active' && item.freshness === 'fresh').length,
    nativeChatCapacity: observed.capabilities.filter(item => item.freshness === 'fresh').map(item => ({ host: item.host, capacity: item.capacity ?? 'unknown', provenance: item.provenance })) },
    objectives: Object.values(state.records.objective), requests: Object.values(state.records.request).filter(item => !TERMINAL.has(item.status)).map(item => ({ ...item, route: item.decisionOwner === config.team.integrationOwner ? 'integration-decision' : 'owner-or-direct-peer', sendsNotification: false })),
    unresolvedDispatches: unresolved, observations: observed, skills, handoffs, acceptance, issues,
    ledger: { ...config.ledger, relationship: 'Batch IDs are references to the existing ledger; no batch states are copied here' } };
}

function amendment(config, next, state) {
  validateDelivery(next);
  for (const key of ['integrationOwner', 'testingOwner', 'reviewOwner']) assert(next.team[key] === config.team[key], 'Recorded oversight owners need a separate explicit custody migration');
  assert(next.charter.acceptanceOwner === config.charter.acceptanceOwner, 'Recorded outcome acceptance owner is immutable in additive configuration');
  for (const old of config.team.roles) {
    const found = next.team.roles.find(item => item.id === old.id);
    assert(found && found.kind === old.kind && old.domains.every(domain => found.domains.includes(domain)), 'Cannot remove or reassign a recorded role');
  }
  for (const old of config.domains) {
    const found = next.domains.find(item => item.id === old.id);
    assert(found && found.owner === old.owner && old.acceptance.every(key => found.acceptance.includes(key)), 'Cannot remove or reassign an existing domain');
  }
  for (const old of config.charter.acceptance) assert(next.charter.acceptance.some(item => item.id === old.id), 'Cannot remove an acceptance identity');
  for (const old of config.verification) assert(next.verification.some(item => item.id === old.id), 'Cannot remove a verification command identity');
  const result = structuredClone(state);
  result.configHash = digest(next); result.configSnapshot = structuredClone(next);
  if (digest(config) !== digest(next)) for (const item of Object.values(result.records.objective)) if (item.status === 'complete') { item.status = 'active'; delete item.completion; }
  result.records.objective.project.text = next.charter.objective;
  result.records.objective.project.acceptance = next.charter.acceptance.map(item => item.id);
  if (result.records.objective.project.status === 'complete' && digest(config.charter) !== digest(next.charter)) result.records.objective.project.status = 'active';
  for (const domain of next.domains) {
    const key = `domain-${domain.id}`, previous = result.records.objective[key];
    result.records.objective[key] = previous ? { ...previous, text: domain.objective, acceptance: domain.acceptance } : {
      id: key, owner: domain.owner, parent: 'project', text: domain.objective, acceptance: domain.acceptance, status: 'active', scope: 'domain' };
    if (previous?.status === 'complete' && (previous.text !== domain.objective || canonical(previous.acceptance) !== canonical(domain.acceptance))) result.records.objective[key].status = 'active';
  }
  return result;
}

async function configMutation(project, folder, statePath, state, opt) {
  const known = validateDelivery(state.configSnapshot);
  assert(opt.by === known.team.integrationOwner, 'Only the established integration owner may amend configuration');
  assert(opt.authority && isAbsolute(opt.authority), 'Use an actual private human-authority evidence file');
  const authority = { file: resolve(opt.authority), sha256: await fileHash(opt.authority), kind: 'scope' };
  const configPath = join(project, CONFIG), beforeConfig = await raw(configPath), beforeState = await raw(statePath);
  let afterConfig, next, original, path;
  if (opt.verb === 'amend-config') {
    assert(opt.input && isAbsolute(opt.input), 'Supply the complete intended configuration JSON');
    const wanted = validateDelivery(await json(opt.input)); next = amendment(known, wanted, state); afterConfig = Buffer.from(JSON.stringify(wanted, null, 2) + '\n');
  } else {
    id(opt.id); path = join(folder, 'config-transactions', `${opt.id}.json`); original = await json(path);
    assert(original.project === project && ['started', 'applied', 'recovery-required'].includes(original.status), 'No applicable configuration transaction');
    const configHash = digest(beforeConfig), stateHash = digest(beforeState);
    assert([original.beforeConfigHash, original.afterConfigHash].includes(configHash) && [original.beforeStateHash, original.afterStateHash].includes(stateHash), 'Unknown later configuration or operating changes prevent rollback');
    afterConfig = Buffer.from(original.beforeConfig, 'base64'); next = JSON.parse(Buffer.from(original.beforeState, 'base64').toString()); next.journal = structuredClone(state.journal);
  }
  next.revision = state.revision + 1;
  next.journal.push({ sequence: next.revision, time: new Date().toISOString(), actor: opt.by, type: 'configuration', id: opt.verb,
    action: opt.verb, previous: state.configHash, authority, configHash: next.configHash });
  const afterState = journalBytes(next);
  assert(afterConfig.length <= MAX_JSON, 'Configuration exceeds its finite limit');
  const plan = { command: opt.verb, project, actor: opt.by, beforeConfigHash: digest(beforeConfig), afterConfigHash: digest(afterConfig),
    beforeStateHash: digest(beforeState), afterStateHash: digest(afterState), authority, automaticDispatch: false };
  // Stable digest excludes only generated journal time, retaining every intended state relationship.
  const digestState = structuredClone(next); delete digestState.journal.at(-1).time;
  plan.planDigest = digest({ ...plan, afterStateHash: digest(digestState), receipt: opt.id ?? null });
  if (!opt.apply) return { ...plan, applied: false };
  assert(opt['plan-digest'] === plan.planDigest, 'Configuration plan changed. Preview and inspect exact authority again');
  return locked(folder, async () => {
    assert(digest(await raw(configPath)) === plan.beforeConfigHash && digest(await raw(statePath)) === plan.beforeStateHash
      && await fileHash(authority.file) === authority.sha256, 'Configuration inputs changed while waiting');
    const transactionId = `config-${randomUUID()}`, receiptPath = join(folder, 'config-transactions', `${transactionId}.json`);
    const receipt = { ...plan, id: transactionId, status: 'started', beforeConfig: beforeConfig.toString('base64'), afterConfig: afterConfig.toString('base64'),
      beforeState: beforeState.toString('base64'), afterState: afterState.toString('base64') };
    await atomic(receiptPath, receipt);
    try {
      await atomicBytes(statePath, afterState); await atomicBytes(configPath, afterConfig);
      assert(digest(await raw(configPath)) === plan.afterConfigHash && digest(await raw(statePath)) === plan.afterStateHash, 'Configuration readback failed');
      receipt.status = 'applied'; await atomic(receiptPath, receipt);
      if (original) { original.status = 'reverted'; await atomic(path, original); }
      return { ...plan, applied: true, receipt: receiptPath, id: transactionId };
    } catch (error) {
      receipt.status = 'recovery-required'; receipt.error = error.message; await atomic(receiptPath, receipt); throw error;
    }
  });
}

async function verifyCompletion(config, state, project, target) {
  const goal = objective(state, target);
  assert(!['stopped', 'paused'].includes(goal.status), 'A human stop or pause remains in force');
  const children = Object.values(state.records.objective).filter(item => item.parent === target);
  assert(children.every(item => item.status === 'complete'), 'Child objectives remain incomplete');
  for (const child of children) await verifyCompletion(config, state, project, child.id);
  assert(!Object.values(state.records.request).some(item => item.objective === target && !TERMINAL.has(item.status)), 'Actionable requests remain unresolved');
  assert(!Object.values(state.records.dependency).some(item => item.objective === target && item.status !== 'resolved'), 'Dependencies remain unresolved');
  const accepted = [];
  for (const criterionId of goal.acceptance) {
    const criterion = config.charter.acceptance.find(item => item.id === criterionId);
    assert(criterion, 'Objective acceptance criterion is unavailable');
    for (const commandId of criterion.verification) accepted.push((await acceptedGate(config, state, project, target, criterionId, commandId)).id);
  }
  if (target === 'project') assert(goal.acceptance.includes(config.charter.finalAudit), 'Independent final whole-result audit is required');
  return accepted;
}
async function complete(config, state, project, target, actor) {
  const goal = activeObjective(state, target); assert(actor === config.charter.acceptanceOwner || actor === config.team.integrationOwner || target !== 'project' && actor === goal.owner, 'Only the configured outcome acceptance owner or the non-project objective owner may complete this objective');
  const accepted = await verifyCompletion(config, state, project, target);
  return { ...goal, status: 'complete', completion: { contractHash: digest(config), acceptance: accepted }, updatedAt: new Date().toISOString() };
}

// Fold related changes for one reader. Keep each event retrievable, including
// intervening failures, even when the latest state has already been corrected.
export function inbox(state, reader, since) {
  assert(Number.isSafeInteger(since) && since >= 0 && since <= state.revision, 'Invalid inbox cursor');
  const batches = new Map();
  const priorRecipients = new Map();
  for (const { sequence, type, id, record } of state.journal) {
    if (!['request', 'handoff', 'dependency'].includes(type)) continue;
    const { status, owner } = record;
    let recipients;
    if (type === 'request') {
      recipients = TERMINAL.has(status) ? [record.from, owner]
        : [owner, record.decisionOwner, record.nextActor ?? record.next];
    } else if (type === 'handoff') {
      recipients = status === 'submitted' ? [record.receiver] : [owner, ...(record.consumers ?? [])];
    } else {
      recipients = [record.producer, record.consumer, record.next];
    }
    const key = type + '/' + id;
    const previous = priorRecipients.get(key) ?? [];
    priorRecipients.set(key, recipients);
    if (sequence <= since || ![...recipients, ...previous].includes(reader)) continue;
    if (!batches.has(key)) batches.set(key, { type, id, events: [] });
    const batch = batches.get(key);
    batch.events.push({ sequence, status });
    batch.current = state.records[type][id];
  }
  return { reader, since, revision: state.revision, batches: [...batches.values()], sendsNotification: false };
}

function parse(args) {
  const result = { verb: args.shift() ?? 'help' };
  for (let i = 0; i < args.length; i++) {
    const key = args[i]; assert(key.startsWith('--') && !Object.hasOwn(result, key.slice(2)), 'Use unique named operations options');
    if (key === '--apply') result.apply = true;
    else if (key === '--since' && result.verb === 'inbox') { result.since = args[++i]; assert(/^(0|[1-9][0-9]*)$/.test(result.since), 'Invalid inbox cursor'); }
    else { assert(['--project', '--input', '--type', '--id', '--by', '--plan-digest', '--authority'].includes(key) && args[i + 1] && !args[i + 1].startsWith('--'), 'Unknown or missing operations option'); result[key.slice(2)] = args[++i]; }
  }
  return result;
}
async function locked(folder, run) {
  await regular(folder, true); await mkdir(folder, { recursive: true });
  const path = join(folder, 'operations.lock'); let acquired = false;
  try { await mkdir(path); acquired = true; await writeFile(join(path, 'owner.json'), JSON.stringify({ pid: process.pid, host: hostname() }), { flag: 'wx', mode: 0o600 }); return await run(); }
  catch (error) { if (!acquired && error.code === 'EEXIST') throw new Error('Operations journal is locked; preserve and reconcile its owner'); throw error; }
  finally { if (acquired) { await unlink(join(path, 'owner.json')); await rmdir(path); } }
}

export async function operations(root, args = []) {
  const opt = parse([...args]); root = resolve(root);
  if (opt.verb === 'help') return { verbs: ['compact-journal', 'setup', 'amend-config', 'rollback-config', 'validate', 'bootstrap', 'health', 'status', 'inbox', 'record', 'transition', 'complete', 'show', 'history'], config: CONFIG,
    limit: 'This portable adapter records explicit supported-tool evidence. It never creates chats, resumes goals, sends messages or executes verification commands.' };
  assert(opt.project && isAbsolute(opt.project) && await regular(opt.project, true), 'Use an absolute regular project directory');
  const project = await realpath(opt.project), configPath = join(project, CONFIG), folder = join(await projectState(project), 'operations'), statePath = join(folder, 'journal.json');
  if (opt.verb === 'setup') {
    assert(opt.input && isAbsolute(opt.input), 'Setup needs an absolute config JSON input');
    const config = validateDelivery(await json(opt.input)), before = await raw(configPath, true);
    const plan = { schemaVersion: 1, project, path: CONFIG, configHash: digest(config), before: before ? digest(before) : null,
      roles: config.team.roles.map(item => ({ id: item.id, kind: item.kind, domains: item.domains, continuing: item.continuing })), authorizedCeiling: config.team.ceiling, automaticDispatch: false };
    plan.planDigest = digest(plan);
    if (!opt.apply) return plan;
    assert(!before && opt['plan-digest'] === plan.planDigest, 'Setup requires an absent config and its exact preview digest');
    return locked(folder, async () => {
      assert(!await raw(configPath, true) && !await raw(statePath, true), 'Setup state already exists');
      await atomic(statePath, empty(config));
      try { await atomic(configPath, config); } catch (error) { await unlink(statePath); throw error; }
      return { ...plan, applied: true, automaticDispatch: false };
    });
  }
  if (opt.verb === 'compact-journal') {
    keys(opt, ['verb', 'project', 'by', 'apply', 'plan-digest'], 'Compaction');
    // Only this explicit legacy repair can read beyond the ordinary limit.
    const inspect = async () => {
      const config = validateDelivery(await json(configPath));
      assert(opt.by === config.team.integrationOwner, 'Only the integration owner may compact the journal');
      assert(await regular(statePath), 'Missing journal');
      const info = await stat(statePath);
      assert(info.nlink === 1 && info.size > MAX_JSON && info.size <= 2 * MAX_JSON, 'Expected one oversized journal within the recovery bound');
      const original = await readFile(statePath);
      assert(original.length === info.size, 'Journal changed during inspection');
      const state = JSON.parse(original);
      assert(original.equals(Buffer.from(JSON.stringify(state, null, 2) + '\n')), 'Expected exact legacy serialization');
      assert(state.schemaVersion === 1 && state.configHash === digest(config) && digest(state.configSnapshot) === state.configHash
        && TYPES.every(type => Object.hasOwn(state.records, type)) && Array.isArray(state.journal)
        && state.revision === state.journal.length && state.journal.every((event, index) => event.sequence === index + 1),
      'Journal configuration or history mismatch');
      const bytes = journalBytes(state), beforeHash = digest(original);
      const plan = { project, statePath, actor: opt.by, revision: state.revision, configHash: state.configHash,
        beforeHash, beforeBytes: original.length, afterHash: digest(bytes), afterBytes: bytes.length,
        backup: join(folder, 'journal-' + beforeHash + '.original') };
      return { plan: { ...plan, planDigest: digest(plan) }, original, bytes };
    };
    if (!opt.apply) return { ...(await inspect()).plan, applied: false };
    return locked(folder, async () => {
      const { plan, original, bytes } = await inspect();
      assert(opt['plan-digest'] === plan.planDigest, 'Review the current compaction plan');
      if (!await regular(plan.backup)) await writeFile(plan.backup, original, { flag: 'wx', mode: 0o400, flush: true });
      const backup = await lstat(plan.backup);
      assert(backup.isFile() && backup.nlink === 1 && backup.size === original.length && original.equals(await readFile(plan.backup)), 'Backup mismatch');
      assert((await inspect()).plan.planDigest === plan.planDigest, 'Compaction inputs changed');
      await atomicBytes(statePath, bytes);
      assert(bytes.equals(await raw(statePath)), 'Journal readback failed. Preserve original backup');
      return { ...plan, applied: true };
    });
  }
  const state = await json(statePath);
  assert(state?.schemaVersion === 1 && state.records && Array.isArray(state.journal), 'Missing or malformed private operating journal');
  if (['amend-config', 'rollback-config'].includes(opt.verb)) return configMutation(project, folder, statePath, state, opt);
  const config = validateDelivery(await json(configPath));
  if (opt.verb === 'validate') return { valid: true, configHash: digest(config), stateCurrent: state.configHash === digest(config) };
  if (['status', 'health', 'bootstrap'].includes(opt.verb)) {
    const view = await health(root, project, config, state);
    if (opt.verb === 'bootstrap') return { ...view, automaticDispatch: false, plannedRoles: config.team.roles.map(item => ({ role: item.id, domains: item.domains, model: item.model, continuing: item.continuing, nativeGoalRequired: item.nativeGoalRequired,
      existingAssignments: Object.values(state.records.assignment).filter(a => a.role === item.id && a.status === 'allocated').map(a => a.id),
      next: 'Reuse a verified existing owner or journal an authorized intent before the supported host action' })) };
    return view;
  }
  if (opt.verb === 'inbox') {
    assert(Object.keys(opt).every(k => ['project', 'verb', 'by', 'since'].includes(k)), 'Read-only inbox accepts project, by and since only');
    assert(state.configHash === digest(config), 'Reconcile changed configuration before routing');
    role(config, opt.by);
    return inbox(state, opt.by, Number(opt.since ?? 0));
  }
  if (opt.verb === 'show') return reference(state, opt.type, opt.id);
  if (opt.verb === 'history') return { revision: state.revision, events: state.journal.filter(event => (!opt.id || event.id === opt.id) && (!opt.type || event.type === opt.type)) };
  assert(['record', 'transition', 'complete'].includes(opt.verb), 'Unknown operating command');
  assert(state.configHash === digest(config), 'Project outcome configuration changed. Independently reconcile it before further operating mutations');
  role(config, opt.by);
  const input = opt.verb === 'complete' ? null : await json(opt.input);
  const preview = async current => {
    let record;
    if (opt.verb === 'complete') record = await complete(config, current, project, id(opt.id), opt.by);
    else {
      assert(TYPES.includes(opt.type), 'Unknown relationship type');
      if (opt.verb === 'record') assert(!current.records[opt.type][input.id], 'Relationship already exists');
      const previous = opt.verb === 'transition' ? reference(current, opt.type, opt.id) : null;
      record = await mutate(config, current, project, opt.type, input, opt.by, previous);
    }
    const type = opt.verb === 'complete' ? 'objective' : opt.type;
    const next = structuredClone(current); next.records[type][record.id] = record;
    assertNoCycle(next.records.objective, 'parent'); assertNoCycle(next.records.dependency, 'dependsOn'); assertNoCycle(next.records.request, 'replacement');
    next.revision++;
    next.journal.push({ sequence: next.revision, time: new Date().toISOString(), actor: opt.by, type, id: record.id, action: opt.verb, previous: current.records[type][record.id] ? digest(current.records[type][record.id]) : null, record });
    return { type, record, next, bytes: journalBytes(next) };
  };
  const proposed = await preview(state);
  if (!opt.apply) return { applied: false, revision: state.revision, type: proposed.type, record: proposed.record };
  return locked(folder, async () => {
    const current = await json(statePath); assert(current.revision === state.revision && digest(await json(configPath)) === state.configHash, 'Operating inputs changed. Reconcile before retry');
    const fresh = await preview(current);
    await atomicBytes(statePath, fresh.bytes);
    return { applied: true, revision: fresh.next.revision, type: fresh.type, record: fresh.record, journal: statePath };
  });
}
