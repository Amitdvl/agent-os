import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const role = s => typeof s === 'string' && /^[a-z][a-z0-9-]{0,62}$/.test(s);
const commit = s => typeof s === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(s);
const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const same = (a,b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
const list = (xs, valid) => Array.isArray(xs) && xs.every(valid) && new Set(xs).size === xs.length;
const validPath = s => typeof s === 'string' && s.replace(/\/$/, '').split('/').every(part =>
  part && !/[\\:*?"<>|\x00-\x1f]|[ .]$/.test(part) && part.toLowerCase() !== '.git');

function requireMatch(ok, message) {
  if (!ok) throw new Error('Claim comparison refused: ' + message);
}

function input(path) {
  const stat = lstatSync(path);
  requireMatch(stat.isFile() && stat.size <= 262144, 'expected a small regular input file');
  const bytes = readFileSync(path);
  const text = new TextDecoder('utf-8',{fatal:true}).decode(bytes).trim();
  const data = JSON.parse(text);
  // Require an unambiguous wire representation, including for nested gate rules.
  requireMatch(object(data) && JSON.stringify(data) === text, 'use compact JSON without duplicate keys');
  return { data, hash: sha(bytes) };
}

function validate(value, grant) {
  const fields = ['owner','base','paths','kinds','prerequisites'];
  fields.push(...(grant ? ['project','required','gateRules'] : ['extra']));
  requireMatch(same(Object.keys(value), fields) && role(value.owner) && commit(value.base)
    && list(value.paths, validPath) && value.paths.length && list(value.kinds, role)
    && value.kinds.includes('code') && list(value.prerequisites, commit), 'invalid claim fields');
  if (grant) {
    requireMatch(typeof value.project === 'string' && isAbsolute(value.project)
      && list(value.required, role) && value.required.length && object(value.gateRules)
      && Object.entries(value.gateRules).every(([k,v]) => role(k) && list(v, role) && v.length)
      && value.kinds.every(k => Object.hasOwn(value.gateRules,k)), 'invalid grant or rules');
  } else requireMatch(list(value.extra, role), 'invalid extra gates');
}

export function compareClaim(args) {
  const options = new Map();
  for (let i=0; i<args.length; i+=2) {
    const key = args[i], value = args[i+1];
    requireMatch(['--project','--grant','--grant-sha256','--proposal'].includes(key)
      && !options.has(key) && value && (key === '--grant-sha256' ? /^[a-f0-9]{64}$/.test(value) : isAbsolute(value)),
    'use unique documented options and absolute paths');
    options.set(key,value);
  }
  requireMatch(options.size === 4, 'missing option');
  const project = realpathSync.native(options.get('--project'));
  const grantPath = options.get('--grant'), proposalPath = options.get('--proposal');
  const { data:g, hash:grantHash } = input(grantPath);
  requireMatch(grantHash === options.get('--grant-sha256'), 'grant digest changed');
  const { data:p, hash:proposalHash } = input(proposalPath);
  validate(g,true);
  validate(p,false);
  requireMatch(resolve(g.project) === project, 'wrong checkout');
  const env = { ...process.env, GIT_OPTIONAL_LOCKS:'0', GIT_NO_LAZY_FETCH:'1', GIT_NO_REPLACE_OBJECTS:'1' };
  for (const key of Object.keys(env)) {
    if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|NAMESPACE|CONFIG.*)$/i.test(key)) delete env[key];
  }
  const git = (...argv) => execFileSync('git',['-c','core.fsmonitor=false',...argv],
    { cwd:project, env, encoding:'utf8', stdio:['ignore','pipe','pipe'] }).trimEnd();
  const snapshot = () => {
    requireMatch(realpathSync.native(options.get('--project')) === project, 'checkout moved');
    requireMatch(realpathSync.native(git('rev-parse','--show-toplevel')) === project, 'not the Git root');
    const head = git('rev-parse','--verify','HEAD');
    requireMatch(!git('status','--porcelain=v1','--untracked-files=all','--ignore-submodules=none'), 'dirty checkout');
    requireMatch(git('rev-parse','--verify','HEAD') === head, 'HEAD moved');
    return head;
  };
  const head = snapshot();
  const issues = ['owner','base'].filter(key => p[key] !== g[key]);
  if (head !== g.base) issues.push('HEAD');
  for (const key of ['paths','kinds','prerequisites']) if (!same(g[key],p[key])) issues.push(key);
  for (const id of g.prerequisites) {
    try {
      if (git('cat-file','-t',id) !== 'commit') throw new Error();
      git('merge-base','--is-ancestor',id,head);
    } catch { issues.push('missing prerequisite ' + id); }
  }
  const required = new Set(p.extra);
  for (const kind of p.kinds) {
    if (!Object.hasOwn(g.gateRules,kind)) issues.push('unknown kind ' + kind);
    else for (const gate of g.gateRules[kind]) required.add(gate);
  }
  for (const gate of g.required) if (!required.has(gate)) issues.push('missing gate ' + gate);
  for (const gate of required) if (!g.required.includes(gate)) issues.push('unexpected gate ' + gate);
  requireMatch(snapshot() === head && input(grantPath).hash === grantHash
    && input(proposalPath).hash === proposalHash, 'inputs changed during comparison');
  requireMatch(!issues.length, issues.join(', '));
  return { matches:true, applied:false, project, head, grantHash, proposalHash, required:[...required].sort() };
}
