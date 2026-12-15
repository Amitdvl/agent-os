import { constants } from 'node:fs';
import { lstat, open, readdir, rename, unlink } from 'node:fs/promises';
import { randomUUID, createHash } from 'node:crypto';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { dashboard } from './dashboard.mjs';
import { evaluate } from './graph.mjs';

const pending = new Map();
const filename = 'dashboard.html';
const ownerFilename = '.dashboard-owner.json';
const lockFilename = '.dashboard.lock';
const lockAttempts = 200;
const lockDelayMs = 10;

// Missing files are expected before the user first requests the dashboard.
async function stat(path) {
  try { return await lstat(path); } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

// Reject links and additional hard links before reading or replacing private data.
function regular(info) {
  if (!info?.isFile() || info.nlink !== 1) throw new Error('Dashboard files must be regular files without links');
}

function same(a, b) {
  return a && b && a.dev === b.dev && a.ino === b.ino && a.size === b.size &&
    a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
}

// A descriptor and pathname readback detect replacements during inspection.
async function inspect(path) {
  const before = await stat(path);
  if (!before) return null;
  regular(before);
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const opened = await handle.stat();
    regular(opened);
    if (!same(before, opened)) throw new Error('Dashboard file changed during inspection');
    const data = await handle.readFile('utf8');
    if (!same(opened, await handle.stat()) || !same(opened, await stat(path))) {
      throw new Error('Dashboard file changed during inspection');
    }
    return { info: opened, data };
  } finally { await handle.close(); }
}

// Serialize cooperating processes; abandoned locks fail closed and need inspection.
async function lock(root) {
  const path = join(root, lockFilename);
  for (let attempt = 0; attempt < lockAttempts; attempt++) {
    try {
      const handle = await open(path, 'wx', 0o600);
      const identity = await handle.stat();
      return async () => {
        await handle.close();
        const current = await stat(path);
        if (!same(identity, current)) throw new Error('Dashboard lock changed; preserved the replacement');
        await unlink(path);
      };
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const existing = await stat(path);
      if (existing) regular(existing);
      await delay(lockDelayMs);
    }
  }
  throw new Error('Dashboard is busy or has an abandoned lock; inspect .dashboard.lock before retrying');
}

// publish() links a complete journal generation before unlinking its temporary
// name. Wait briefly for that second link to retire, never read through it.
async function generation(path) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const info = await stat(path);
    if (!info?.isFile() || info.nlink !== 2) break;
    await delay(10);
  }
  return inspect(path);
}

// Read the newest immutable generations under the dashboard lock, without hashing evidence.
async function snapshot(root) {
  const result = [];
  for (const name of (await readdir(root)).filter(name => /^[a-f0-9]{64}$/.test(name))) {
    const dir = join(root, name);
    if (!(await lstat(dir)).isDirectory()) throw new Error('Invalid execution directory');
    const files = (await readdir(dir)).filter(name => /^[0-9]{12}\.json$/.test(name)).sort();
    if (!files.length) continue;
    const record = await generation(join(dir, files.at(-1)));
    if (!record) throw new Error('Execution journal disappeared');
    const row = JSON.parse(record.data);
    if (row.version !== files.length || Number(files.at(-1).slice(0, 12)) !== files.length ||
      createHash('sha256').update(row.session).digest('hex') !== name) throw new Error('Inconsistent journal sequence');
    if (!row.closed) result.push({ ...row, result: evaluate(row.state) });
  }
  return result.sort((a, b) => b.updated.localeCompare(a.updated));
}

// Create a private ownership record only when no dashboard already occupies its target.
async function ownership(root, target) {
  const path = join(root, ownerFilename);
  let record = await inspect(path);
  if (!record) {
    if (await stat(target)) throw new Error('Existing dashboard has no ownership record; preserved it');
    const token = randomUUID();
    const handle = await open(path, 'wx', 0o600);
    try { await handle.writeFile(JSON.stringify({ schemaVersion: 1, token })); await handle.sync(); }
    finally { await handle.close(); }
    record = await inspect(path);
  }
  const owner = JSON.parse(record.data);
  if (owner.schemaVersion !== 1 || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(owner.token)) {
    throw new Error('Invalid dashboard ownership record');
  }
  return { record, path, prefix: `<!-- agent-os-execution-dashboard:${owner.token} -->\n` };
}

// Publish a complete page only after readback of the owned target and ownership record.
async function write(root, create, load) {
  const target = join(root, filename);
  if (!create && !await stat(target)) return null;
  const release = await lock(root);
  let tmp;
  try {
    if (!create && !await stat(target)) return null;
    const owner = await ownership(root, target);
    const before = await inspect(target);
    if (before && !before.data.startsWith(owner.prefix)) throw new Error('Foreign dashboard content preserved');
    const data = await (load ? load() : snapshot(root));
    tmp = join(root, '.dashboard-' + randomUUID() + '.tmp');
    const handle = await open(tmp, 'wx', 0o600);
    try { await handle.writeFile(owner.prefix + dashboard(data)); await handle.sync(); }
    finally { await handle.close(); }
    const current = await inspect(target);
    const currentOwner = await inspect(owner.path);
    if ((before ? !current || !same(before.info, current.info) || before.data !== current.data : current) ||
      !currentOwner || !same(owner.record.info, currentOwner.info) || owner.record.data !== currentOwner.data) {
      throw new Error('Dashboard ownership or target changed; preserved it');
    }
    // The lock protects cooperating writers. Portable rename has no pathname CAS:
    // a same-user replacement after this final check remains outside that guarantee.
    await rename(tmp, target);
    tmp = null;
    return { path: target, open: data.length };
  } finally {
    try {
      if (tmp) await unlink(tmp).catch(error => { if (error.code !== 'ENOENT') throw error; });
    } finally { await release(); }
  }
}

// Coalesce saves in one process while preserving a later save during an in-flight write.
function queue(root, create, load) {
  let work = pending.get(root);
  if (work) { work.dirty = true; work.create ||= create; work.load ||= load; return work.promise; }
  work = { dirty: true, create, load };
  work.promise = (async () => {
    let result;
    while (work.dirty) {
      work.dirty = false;
      result = await write(root, work.create, work.load);
    }
    return result;
  })().finally(() => { pending.delete(root); });
  pending.set(root, work);
  return work.promise;
}

export function refreshPrivateDashboard(root, load) {
  return queue(root, true, load);
}

// Dashboard failures never invalidate an already-published journal generation.
export function schedulePrivateDashboard(root) {
  queue(root, false).catch(error => process.emitWarning('Execution dashboard refresh failed: ' + error.message));
}
