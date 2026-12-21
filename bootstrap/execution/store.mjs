import { usable } from '../context/evidence/records.mjs';
import { loadRecord, storePath } from '../context/evidence/common.mjs';
import { basename } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { existsSync, mkdirSync, lstatSync, realpathSync, readFileSync, readdirSync,
  openSync, readSync, closeSync, fsyncSync, writeFileSync, linkSync, unlinkSync } from 'node:fs';
import { change, create, evaluate } from './graph.mjs';
import { refreshPrivateDashboard, schedulePrivateDashboard } from './persistent-dashboard.mjs';

export const digest = data => createHash('sha256').update(data).digest('hex');
export const home = () => join(homedir(), '.agent-os', 'executions');
const key = session => {
  if (typeof session !== 'string' || !session.trim()) throw new Error('Missing CODEX_THREAD_ID or --session');
  return digest(session);
};

function directory(path, make) {
  if (make && !existsSync(path)) mkdirSync(path, {mode: 0o700});
  if (!lstatSync(path).isDirectory()) throw new Error('Expected a private directory without links');
}

export function store(make = false) {
  const root = home();
  if (!make && !existsSync(root)) return null;
  for (const dir of [dirname(root), root]) directory(dir, make);
  for (let dir = root; ; dir = dirname(dir)) {
    if (existsSync(join(dir, '.git'))) throw new Error('Execution data must stay outside Git');
    if (dir === dirname(dir)) break;
  }
  return root;
}

// Publish a fully written generation once. Two writers cannot replace the same
// generation, and a killed writer leaves only an ignored temporary file.
export function publish(path, data) {
  const tmp = join(dirname(path), randomUUID() + '.tmp');
  const fd = openSync(tmp, 'wx', 0o600);
  try {
    try { writeFileSync(fd, data); fsyncSync(fd); } finally { closeSync(fd); }
    try { linkSync(tmp, path); } catch (error) {
      if (error.code === 'EEXIST') throw new Error('Concurrent update or existing target. Read back before retrying.');
      throw error;
    }
  } finally { unlinkSync(tmp); }
}

function latest(dir, sessionKey) {
  directory(dir, false);
  const files = readdirSync(dir).filter(name => /^[0-9]{12}\.json$/.test(name)).sort();
  if (!files.length) return null;
  const path = join(dir, files.at(-1));
  if (!lstatSync(path).isFile()) throw new Error('Invalid journal record');
  const row = JSON.parse(readFileSync(path, 'utf8'));
  if (row.version !== files.length || Number(files.at(-1).slice(0,12)) !== files.length ||
    key(row.session) !== sessionKey) throw new Error('Inconsistent journal sequence');
  return row;
}

export function read(session) {
  const name = key(session);
  const root = store();
  return root && existsSync(join(root, name)) ? latest(join(root, name), name) : null;
}

export function save(row, event) {
  const root = store(true);
  const dir = join(root, key(row.session));
  directory(dir, true);
  const version = row.version + 1;
  const next = { ...row, version, updated: new Date().toISOString(), event };
  // Preserve graph history for continuity and audit validation.
  delete next.result;
  publish(join(dir, String(version).padStart(12,'0') + '.json'), JSON.stringify(next));
  schedulePrivateDashboard(root);
  return next;
}

// Explicit requests revalidate evidence; later saves refresh only journal state.
export async function refreshDashboard() {
  return refreshPrivateDashboard(store(true), rows);
}

export function begin(session, input, previous) {
  if (previous && !previous.closed) throw new Error('Finish or explicitly cancel the current objective first');
  return save({ session, id: randomUUID(), version: previous?.version ?? 0, root: realpathSync('.'),
    state: create({...input, tier:input.consequential ? 'supervised' : input.tier ?? (input.tasks?.length > 1 ? 'managed' : 'tracked')}), total: 0, unchanged: 0, closed: null }, {type:'create'});
}

function fingerprint(path) {
  if (!lstatSync(path).isFile()) throw new Error('Evidence must be a regular file');
  const hash = createHash('sha256');
  const fd = openSync(path, 'r');
  try {
    const buf = Buffer.alloc(65536);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (!n) break;
      hash.update(buf.subarray(0,n));
    }
  } finally { closeSync(fd); }
  return hash.digest('hex');
}

export function evidence(root, paths) {
  if (!Array.isArray(paths) || !paths.length) throw new Error('Include material inputs and proof files');
  return paths.map(name => {
    const path = resolve(root, name);
    return { path, sha256: fingerprint(path) };
  });
}

export async function accepted(path, scope) {
  try {
    const root = await storePath(dirname(path));
    const receipt = await loadRecord(root,basename(path,'.json'));
    return receipt.kind === 'acceptance' && receipt.scope === scope &&
      (await usable(root, receipt)).state === 'reusable';
  } catch { return false; }
}

export async function reconcile(row) {
  let state = row.state;
  const hashes = new Map();
  for (const task of row.state.tasks) {
    if (task.status !== 'verified') continue;
    const stale = (task.gate && !await accepted(task.evidence.receipt,task.gate)) || task.evidence.files.some(({path, sha256}) => {
      if (!hashes.has(path)) {
        try { hashes.set(path, fingerprint(path)); } catch { hashes.set(path, null); }
      }
      return hashes.get(path) !== sha256;
    });
    if (stale && state.tasks.find(t => t.id === task.id).status === 'verified') {
      state = change(state, { type:'invalidate', id:task.id });
    }
  }
  return { ...row, state, result:evaluate(state) };
}

export async function rows() {
  const root = store();
  if (!root) return [];
  const active = readdirSync(root).filter(name => /^[a-f0-9]{64}$/.test(name))
    .map(name => latest(join(root, name), name)).filter(row => row && !row.closed)
    .sort((a,b) => b.updated.localeCompare(a.updated));
  const results = [];
  for (const row of active) results.push(await reconcile(row));
  return results;
}
