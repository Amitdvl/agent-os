import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const run = promisify(execFile);
const workflow = '.github/workflows/windows.yml';
const sha = /^[0-9a-f]{40}$/;
const positive = n => Number.isSafeInteger(n) && n > 0;
const listed = (list, name) => typeof name === 'string' && Array.isArray(list) && list.includes(name);

function requireThat(condition, reason) {
  if (!condition) throw Object.assign(new Error('Promotion refused (' + reason + ')'), { code: 'TRUST_' + reason });
}

async function command(file, args, cwd, reason) {
  try {
    const result = await run(file, args, { cwd, windowsHide: true, timeout: 30000, maxBuffer: 4 << 20 });
    return result.stdout.trimEnd();
  } catch {
    // Never propagate stderr, remote credentials or response bodies to host reports.
    requireThat(false, reason);
  }
}

async function github(endpoint) {
  const json = await command('gh', ['api', '--hostname', 'github.com', '--method', 'GET', endpoint],
    undefined, 'GITHUB');
  return JSON.parse(json);
}

function checkChanges(raw, allowed, mode) {
  const entries = raw.split('\0');
  requireThat(entries.pop() === '' && (entries.length > 0 || mode === 'verified-main') && entries.length % 2 === 0, 'PATH');
  for (let i = 0; i < entries.length; i += 2) {
    const file = entries[i + 1];
    if (mode === 'verified-main') {
      const change = /^:(000000|100644|100755) (000000|100644|100755) ([a-f0-9]{40}) ([a-f0-9]{40}) ([AMD])$/.exec(entries[i]);
      requireThat(change && (change[5] === 'A' ? change[1] === '000000' && change[2] !== '000000'
        : change[5] === 'D' ? change[1] !== '000000' && change[2] === '000000'
        : change[1] !== '000000' && change[2] !== '000000'), 'PATH');
      // Owner-published code, policy and manifests may evolve. Git objects must
      // still be ordinary repository files, never links or submodule checkouts.
      requireThat(/^[a-zA-Z0-9_./-]+$/.test(file) && !file.split('/').some(part =>
        !part || part === '.' || part === '..' || /^\.git$/i.test(part)), 'PATH');
      continue;
    }
    // Existing ordinary files only. Never follow symlinks, rename pairs or mode transitions.
    requireThat(/^:100644 100644 [a-f0-9]{40} [a-f0-9]{40} M$/.test(entries[i]), 'PATH');
    if (file === 'policies/orchestration.md') {
      requireThat(allowed.includes(file), 'PATH');
      continue;
    }
    requireThat(/^(docs|skills|profiles|commands|templates)\/[a-zA-Z0-9_./-]+\.md$/.test(file)
      && !file.split('/').some(part => !part || part.startsWith('.') || part.endsWith('.'))
      && !/(^|[._/-])(tests?|specs?|fixtures?|promotion|supervisor|recovery|release|agent-os|agent-secrets|secrets?|credentials?|permissions?|scripts?|config|hooks?|automations?)([._/-]|$)/i.test(file)
      && allowed.some(path => typeof path === 'string' && (path.endsWith('/') ? file.startsWith(path) : file === path)), 'PATH');
  }
}

export async function source({ checkout, repo, revision, previous, policy }) {
  requireThat(typeof checkout === 'string' && checkout && /^[a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+$/.test(repo)
    && sha.test(previous) && sha.test(revision) && previous !== revision && positive(policy.repositoryId)
    && positive(policy.workflowId) && sha.test(policy.workflowBlob) && Array.isArray(policy.allowedPaths)
    && (policy.mode === undefined || policy.mode === 'verified-main'), 'POLICY');
  const git = (reason, ...args) => command('git', ['--no-replace-objects', ...args], checkout, reason);
  const remote = await git('REMOTE', 'remote', 'get-url', 'origin');
  requireThat(['https://github.com/', 'ssh://git@github.com/', 'git@github.com:']
    .some(prefix => [prefix + repo, prefix + repo + '.git'].includes(remote)), 'REMOTE');
  await git('ANCESTRY', 'merge-base', '--is-ancestor', previous, revision);
  const workflowBlob = await git('WORKFLOW', 'rev-parse', revision + ':' + workflow);
  requireThat(workflowBlob === policy.workflowBlob, 'WORKFLOW');
  checkChanges(await git('PATH', 'diff-tree', '--no-commit-id', '--no-renames', '--no-abbrev', '-r',
    '--raw', '-z', previous, revision), policy.allowedPaths, policy.mode);
  const tree = await git('ANCESTRY', 'rev-parse', revision + '^{tree}');
  requireThat(sha.test(tree), 'ANCESTRY');
  return { tree, workflowBlob };
}

const requiredSteps = [
  'Check out tested revision and history', 'Validate portable bundle',
  'Run full test suite, including Python hooks', 'Check changed whitespace',
];

async function latest(get, { repo, revision, policy }) {
  const result = await get('/actions/workflows/' + policy.workflowId
    + '/runs?event=push&branch=main&head_sha=' + revision + '&per_page=1');
  const run = result.workflow_runs[0];
  requireThat(positive(result.total_count) && positive(run?.id) && positive(run.run_attempt)
    && run.workflow_id === policy.workflowId && run.path === workflow
    && run.repository?.id === policy.repositoryId && run.repository.full_name === repo
    && run.head_repository?.id === policy.repositoryId && run.head_repository.full_name === repo
    && run.head_sha === revision && run.head_branch === 'main' && run.event === 'push'
    && run.status === 'completed' && run.conclusion === 'success', 'CI');
  const owner = repo.split('/')[0];
  requireThat(listed(policy.publishers, owner) && run.actor?.login === owner
    && run.triggering_actor?.login === owner, 'PUBLISHER');
  return run;
}

async function jobs(get, run) {
  const result = await get('/actions/runs/' + run.id + '/attempts/' + run.run_attempt + '/jobs?per_page=100');
  requireThat(result.total_count === 2 && result.jobs?.length === 2, 'CI');
  for (const os of ['windows-latest', 'macos-15']) {
    const job = result.jobs.find(j => j.name === 'Validate and test on ' + os);
    requireThat(job?.run_id === run.id && job.run_attempt === run.run_attempt && job.head_sha === run.head_sha
      && job.labels?.includes(os) && job.status === 'completed' && job.conclusion === 'success'
      && job.steps.every(step => step.status === 'completed' && step.conclusion === 'success')
      && requiredSteps.every(name => job.steps.some(step => step.name === name)), 'CI');
  }
}

// Expose the same run checks for replaying archived evidence offline.
// Promotion decisions must use proof(), which reads authenticated GitHub data.
export async function ciEvidence(get, input) {
  const run = await latest(get, input);
  await jobs(get, run);
  const fresh = await latest(get, input);
  requireThat(run.id === fresh.id && run.run_attempt === fresh.run_attempt
    && (await get('/git/ref/heads/main')).object?.sha === input.revision, 'STALE');
  return run;
}

export async function proof(input) {
  try {
    const local = await source(input);
    const get = path => github('repos/' + input.repo + path);
    const run = await ciEvidence(get, input);
    return { url: 'https://github.com/' + input.repo + '/actions/runs/' + run.id,
      runId: run.id, attempt: run.run_attempt, tree: local.tree, workflowBlob: local.workflowBlob };
  } catch (error) {
    if (error.code?.startsWith('TRUST_')) throw error;
    requireThat(false, 'GITHUB');
  }
}
