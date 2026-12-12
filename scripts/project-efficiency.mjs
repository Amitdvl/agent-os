import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import { delimiter, dirname, join, resolve } from 'node:path';
import { parseArgs, promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { projectLocation, query } from '../bootstrap/context/query.mjs';

const execute = promisify(execFile);
const hash = value => createHash('sha256').update(value).digest('hex');
async function run(executable, args, cwd, env = process.env) {
  return execute(executable, args, { cwd, env, encoding: 'utf8', windowsHide: true, timeout: 30_000, maxBuffer: 1024 * 1024 });
}
const git = (root, args) => run('git', ['--no-optional-locks', '--literal-pathspecs', '-c', 'core.fsmonitor=false', '-C', root, ...args], root);
async function optionalGit(root, args) {
  try { return (await git(root, args)).stdout.trimEnd(); }
  catch (error) { if (error.code === 1 || error.code === 128) return null; throw error; }
}
async function jsonFile(path) {
  try {
    if ((await stat(path)).size > 1024 * 1024) throw new Error('Project manifest exceeds 1 MiB');
    return JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/u, ''));
  } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}
async function exists(path) {
  try { return (await stat(path)).isFile(); } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

// Conservative engine support without importing a project's dependencies.
// Unsupported syntax stays unknown; it never authorizes preflight execution.
export function matchesEngine(version, range) {
  const parsed = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!parsed || typeof range !== 'string') return null;
  const current = parsed.slice(1).map(Number);
  const compare = other => current[0] - other[0] || current[1] - other[1] || current[2] - other[2];
  const alternatives = range.split('||').map(part => {
    const terms = part.trim().replace(/(>=|<=|>|<|=|\^|~)\s+/gu, '$1').split(/\s+/u);
    return terms.map(term => {
      if (term === '*' || /^x$/iu.test(term)) return true;
      const match = /^(>=|<=|>|<|=|\^|~)?(\d+)(?:\.(\d+|x|\*))?(?:\.(\d+|x|\*))?$/iu.exec(term);
      if (!match) return null;
      const [, op = '=', major, minor, patch] = match;
      const full = /^\d+$/u.test(minor ?? '') && /^\d+$/u.test(patch ?? '');
      const minorNumber = /^\d+$/u.test(minor ?? '');
      const patchNumber = /^\d+$/u.test(patch ?? '');
      if (!minorNumber && patchNumber) return null;
      const value = [Number(major), minorNumber ? Number(minor) : 0, patchNumber ? Number(patch) : 0];
      if (op === '=' && !full) return current[0] === value[0] && (!/^\d+$/u.test(minor ?? '') || current[1] === value[1]);
      if (!full && ['^', '~'].includes(op)) return null;
      // npm comparator ranges permit omitted minor/patch components.
      if (!full && (op === '>' || op === '<=')) {
        if (minorNumber) value[1]++; else value[0]++;
        return op === '>' ? compare(value) >= 0 : compare(value) < 0;
      }
      const delta = compare(value);
      if (op === '>=') return delta >= 0;
      if (op === '>') return delta > 0;
      if (op === '<=') return delta <= 0;
      if (op === '<') return delta < 0;
      if (op === '^') return delta >= 0 && (value[0] ? current[0] === value[0] : value[1] ? current[0] === 0 && current[1] === value[1] : current[0] === 0 && current[1] === 0 && current[2] === value[2]);
      if (op === '~') return delta >= 0 && current[0] === value[0] && current[1] === value[1];
      return delta === 0;
    });
  });
  if (alternatives.some(terms => terms.every(term => term === true))) return true;
  return alternatives.some(terms => terms.includes(null)) ? null : false;
}

function boundedPage(rows, offset, limit, snapshot) {
  const page = rows.slice(offset, offset + limit);
  return { total: rows.length, offset, rows: page, next: offset + page.length < rows.length ? offset + page.length : null, snapshot };
}
async function state(root, { offset, limit, base }) {
  const head = await optionalGit(root, ['rev-parse', '--verify', 'HEAD']);
  const branch = await optionalGit(root, ['symbolic-ref', '--short', '-q', 'HEAD']);
  const status = await git(root, ['status', '--porcelain=v1', '--no-renames', '--untracked-files=all', '--ignore-submodules=all', '-z']);
  const dirty = status.stdout.split('\0').filter(Boolean);
  const deltaBase = base ?? head;
  const delta = deltaBase ? (await git(root, ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--ignore-submodules=all', '--numstat', '-z', deltaBase, '--', '.'])).stdout.split('\0').filter(Boolean) : [];
  const snapshot = hash(JSON.stringify([root, head, branch, dirty, deltaBase, delta]));
  return { root, head, branch, dirty: boundedPage(dirty, offset, limit, snapshot), delta: { base: deltaBase, ...boundedPage(delta, offset, limit, snapshot) } };
}
async function checkout(root) {
  const raw = (await git(root, ['worktree', 'list', '--porcelain', '-z'])).stdout;
  const worktrees = raw.split('\0\0').filter(Boolean).map(block => Object.fromEntries(block.split('\0').filter(Boolean).map(line => {
    const split = line.indexOf(' '); return split < 0 ? [line, true] : [line.slice(0, split), line.slice(split + 1)];
  })));
  const remoteHead = await optionalGit(root, ['symbolic-ref', '-q', 'refs/remotes/origin/HEAD']);
  let branch = remoteHead?.replace(/^refs\/remotes\/origin\//u, '');
  if (!branch) {
    for (const candidate of ['main', 'master']) {
      if (await optionalGit(root, ['show-ref', '--verify', '--hash', `refs/heads/${candidate}`])) { branch = candidate; break; }
    }
  }
  const main = branch ? worktrees.find(row => row.branch === `refs/heads/${branch}`) : undefined;
  return { branch: branch ?? null, head: branch ? await optionalGit(root, ['rev-parse', '--verify', `refs/heads/${branch}`]) : null, root: main?.worktree ?? null,
    primaryRoot: worktrees[0]?.worktree ?? null, worktreeCount: worktrees.length, selection: remoteHead ? 'local-origin-HEAD' : branch ? 'local-main-or-master' : 'unknown' };
}

export async function inspectProject(options = {}) {
  const selected = await realpath(resolve(options.root ?? process.cwd()));
  const location = await projectLocation(selected);
  const root = location.root;
  const offset = Number(options.offset ?? 0), limit = Number(options.limit ?? 12);
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 50) throw new Error('Use --offset >=0 and --limit 1..50');
  if (options.base && !/^[a-f\d]{7,64}$/iu.test(options.base)) throw new Error('--base requires an exact commit hash');
  const discovery = await query(root, 'project', location.path ? { path: location.path } : {});
  const verification = discovery.workflows?.includes('verification') ? await query(root, 'project', { ...(location.path ? { path: location.path } : {}), route: 'verification' }) : null;
  const packagePath = discovery.routes.filter(path => path.split('/').at(-1) === 'package.json').at(-1);
  const pkg = packagePath ? await jsonFile(join(root, packagePath)) : null;
  const runtimeExecutable = options.node ?? process.execPath;
  const probe = ['-p', 'JSON.stringify({version:process.version,executable:process.execPath,platform:process.platform,arch:process.arch})'];
  let observed;
  try {
    observed = JSON.parse((await run(runtimeExecutable, probe, selected)).stdout);
  } catch (error) {
    error.runtimeProbe = { executable: runtimeExecutable, cwd: selected, argv: probe,
      exitCode: Number.isInteger(error.code) && error.code > 0 ? error.code : 1,
      stdout: error.stdout ?? '', stderr: error.stderr ?? '' };
    throw error;
  }
  const runtime = { ...observed, engine: pkg?.engines?.node ?? null, compatible: pkg?.engines?.node ? matchesEngine(observed.version, pkg.engines.node) : null };
  const manifests = [];
  for (const name of ['build.gradle', 'build.gradle.kts', 'settings.gradle', 'settings.gradle.kts', 'gradlew', 'gradlew.bat']) {
    if (await exists(join(root, name))) manifests.push(name);
  }
  const scripts = Object.fromEntries(Object.entries(pkg?.scripts ?? {}).filter(([name]) => /^(?:verify|test|check|lint|typecheck|build|coverage|audit)(?::|$)/u.test(name)));
  const isGit = (await optionalGit(root, ['rev-parse', '--is-inside-work-tree'])) === 'true';
  const current = isGit ? await state(root, { offset, limit, base: options.base }) : null;
  const main = isGit ? await checkout(root) : null;
  const mainState = main?.root && await realpath(main.root) !== root ? await state(await realpath(main.root), { offset, limit }) : null;
  const snapshot = hash(JSON.stringify([current?.dirty.snapshot, main, mainState?.dirty.snapshot]));
  if (options.at && snapshot !== options.at) throw new Error('Project state changed since the previous page; restart without --at');
  const result = { kind: 'project-efficiency', selected, root, discovery, manifests, package: pkg ? { path: packagePath, name: pkg.name, packageManager: pkg.packageManager, scripts } : null,
    runtime, current, main: main ? { ...main, ...(mainState ? { state: mainState } : {}) } : null, snapshot,
    verification: verification ? { ...verification, execution: 'discovery-only; use the existing project commands and acceptance rules' } : { execution: 'no declared verification route; read project instructions and CI before selecting checks', candidates: manifests.includes('gradlew') ? ['./gradlew tasks', './gradlew test', './gradlew simulateJava (only if declared by this robot project)'] : [] },
    reuse: 'Use the existing verification route to inspect and qualify receipts against current source, runtime, environment and material inputs. This report is not verification evidence. Dirty/delta pages contain filenames and line counts only; untracked contents, ignored files and submodule internals are not hashed.' };
  if (options.preflight) {
    // Deliberately one allowlisted read-only project preflight, never route text,
    // npm lifecycle scripts, full gates, generic scripts or shell commands.
    const approved = pkg?.name === 'mikmak-preservation-boundary' && pkg?.scripts?.verify === 'node tools/verification-run.mjs'
      && verification?.workflow.commands?.includes('npm run verify -- --preflight --profile portable');
    if (!approved) throw new Error('No supported portable preflight declared for this project; inspect its verification route');
    if (runtime.compatible !== true) throw new Error(`Selected Node ${runtime.version} does not establish the required engine ${runtime.engine}; select a compatible --node`);
    const projectRoot = dirname(join(root, packagePath));
    const npmCandidates = options.npm ? [resolve(options.npm)] : [join(dirname(observed.executable), 'node_modules/npm/bin/npm-cli.js'), join(dirname(observed.executable), '../lib/node_modules/npm/bin/npm-cli.js'), join(dirname(observed.executable), 'npm')];
    let npm;
    for (const candidate of npmCandidates) if (await exists(candidate)) { npm = await realpath(candidate); break; }
    if (!npm) throw new Error('Selected Node has no discoverable npm CLI; provide --npm <npm-cli.js>');
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (key.toLowerCase() === 'path' || key.toLowerCase() === 'npm_execpath') delete env[key];
    const inheritedPath = Object.entries(process.env).find(([key]) => key.toLowerCase() === 'path')?.[1] ?? '';
    env.PATH = [dirname(observed.executable), inheritedPath].filter(Boolean).join(delimiter);
    env.npm_execpath = npm;
    const argv = ['tools/verification-run.mjs', '--preflight', '--profile', 'portable'];
    try {
      const child = await run(observed.executable, argv, projectRoot, env);
      result.preflight = { executable: observed.executable, argv, cwd: projectRoot, exitCode: 0, output: JSON.parse(child.stdout), ...(child.stderr ? { stderr: child.stderr } : {}) };
    } catch (error) {
      error.preflight = { executable: observed.executable, argv, cwd: projectRoot, exitCode: Number.isInteger(error.code) ? error.code : 1, stdout: error.stdout ?? '', stderr: error.stderr ?? '' };
      throw error;
    }
  }
  return result;
}

export async function main(args = process.argv.slice(2)) {
  try {
    const { values } = parseArgs({ args, options: Object.fromEntries(['root', 'node', 'npm', 'base', 'offset', 'limit', 'at', 'preflight', 'help'].map(name => [name, { type: ['preflight', 'help'].includes(name) ? 'boolean' : 'string' }])) });
    if (values.help) {
      process.stdout.write('node scripts/project-efficiency.mjs [--root DIR] [--node EXECUTABLE] [--preflight [--npm NPM_CLI]] [--base COMMIT] [--offset N --limit 1..50] [--at SNAPSHOT]\nRead-only discovery by default. --preflight runs only the declared MikMak portable prerequisite probe; no verification gate or receipt reuse is performed.\n');
      return 0;
    }
    if (values.npm && !values.preflight) throw new Error('--npm requires --preflight');
    process.stdout.write(JSON.stringify(await inspectProject(values)) + '\n');
    return 0;
  } catch (error) {
    process.stderr.write(JSON.stringify({ kind: 'project-efficiency-error', error: error.message,
      runtimeProbe: error.runtimeProbe, preflight: error.preflight }) + '\n');
    return error.runtimeProbe?.exitCode || error.preflight?.exitCode || 2;
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) process.exitCode = await main();
