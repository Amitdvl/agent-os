import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { checkRollout, skillDigest } from '../scripts/rollout-check.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const revision = 'a'.repeat(40);
const stale = 'b'.repeat(40);
const digest = skillDigest('Start skill\n');
const ref = 'private-evidence-reference';

// Keep the fixture aligned with release-report's real fields, without host data.
function machine(id, kind, sha = revision) {
  return { id, kind, status: 'verified', readback: { evidence: ref, report: {
    schemaVersion: 1, ok: true, issues: [], upstream: { ref: 'refs/heads/main', revision: sha },
    candidate: { revision: sha, clean: true, detached: true },
    launcher: { status: 'recognized', revision: sha, clean: true, detached: true },
    ledger: { status: 'read', provenance: { revision: sha, planDigest: 'd'.repeat(64),
      promotedAt: '2026-12-13T10:00:00.000Z', receipt: 'receipt.json' },
    receipt: { status: 'verified', file: 'receipt.json' }, ownsLauncher: true, checked: 3, driftCount: 0, drift: [] },
  } }, twinAudit: { revision: sha, exitCode: 0, evidence: ref } };
}

// Represent the native trials report rather than a summary pass flag.
function cloud(id, sha = revision, hash = digest) {
  return { id, kind: 'cloud', status: 'verified', configuration: { revision: sha, private: true,
    repositoryMatches: true, branch: 'main', published: true, runnable: true, startSkillSha256: hash, evidence: ref },
  shell: { revision: sha, fresh: true, evidence: ref, checkout: { revision: sha, clean: true },
    cli: { fromCheckout: true, evidence: ref }, help: { revision: sha, exitCode: 0, evidence: ref },
    trials: { revision: sha, exitCode: 0, evidence: ref, result: { report: { version: 1, mode: 'measured', cases:
      Object.entries({ code: 'code-test', research: 'research', action: 'simulated-action', handoff: 'long-handoff' })
        .map(([id, kind]) => ({ id, kind, runs: { baseline: { accepted: true, failures: [] }, candidate: { accepted: true, failures: [] } } })) } } } },
  freshChat: { status: 'unavailable', reason: 'No fresh task launcher' } };
}

// Discovered IDs are deliberately repeated across independent catalogs.
function fixture(sha = revision, hash = digest) {
  return { schemaVersion: 1, revision: sha, discovery: [
    { source: 'enrolled-machines', complete: true, evidence: ref, targetIds: ['private-win', 'private-mac'] },
    { source: 'connected-hosts', complete: true, evidence: ref, targetIds: ['private-mac', 'private-win'] },
    { source: 'cloud-catalog', complete: true, evidence: ref, targetIds: ['private-cloud'] },
  ], targets: [machine('private-win', 'windows', sha), machine('private-mac', 'macos', sha), cloud('private-cloud', sha, hash)] };
}

test('requires all three environment kinds and reports unavailable fresh-chat testing separately', () => {
  const report = checkRollout(revision, fixture(), digest);
  assert.equal(report.ok, true);
  assert.deepEqual(report.freshChat, { verified: 0, unavailable: 1 });
  assert.equal(report.targets.length, 3);
  assert.ok(!JSON.stringify(report).includes('private-'));
});

test('accepts multiple discovered Cloud environments and SHA-bound verified fresh-chat evidence', () => {
  const input = fixture();
  input.discovery[2].targetIds.push('second-private-cloud', 'private-cloud');
  const second = cloud('second-private-cloud');
  second.freshChat = { status: 'verified', revision, evidence: ref };
  input.targets.push(second);
  const report = checkRollout(revision, input, digest);
  assert.equal(report.ok, true);
  assert.deepEqual(report.freshChat, { verified: 1, unavailable: 1 });
});

test('normalizes line endings and one optional trailing newline only', () => {
  assert.equal(skillDigest('one\r\ntwo\r\n'), skillDigest('one\ntwo'));
  assert.equal(skillDigest('one\rtwo'), skillDigest('one\ntwo\n'));
  assert.notEqual(skillDigest('one\ntwo\n\n'), skillDigest('one\ntwo'));
  assert.notEqual(skillDigest('one\ntwo '), skillDigest('one\ntwo'));
});

const rejected = [
  ['missing Windows', input => input.targets.splice(0, 1)],
  ['missing Mac', input => input.targets.splice(1, 1)],
  ['missing Cloud', input => input.targets.pop()],
  ['additional discovered ID', input => input.discovery[2].targetIds.push('another-private-cloud')],
  ['unreconciled target', input => input.targets.push(cloud('undiscovered-private-cloud'))],
  ['duplicate target ID', input => input.targets.push(cloud('private-cloud'))],
  ['incomplete catalog pages', input => { input.discovery[2].complete = false; }],
  ['missing discovery source', input => input.discovery.pop()],
  ['duplicate discovery source', input => input.discovery.push(input.discovery[0])],
  ['unknown discovery source', input => input.discovery.push({ source: 'unknown' })],
  ['missing discovery evidence', input => { delete input.discovery[0].evidence; }],
  ['stale envelope', input => { input.revision = stale; }],
  ['root hold', input => { input.holds = ['private hold detail']; }],
  ['target failure', input => { input.targets[0].failures = ['private failure detail']; }],
  ['target hold', input => { input.targets[2].status = 'held'; }],
  ['null target', input => { input.targets[0] = null; }],
  ['unknown kind', input => { input.targets[0].kind = 'private-platform'; }],
  ['missing live evidence', input => { delete input.targets[0].readback.evidence; }],
  ['failed release report', input => { input.targets[0].readback.report.ok = false; }],
  ['stale candidate', input => { input.targets[0].readback.report.candidate.revision = stale; }],
  ['dirty checkout', input => { input.targets[0].readback.report.launcher.clean = false; }],
  ['unpinned checkout', input => { input.targets[0].readback.report.launcher.detached = false; }],
  ['stale upstream', input => { input.targets[0].readback.report.upstream.revision = stale; }],
  ['stale live revision', input => { input.targets[0].readback.report.ledger.provenance.revision = stale; }],
  ['missing verified receipt', input => { input.targets[0].readback.report.ledger.receipt.status = 'missing'; }],
  ['mismatched receipt', input => { input.targets[0].readback.report.ledger.receipt.file = 'other.json'; }],
  ['managed drift', input => { input.targets[0].readback.report.ledger.driftCount = 1; }],
  ['contradictory drift detail', input => { input.targets[0].readback.report.ledger.drift.push({ id: 'private drift' }); }],
  ['empty ledger', input => { input.targets[0].readback.report.ledger.checked = 0; }],
  ['failed twin audit', input => { input.targets[0].twinAudit.exitCode = 1; }],
  ['stale twin audit', input => { input.targets[0].twinAudit.revision = stale; }],
  ['unpublished Cloud', input => { input.targets[2].configuration.published = false; }],
  ['wrong Cloud repository', input => { input.targets[2].configuration.repositoryMatches = false; }],
  ['wrong Cloud branch', input => { input.targets[2].configuration.branch = 'topic'; }],
  ['public Cloud', input => { input.targets[2].configuration.private = false; }],
  ['nonrunnable Cloud', input => { input.targets[2].configuration.runnable = false; }],
  ['stale saved skill', input => { input.targets[2].configuration.startSkillSha256 = '0'.repeat(64); }],
  ['stale configuration revision', input => { input.targets[2].configuration.revision = stale; }],
  ['missing shell', input => { delete input.targets[2].shell; }],
  ['nonfresh shell', input => { input.targets[2].shell.fresh = false; }],
  ['stale shell checkout', input => { input.targets[2].shell.checkout.revision = stale; }],
  ['dirty shell checkout', input => { input.targets[2].shell.checkout.clean = false; }],
  ['wrong CLI', input => { input.targets[2].shell.cli.fromCheckout = false; }],
  ['failed context help', input => { input.targets[2].shell.help.exitCode = 3; }],
  ['failed trials exit', input => { input.targets[2].shell.trials.exitCode = 2; }],
  ['missing trial case', input => input.targets[2].shell.trials.result.report.cases.pop()],
  ['duplicate trial case', input => { input.targets[2].shell.trials.result.report.cases[1] = input.targets[2].shell.trials.result.report.cases[0]; }],
  ['failed trial arm', input => { input.targets[2].shell.trials.result.report.cases[0].runs.candidate.accepted = false; }],
  ['missing trial arm', input => { delete input.targets[2].shell.trials.result.report.cases[0].runs.baseline; }],
  ['contradictory trial failures', input => { input.targets[2].shell.trials.result.report.cases[0].runs.baseline.failures = ['stale']; }],
  ['missing skip reason', input => { delete input.targets[2].freshChat.reason; }],
  ['empty skip reason', input => { input.targets[2].freshChat.reason = ''; }],
  ['blank skip reason', input => { input.targets[2].freshChat.reason = '   '; }],
  ['connected but unenrolled machine', input => input.discovery[0].targetIds.pop()],
  ['Cloud chat without catalog entry', input => input.discovery[1].targetIds.push(input.discovery[2].targetIds.pop())],
  ['missing fresh-chat distinction', input => { delete input.targets[2].freshChat; }],
  ['stale verified fresh-chat test', input => { input.targets[2].freshChat = { status: 'verified', revision: stale, evidence: ref }; }],
  ['failed fresh-chat test', input => { input.targets[2].freshChat = { status: 'failed', revision, evidence: ref }; }],
];
for (const [name, mutate] of rejected) {
  test(`rejects ${name} without leaking private details`, () => {
    const input = fixture();
    mutate(input);
    const report = checkRollout(revision, input, digest);
    assert.equal(report.ok, false);
    assert.ok(report.issues.length > 0);
    assert.ok(!JSON.stringify(report).includes('private'));
  });
}

test('CLI binds the template to Git and preserves success, incomplete and invalid exit codes', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'agent-os-rollout-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const git = args => spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', windowsHide: true });
  const sha = git(['rev-parse', 'HEAD']).stdout.trim();
  const template = git(['show', `${sha}:templates/instructions/cloud-start.md`]);
  assert.equal(template.status, 0);
  const evidence = fixture(sha, skillDigest(template.stdout));
  const path = join(directory, 'private.json');
  const cli = args => spawnSync(process.execPath, [join(root, 'scripts/rollout-check.mjs'), ...args], {
    cwd: directory, encoding: 'utf8', windowsHide: true, timeout: 20000,
  });
  await writeFile(path, JSON.stringify(evidence));
  const original = await readFile(path);
  const success = cli([sha, path]);
  assert.equal(success.status, 0, success.stderr);
  assert.equal(JSON.parse(success.stdout).ok, true);
  assert.deepEqual(await readFile(path), original);
  evidence.targets[2].configuration.startSkillSha256 = digest;
  await writeFile(path, JSON.stringify(evidence));
  const incomplete = cli([sha, path]);
  assert.equal(incomplete.status, 1);
  assert.equal(JSON.parse(incomplete.stdout).ok, false);
  const tree = git(['rev-parse', 'HEAD^{tree}']).stdout.trim();
  await writeFile(path, JSON.stringify(fixture(tree, skillDigest(template.stdout))));
  assert.equal(cli([tree, path]).status, 2, 'A Git tree is not a release commit.');
  await writeFile(path, '{"private-secret":');
  for (const args of [[sha, path], [sha, join(directory, 'missing-private-file')], ['main', path], [sha, path, 'extra'], []]) {
    const invalid = cli(args);
    assert.equal(invalid.status, 2);
    assert.ok(!`${invalid.stdout}${invalid.stderr}`.includes('private-secret'));
    assert.ok(!`${invalid.stdout}${invalid.stderr}`.includes(directory));
  }
});
