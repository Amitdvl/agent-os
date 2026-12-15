import { open, readFile, realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { workerStatus } from '../../skills/orchestration/scripts/worker-status.mjs';

const exec = promisify(execFile);
export const views = ['file', 'lines', 'json', 'git', 'worker', 'project'];
const digest = value => createHash('sha256').update(value).digest('hex');
const bytes = value => Buffer.byteLength(JSON.stringify(value));
const maxResult = 16384;

function integer(value, fallback, max) {
  const n = value === undefined ? fallback : Number(value);
  if (!Number.isSafeInteger(n) || n < 0 || n > max) throw new Error('Invalid numeric range');
  return n;
}

async function inside(root, path) {
  if (typeof path !== 'string' || !path || isAbsolute(path) || path.includes(':') || path.includes('\0')) throw new Error('Use a relative project path');
  const canonical = await realpath(resolve(root, path));
  const rel = relative(root, canonical);
  if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) throw new Error('Path is outside the selected root');
  if (!(await stat(canonical)).isFile()) throw new Error('Select a regular file');
  return canonical;
}

const missing = Symbol('missing JSON field');
function pointer(obj, path, optional = false) {
  if (path === '') return obj;
  if (typeof path !== 'string' || !path.startsWith('/') || /~(?![01])/u.test(path)) throw new Error('Use a JSON Pointer');
  for (const key of path.slice(1).split('/').map(s => s.replaceAll('~1', '/').replaceAll('~0', '~'))) {
    if (obj === null || typeof obj !== 'object' || !Object.hasOwn(obj, key)) {
      if (optional) return missing;
      throw new Error('JSON pointer did not resolve');
    }
    obj = obj[key];
  }
  return obj;
}

async function pageFile(file, options) {
  const offset = integer(options.offset, 0, Number.MAX_SAFE_INTEGER);
  const limit = options.limit === undefined ? 4096 : Number(options.limit);
  const handle = await open(file, 'r');
  try {
    const { size, mtimeMs, ino, ctimeMs } = await handle.stat();
    const snapshot = digest(JSON.stringify([ino, size, mtimeMs, ctimeMs]));
    if (options.at !== undefined && options.at !== snapshot) throw new Error('File changed since the previous page');
    if (offset > size) throw new Error('Offset exceeds file size');
    if (!Number.isSafeInteger(limit) || limit < 4 || limit > 8192) {
      throw new RangeError('File limit must be an integer from 4 to 8192 bytes. Retry options: '
        + JSON.stringify({ path: options.path, offset, limit: 8192, at: snapshot }));
    }
    const buffer = Buffer.alloc(limit + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
    let end = Math.min(bytesRead, limit);
    if (bytesRead > limit) while (end && (buffer[end] & 0xc0) === 0x80) end--;
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer.subarray(0, end));
    if (text.includes('\0')) throw new Error('Select a UTF-8 text file');
    const endStat = await handle.stat();
    if (size !== endStat.size || ctimeMs !== endStat.ctimeMs || mtimeMs !== endStat.mtimeMs) throw new Error('File changed during read');
    return { size, snapshot, offset, next: offset + end < size ? offset + end : null, text };
  } finally { await handle.close(); }
}

async function lineRange(file, options) {
  const from = integer(options.from, 1, Number.MAX_SAFE_INTEGER);
  const limit = integer(options.limit, 40, 200);
  if (!from || !limit) throw new Error('Line numbers and limits start at one');
  const handle = await open(file, 'r');
  try {
    const start = await handle.stat();
    const snapshot = digest(JSON.stringify([start.ino, start.size, start.mtimeMs, start.ctimeMs]));
    if (options.at !== undefined && options.at !== snapshot) throw new Error('File changed since the previous page');
    let line = 1, position = 0, collected = 0, firstByte = null;
    const parts = [];
    outer: for await (const chunk of handle.createReadStream({ autoClose: false })) {
      let i = 0;
      while (i < chunk.length) {
        if (line >= from + limit) break outer;
        const newline = chunk.indexOf(10, i);
        const end = newline === -1 ? chunk.length : newline + 1;
        if (line >= from) {
          firstByte ??= position;
          collected += end - i;
          if (collected > 8192) throw new Error('Line projection exceeds 8 KiB. Use the file view starting at byte ' + firstByte);
          parts.push(chunk.subarray(i, end));
        }
        position += end - i;
        i = end;
        if (newline !== -1) line++;
      }
    }
    if (firstByte === null && (from > line || (from > 1 && line === from))) throw new Error('Requested line is past end of file');
    const endStat = await handle.stat();
    if (start.size !== endStat.size || start.mtimeMs !== endStat.mtimeMs || start.ctimeMs !== endStat.ctimeMs) throw new Error('File changed during read');
    const text = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true}).decode(Buffer.concat(parts));
    if (text.includes('\0')) throw new Error('Select a UTF-8 text file');
    return { snapshot, from, firstByte, next: position < start.size ? line : null, text };
  } finally { await handle.close(); }
}

function projectJson(value, options) {
  const items = pointer(value, options.pointer ?? '');
  if (options.key !== undefined || options.id !== undefined) {
    if (typeof options.key !== 'string' || typeof options.id !== 'string' || !Array.isArray(items)) throw new Error('Exact row lookup needs an array, --key pointer and --id JSON scalar');
    const id = JSON.parse(options.id);
    if (id !== null && typeof id === 'object') throw new Error('Row ID must be scalar');
    const matches = items.filter(row => pointer(row, options.key, true) === id);
    if (matches.length !== 1) throw new Error('Expected one matching row, found ' + matches.length);
    return selectFields(matches[0], options.fields);
  }
  return selectFields(items, options.fields);
}

function selectFields(value, fields) {
  if (fields === undefined) return value;
  if (!Array.isArray(fields) || fields.length < 1 || fields.length > 32 || !fields.every(s => typeof s === 'string')) throw new Error('Select 1 to 32 field pointers');
  return Object.fromEntries(fields.map(key => [key, pointer(value, key)]));
}

async function git(root, args) {
  return exec('git', ['--no-optional-locks', '--literal-pathspecs', '-c', 'core.fsmonitor=false', '-C', root, ...args], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, windowsHide: true });
}

async function gitView(root, options) {
  const path = options.path ?? '.';
  const scope = relative(root, resolve(root, path));
  if (isAbsolute(path) || path.includes(':') || scope === '..' || scope.startsWith('..' + sep) || isAbsolute(scope)) throw new Error('Use a repository-relative path');
  const mode = options.mode ?? 'status';
  let args;
  if (mode === 'files') args = ['ls-files', '-z'];
  else if (mode === 'status') args = ['status', '--porcelain=v1', '--no-renames', '--untracked-files=all', '--ignore-submodules=all', '-z'];
  else if (mode === 'changes') {
    if (options.base && !/^[a-fA-F0-9]{7,64}$/.test(options.base)) throw new Error('Use an exact base commit');
    args = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--ignore-submodules=all', '--numstat', '-z', options.base ?? 'HEAD'];
  } else throw new Error('Unknown Git view');
  if (options.base && mode !== 'changes') throw new Error('--base requires changes');
  const {stdout: raw, stderr} = await git(root, [...args, '--', path]);
  const snapshot = digest(raw);
  if (options.at !== undefined && options.at !== snapshot) throw new Error('Git result changed since the previous page');
  const rows = raw ? raw.split('\0').slice(0, -1) : [];
  const offset = integer(options.offset, 0, rows.length);
  const limit = integer(options.limit, 24, 100);
  if (!limit) throw new Error('Limit must be positive');
  const page = rows.slice(offset, offset + limit);
  return { mode, path, base: mode === 'changes' ? options.base ?? 'HEAD' : undefined, exitCode: 0, ...(stderr ? { diagnostic: stderr.slice(0, 500), diagnosticCharsOmitted: Math.max(0, stderr.length - 500) } : {}), total: rows.length, offset, rows: page, next: offset + page.length < rows.length ? offset + page.length : null, digest: snapshot };
}

export async function projectLocation(cwd) {
  try {
    const { stdout } = await git(cwd, ['rev-parse', '--show-toplevel']);
    const root = await realpath(stdout.trimEnd());
    const subdir = relative(root, await realpath(cwd));
    if (isAbsolute(subdir) || subdir === '..' || subdir.startsWith('..' + sep)) throw new Error('Git reports a root outside this worktree');
    return { root, ...(subdir ? { path: subdir } : {}) };
  } catch (error) {
    if (error.code === 'ENOENT' || (error.code === 128 && /not a git repository/i.test(error.stderr))) return { root: cwd };
    throw error;
  }
}

async function project(root, options) {
  const known = ['AGENTS.md', 'CLAUDE.md', '.agent-context.json', 'package.json', 'pyproject.toml', 'Cargo.toml', 'go.mod', 'Makefile', 'README.md'];
  const dirs = [''];
  if (options.path) {
    if (typeof options.path !== 'string' || isAbsolute(options.path) || options.path.includes(':')) throw new Error('Select a project-relative directory');
    const subdir = await realpath(resolve(root, options.path));
    const rel = relative(root, subdir);
    if (isAbsolute(rel) || rel === '..' || rel.startsWith('..' + sep) || !(await stat(subdir)).isDirectory()) throw new Error('Select a directory inside this project');
    for (const part of rel.split(sep).filter(Boolean)) dirs.push(join(dirs.at(-1), part));
  }
  const routes = [];
  for (const dir of dirs) {
    for (const name of known) {
      const path = join(dir, name).split(sep).join('/');
      try { await inside(root, path); routes.push(path); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
  const manifest = routes.filter(path => path.split('/').at(-1) === '.agent-context.json').at(-1);
  if (!manifest) {
    if (options.route !== undefined) throw new Error('Project has no declared route adapter');
    return { routes };
  }
  const adapter = await inside(root, manifest);
  if ((await stat(adapter)).size > 1024 * 1024) throw new Error('Project route adapter exceeds 1 MiB');
  const spec = JSON.parse((await readFile(adapter, 'utf8')).replace(/^\uFEFF/u, ''));
  if (spec.version !== 1 || !spec.routes || typeof spec.routes !== 'object' || Array.isArray(spec.routes)) throw new Error('Unsupported project route adapter');
  const names = Object.keys(spec.routes).sort();
  if (options.route === undefined) return { routes, workflows: names };
  if (!Object.hasOwn(spec.routes, options.route)) throw new Error('Unknown project route');
  const workflow = spec.routes[options.route];
  if (!workflow || typeof workflow !== 'object' || Array.isArray(workflow) || Object.keys(workflow).some(k => !['instructions','inputs','commands','rules'].includes(k))) throw new Error('Invalid project route');
  for (const values of Object.values(workflow)) {
    if (!Array.isArray(values) || values.some(s => typeof s !== 'string' || !s.trim())) throw new Error('Route values must be arrays of text');
  }
  return { source: manifest, route: options.route, workflow };
}

const allowed = { file: ['path','offset','limit','at'], lines: ['path','from','limit','at'], json: ['path','pointer','key','id','fields'], git: ['path','mode','offset','limit','base','at'], worker: ['path','after','threadId','turnId','failureOffset','at'], project: ['route','path'] };
export async function query(root, view, options = {}) {
  if (!views.includes(view)) throw new Error('Unknown view');
  if (options === null || typeof options !== 'object' || Array.isArray(options) || Object.keys(options).some(key => !allowed[view].includes(key))) throw new Error('Unknown option for ' + view);
  root = await realpath(root);
  let data;
  if (view === 'git') data = await gitView(root, options);
  else if (view === 'project') data = await project(root, options);
  else {
    const file = await inside(root, options.path);
    if (view === 'file') data = await pageFile(file, options);
    else if (view === 'lines') data = await lineRange(file, options);
    else {
      if ((await stat(file)).size > 64 * 1024 * 1024) throw new Error('Source exceeds local JSON parser capacity. Use the source query interface.');
      const raw = await readFile(file, 'utf8');
      const value = JSON.parse(raw.replace(/^\uFEFF/u, ''));
      if (view === 'json') data = { value: projectJson(value, options), sha256: digest(raw) };
      else {
        // Polling suppresses unchanged data. Paging needs that same data to select the next failure.
        if (options.after !== undefined && (options.failureOffset !== undefined || options.at !== undefined)) {
          throw new Error('Use --after for polling separately from failure paging and --at');
        }
        const cursor = digest(raw);
        if (options.at !== undefined && options.at !== cursor) throw new Error('Worker snapshot changed. Restart at failure offset zero.');
        const status = workerStatus(value, { expectedThreadId: options.threadId, expectedTurnId: options.turnId, failureOffset: options.failureOffset });
        data = options.after === cursor ? { cursor, changed: false } : { cursor, changed: true, status };
      }
    }
  }
  const result = { view, ...(options.path ? { source: options.path } : {}), ...data };
  if (bytes(result) > maxResult) throw new Error('Projection exceeds 16 KiB. Narrow the fields, range or limit; the complete source remains available.');
  return result;
}
