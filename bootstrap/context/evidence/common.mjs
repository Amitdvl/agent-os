import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, readdir, realpath } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { delimiter, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';

export const VERSION = 1;
export const hash = value => createHash('sha256').update(value).digest('hex');
export const fail = message => { throw new Error(message); };
export function evidenceOutput(value) {
  const text = JSON.stringify(value);
  const bytes = Buffer.byteLength(text);
  if (bytes < 16384) return text;
  // A single case name, exception, or quoted line can exceed a sample-count
  // bound. Preserve exact content in the receipt and identify its excerpt.
  const abbreviate = (key, item) => typeof item === 'string' && Buffer.byteLength(item) > 512
    ? { excerpt: item.slice(0, 160), utf8Bytes: Buffer.byteLength(item), sha256: hash(item) } : item;
  const projection = { originalBytes: bytes, reduced: true, lookup: 'Inspect the private receipt by ID or read the original evidence path.' };
  const reduced = JSON.stringify({ ...value, projection }, abbreviate);
  if (Buffer.byteLength(reduced) < 16384) return reduced;
  const { id, kind, state, success, counts, primaryFailure, error, code, evidence, result } = value;
  return JSON.stringify({ id, kind, state, success, counts, primaryFailure, error, code, evidence,
    exitCode: result?.exitCode, signal: result?.signal, timedOut: result?.timedOut, projection }, abbreviate);
}
export const emit = value => process.stdout.write(evidenceOutput(value) + '\n');
export const within = (root, path) => { const rel = relative(root, path); return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`)); };

export function parse(argv, allowed, repeat = []) {
  const result = { rest: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') { result.rest = argv.slice(i + 1); break; }
    if (!arg.startsWith('--') || !allowed.includes(arg.slice(2))) fail(`Unknown argument: ${arg}`);
    const key = arg.slice(2);
    const value = key === 'json' || key === 'execute' ? true : argv[++i];
    if (value === undefined || (typeof value === 'string' && value.startsWith('--'))) fail(`Missing value for --${key}`);
    if (repeat.includes(key)) (result[key] ??= []).push(value);
    else { if (key in result) fail(`Duplicate --${key}`); result[key] = value; }
  }
  return result;
}

export function required(value, label) {
  if (typeof value !== 'string' || !value.trim()) fail(`${label} must be a nonempty string`);
  return value;
}

export function integer(value, fallback, min, max, label) {
  if (value === undefined) return fallback;
  if (!/^\d+$/.test(String(value)) || Number(value) < min || Number(value) > max) fail(`${label} must be ${min}..${max}`);
  return Number(value);
}

function git(cwd, argv) {
  const r = spawnSync('git', ['-C', cwd, ...argv], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, windowsHide: true, env: { ...process.env, LC_ALL: 'C' } });
  if (r.error || r.status !== 0) return { error: r.error?.code ?? `exit:${r.status}`, diagnostic: String(r.stderr ?? '').trim().slice(0, 500) };
  return { value: r.stdout };
}

export async function canonical(path) {
  const full = resolve(path);
  try { return await realpath(full); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const parent = dirname(full);
    if (parent === full) throw error;
    return join(await canonical(parent), full.slice(parent.length + (parent.endsWith(sep) ? 0 : 1)));
  }
}

export async function storePath(path) {
  required(path, '--store');
  const root = await canonical(path);
  if (dirname(root) === root || [await canonical(homedir()), await canonical(tmpdir())].includes(root)) fail('Select a dedicated private store, not filesystem root, home or system temp root');
  // Evidence can contain raw private output and argv. Never put it in any Git tree.
  let existing = root;
  while (true) {
    try { await lstat(existing); break; }
    catch (error) { if (error.code !== 'ENOENT' || dirname(existing) === existing) throw error; existing = dirname(existing); }
  }
  const probe = git(existing, ['rev-parse', '--show-toplevel']);
  if (probe.value && within(await realpath(probe.value.trim()), root)) fail('Evidence store must be outside a Git checkout');
  if (!probe.value && !(probe.error === 'exit:128' && /not a git repository/i.test(probe.diagnostic))) fail(`Cannot verify evidence-store privacy: Git ${probe.error}: ${probe.diagnostic}`);
  await mkdir(root, { recursive: true, mode: 0o700 });
  const stat = await lstat(root);
  if (!stat.isDirectory()) fail('Evidence store must be a directory');
  if (process.platform !== 'win32' && (stat.mode & 0o077)) fail('Existing evidence store is not private (group/other permissions); select a private directory. The runner never changes existing directory permissions');
  return root;
}

export async function readJson(path) {
  const value = JSON.parse(await readFile(path, 'utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`Expected JSON object: ${path}`);
  return value;
}

export async function durableJson(path, value) {
  const handle = await open(path, 'wx', 0o600);
  try { await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`); await handle.sync(); }
  finally { await handle.close(); }
}

export function newRecord(kind, scope) {
  return { schemaVersion: VERSION, id: `${kind}-${randomUUID()}`, kind, scope: required(scope, 'scope'), createdAt: new Date().toISOString() };
}

export async function saveRecord(store, record) {
  const payload = JSON.stringify(record);
  await durableJson(join(store, `${record.id}.json`), { ...record, integrity: hash(payload) });
  return record;
}

export async function loadRecord(store, id) {
  if (!/^[a-z]+-[0-9a-f-]{36}$/.test(required(id, '--id'))) fail('Invalid receipt ID');
  const value = await readJson(join(store, `${id}.json`));
  const { integrity, ...record } = value;
  if (record.id !== id || record.schemaVersion !== VERSION || hash(JSON.stringify(record)) !== integrity) fail('Receipt integrity/schema check failed');
  return record;
}

// Hash complete explicitly selected trees, including names and missing paths.
// Symlinks and excessive trees fail closed rather than yielding false negatives.
export async function snapshot(paths, { maxFiles = 10000, maxBytes = 64 * 1024 * 1024, collect = false } = {}) {
  const entries = [], files = [];
  let bytes = 0, count = 0;
  async function visit(path) {
    let stat;
    try { stat = await lstat(path); }
    catch (error) { if (error.code === 'ENOENT') { entries.push({ path, type: 'missing' }); return; } throw error; }
    if (stat.isSymbolicLink()) fail(`Symlink dependency is unsupported: ${path}`);
    if (stat.isDirectory()) {
      entries.push({ path, type: 'directory' });
      for (const name of (await readdir(path)).sort()) await visit(join(path, name));
    } else if (stat.isFile()) {
      if (++count > maxFiles || bytes + stat.size > maxBytes) fail('Dependency/search scope exceeds max-files or max-bytes; narrow the scope or raise the explicit bound');
      const buffer = await readFile(path);
      bytes += buffer.length;
      if (bytes > maxBytes) fail('Dependency/search scope exceeds max-bytes');
      entries.push({ path, type: 'file', bytes: buffer.length, sha256: hash(buffer) });
      if (collect) files.push({ path, buffer });
    } else fail(`Unsupported dependency type: ${path}`);
  }
  const roots = [...new Set(paths.map(path => resolve(path)))].sort();
  if (roots.length === 0) fail('At least one explicit dependency/path is required');
  for (const path of roots) await visit(path);
  return { roots, entries, digest: hash(JSON.stringify(entries)), fileCount: count, bytes, ...(collect ? { files } : {}) };
}

export async function executableIdentity(command, cwd) {
  const direct = isAbsolute(command) || command.includes('/') || command.includes('\\');
  const directories = direct ? [''] : process.platform === 'win32' ? [cwd, ...(process.env.PATH ?? '').split(delimiter)] : (process.env.PATH ?? '').split(delimiter);
  const suffixes = process.platform === 'win32' && !extname(command) ? ['.com', '.exe'] : [''];
  for (const directory of directories) {
    for (const suffix of suffixes) {
      const candidate = direct ? resolve(cwd, `${command}${suffix}`) : resolve(directory || cwd, `${command}${suffix}`);
      let stat;
      try { stat = await lstat(candidate); } catch (error) { if (['ENOENT', 'ENOTDIR'].includes(error.code)) continue; throw error; }
      const resolved = await realpath(candidate);
      const launchedStat = await lstat(resolved);
      if (!launchedStat.isFile()) continue;
      const digest = createHash('sha256');
      try { for await (const chunk of createReadStream(resolved)) digest.update(chunk); }
      catch (error) { if (['EISDIR', 'EACCES'].includes(error.code)) continue; throw error; }
      if (stat.isDirectory()) continue;
      return { available: true, requested: command, selectedPath: candidate, resolved, bytes: launchedStat.size, sha256: digest.digest('hex') };
    }
  }
  return { available: false, requested: command, reason: 'Executable could not be resolved; spawn result remains authoritative' };
}

export async function identity(cwd, argv, inputs) {
  const repo = git(cwd, ['rev-parse', '--show-toplevel']);
  let source;
  if (repo.value) {
    const root = await realpath(repo.value.trim());
    const head = git(root, ['rev-parse', '--verify', '--quiet', 'HEAD']);
    let tree = null;
    if (head.value) {
      tree = git(root, ['rev-parse', '--verify', head.value.trim() + '^{tree}']).value?.trim();
      if (!tree) fail('Cannot resolve the captured Git tree');
    } else {
      const branch = git(root, ['symbolic-ref', '--quiet', 'HEAD']).value?.trim();
      if (head.error !== 'exit:1' || !branch?.startsWith('refs/heads/') || git(root, ['show-ref', '--verify', '--quiet', branch]).error !== 'exit:1') fail('Cannot verify the initial Git branch state');
    }
    const status = git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
    const index = git(root, ['ls-files', '--stage', '-z']);
    const diff = git(root, ['diff', '--binary', '--no-ext-diff', '--no-textconv']);
    const untracked = git(root, ['ls-files', '--others', '--exclude-standard', '-z']);
    if ([index, status, diff, untracked].some(item => !('value' in item))) fail('Cannot determine complete Git source identity');
    const paths = untracked.value.split('\0').filter(Boolean).map(path => resolve(root, path));
    const extra = paths.length ? (await snapshot(paths)).digest : hash('');
    source = { root, head: head.value?.trim() ?? null, tree, unborn: !head.value, dirty: Boolean(status.value), status: status.value.split('\0').filter(Boolean), dirtyDigest: hash(`${status.value}\0${index.value}\0${diff.value}\0${extra}`) };
  } else source = { available: false, error: repo.error, diagnostic: repo.diagnostic };
  return { cwd, argv, executable: await executableIdentity(argv[0], cwd), runtime: { node: process.version, executable: process.execPath, platform: process.platform, arch: process.arch }, source, inputs: await snapshot(inputs) };
}

export async function freshness(record) {
  if (!record.dependencies?.roots?.length) return { state: 'needs-reconciliation', reason: 'No declared relevant dependencies' };
  if (record.kind === 'capture' && (record.identity.runtime.node !== process.version || record.identity.runtime.executable !== process.execPath || record.identity.runtime.platform !== process.platform || record.identity.runtime.arch !== process.arch)) return { state: 'historical', reason: 'Capture runtime changed' };
  try {
    if (record.kind === 'capture') {
      const executable = await executableIdentity(record.identity.argv[0], record.identity.cwd);
      if (!executable.available || JSON.stringify(executable) !== JSON.stringify(record.identity.executable)) return { state: 'historical', reason: 'Launched executable identity changed or is unavailable' };
    }
    const current = await snapshot(record.dependencies.roots);
    const changed = current.digest !== record.dependencies.digest;
    return { state: changed ? 'historical' : 'reusable', reason: changed ? 'Relevant dependencies changed' : 'Declared relevant dependencies are unchanged', currentDigest: current.digest };
  } catch (error) { return { state: 'needs-reconciliation', reason: error.message }; }
}

export async function verifyCapture(store, receipt) {
  if (receipt.kind !== 'capture' || receipt.status !== 'finished') fail(`Gate ${receipt.id} is not a finished capture`);
  for (const stream of ['stdout', 'stderr']) {
    const digest = createHash('sha256');
    for await (const chunk of createReadStream(join(store, `${receipt.id}.${stream}.log`))) digest.update(chunk);
    if (digest.digest('hex') !== receipt.logs[stream].sha256) fail(`Log integrity check failed: ${stream}`);
  }
}
