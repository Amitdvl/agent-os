import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ciEvidence, proof, source } from '../scripts/promotion/trust.mjs';

const repo = 'Amitdvl/agent-os';
const workflow = '.github/workflows/windows.yml';
const policy = {
  repositoryId: 1324583681, workflowId: 433301984,
  workflowBlob: 'f2e779b036d133ac30f626b60482b0e7aa59fbf8', publishers: ['Amitdvl'],
  allowedPaths: ['docs/', 'skills/'],
};

// Public fields read from run 48995609635 and its attempt 1 jobs. Historical
// CI success alone does not authorize that old revision for deployment.
function fixture(revision = '9784ca613b283710f6eef8d87f9064d86c45400f') {
  const repository = { id: 1324583681, full_name: repo };
  const run = {
    id: 48995609635, workflow_id: 433301984, path: workflow, event: 'push',
    head_sha: revision, head_branch: 'main', repository, head_repository: { ...repository },
    actor: { login: 'Amitdvl' }, triggering_actor: { login: 'Amitdvl' },
    status: 'completed', conclusion: 'success', run_attempt: 1,
  };
  const jobs = ['windows-latest', 'macos-15'].map(os => ({
    run_id: run.id, run_attempt: 1, head_sha: revision, labels: [os], name: 'Validate and test on ' + os,
    status: 'completed', conclusion: 'success',
    steps: ['Set up job', 'Preserve repository line endings', 'Check out tested revision and history',
      'Set up Node.js', 'Set up Python', 'Validate portable bundle', 'Run full test suite, including Python hooks',
      'Check changed whitespace', 'Post Set up Python', 'Post Set up Node.js',
      'Post Check out tested revision and history', 'Complete job']
      .map(name => ({ name, status: 'completed', conclusion: 'success' })),
  }));
  const response = {
    ['/actions/workflows/433301984/runs?event=push&branch=main&head_sha=' + revision + '&per_page=1']:
      { total_count: 1, workflow_runs: [run] },
    '/actions/runs/48995609635/attempts/1/jobs?per_page=100': { total_count: 2, jobs },
    '/git/ref/heads/main': { object: { sha: revision } },
  };
  const read = async path => {
    assert.ok(Object.hasOwn(response, path), path);
    return structuredClone(response[path]);
  };
  return { run, jobs, response, read };
}

async function checkEvidence(mode) {
  const original = fixture();
  const input = { repo, revision: original.run.head_sha, policy: { ...policy, mode } };
  assert.equal((await ciEvidence(original.read, input)).id, 48995609635);
  for (const change of [
    f => { f.run.repository.id++; }, f => { f.run.head_repository.full_name = 'fork/repo'; },
    f => { f.run.head_branch = 'feature'; }, f => { f.jobs[0].head_sha = '0'.repeat(40); },
    f => { f.run.event = 'pull_request'; }, f => { f.run.head_sha = '0'.repeat(40); },
    f => { f.run.workflow_id++; }, f => { f.run.path = '.github/workflows/other.yml'; },
    f => { f.run.status = 'queued'; }, f => { f.run.conclusion = 'failure'; },
    f => { f.jobs[0].run_attempt++; }, f => { f.jobs.pop(); },
    f => { f.jobs[0].steps[6].conclusion = 'skipped'; }, f => { f.jobs[1].steps.splice(5, 1); },
    f => { f.jobs[0].conclusion = 'cancelled'; }, f => { f.jobs[0].labels = ['self-hosted']; },
  ]) {
    const f = fixture();
    change(f);
    await assert.rejects(ciEvidence(f.read, input), { code: 'TRUST_CI' });
  }
  original.response['/git/ref/heads/main'].object.sha = '0'.repeat(40);
  await assert.rejects(ciEvidence(original.read, input), { code: 'TRUST_STALE' });
  const rerun = fixture();
  let reads = 0;
  await assert.rejects(ciEvidence(async path => {
    if (path.includes('/workflows/') && ++reads === 2) rerun.run.run_attempt++;
    return rerun.read(path);
  }, input), { code: 'TRUST_STALE' });
  original.run.triggering_actor.login = 'other';
  input.policy = { ...input.policy, publishers: [...policy.publishers, 'other'] };
  await assert.rejects(ciEvidence(original.read, input), { code: 'TRUST_PUBLISHER' });
  original.run.triggering_actor.login = 'Amitdvl';
  original.run.actor.login = 'other';
  await assert.rejects(ciEvidence(original.read, input), { code: 'TRUST_PUBLISHER' });
}

test('pinned historical CI evidence and tampering cases', () => checkEvidence());
test('verified-main requires the same exact publisher, CI and current head', () => checkEvidence('verified-main'));

function repository(t) {
  const checkout = mkdtempSync(join(tmpdir(), 'promotion-trust-'));
  t.after(() => rmSync(checkout, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgsign=false', '-c', 'core.autocrlf=false', ...args],
  { cwd: checkout, encoding: 'utf8', windowsHide: true }).trim();
  function file(path, contents) {
    mkdirSync(dirname(join(checkout, path)), { recursive: true });
    writeFileSync(join(checkout, path), contents);
  }
  function commit(path, contents) {
    file(path, contents);
    git('add', '.');
    git('commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD');
  }
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', 'https://github.com/' + repo + '.git');
  file(workflow, 'workflow');
  file('skills/example/tests/sample.md', 'original');
  file('skills/example/scripts/tool.md', 'original');
  file('skills/example/tool.js', 'original');
  file('skills/example/config.json', 'original');
  const previous = commit('docs/example.md', 'before');
  const revision = commit('docs/example.md', 'after');
  const input = { checkout, repo, previous, revision, policy: { ...policy, workflowBlob: git('rev-parse', 'HEAD:' + workflow) } };
  return { input, commit, file, git };
}

test('remote, ancestry, trust controls, weakened tests and added paths fail closed', async t => {
  const { input, commit } = repository(t);
  await assert.rejects(proof({ ...input, repo: 'Other/agent-os' }), { code: 'TRUST_REMOTE' });
  await assert.rejects(proof({ ...input, revision: input.previous, previous: input.revision }), { code: 'TRUST_ANCESTRY' });
  for (const path of ['docs/added.md', 'skills/example/tests/sample.md', 'skills/example/scripts/tool.md',
    'skills/example/tool.js', 'skills/example/config.json', 'scripts/promotion/trust.mjs', workflow]) {
    const revision = commit(path, 'altered');
    await assert.rejects(proof({ ...input, revision }), { code: path === workflow ? 'TRUST_WORKFLOW' : 'TRUST_PATH' });
    input.previous = revision;
  }
});

test('verified-main accepts portable code and policy changes only with pinned workflow and ancestry', async t => {
  const { input, file, commit, git } = repository(t);
  file('bootstrap/cli.mjs', 'export const version = 2;');
  file('policies/core.md', 'updated policy');
  file('manifest/guide.json', '{}');
  git('rm', '-q', 'skills/example/tool.js');
  file('skills/example/config.json', '{"updated":true}');
  git('add', '.');
  git('update-index', '--chmod=+x', 'skills/example/scripts/tool.md');
  git('commit', '-qm', 'mixed rollout');
  const revision = git('rev-parse', 'HEAD');
  const candidate = { ...input, revision, policy: { ...input.policy, mode: 'verified-main' } };
  await assert.rejects(source({ ...input, revision }), { code: 'TRUST_PATH' });
  await assert.rejects(source({ ...candidate, policy: { ...input.policy, mode: 'other' } }), { code: 'TRUST_POLICY' });
  assert.deepEqual(await source(candidate), {
    tree: git('rev-parse', 'HEAD^{tree}'), workflowBlob: input.policy.workflowBlob,
  });
  await assert.rejects(source({ ...candidate, repo: 'Other/agent-os' }), { code: 'TRUST_REMOTE' });
  await assert.rejects(source({ ...candidate, previous: revision, revision: input.previous }), { code: 'TRUST_ANCESTRY' });
  await assert.rejects(source({ ...candidate, revision: commit(workflow, 'replacement') }), { code: 'TRUST_WORKFLOW' });
});

test('verified-main refuses Git links without needing a filesystem symlink', async t => {
  const { input, git } = repository(t);
  const policy = { ...input.policy, mode: 'verified-main' };
  for (const [mode, oid] of [['120000', git('rev-parse', 'HEAD:docs/example.md')], ['160000', input.previous]]) {
    git('update-index', '--add', '--cacheinfo', mode, oid, 'link');
    git('commit', '-qm', 'link');
    await assert.rejects(source({ ...input, policy, revision: git('rev-parse', 'HEAD') }), { code: 'TRUST_PATH' });
  }
});
