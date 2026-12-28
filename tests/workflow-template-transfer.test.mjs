import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync, execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, statSync, utimesSync, mkdirSync, mkdtempSync, writeFileSync, realpathSync, rmSync, linkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pythonExecutable } from './portable-test-support.mjs';

for (const version of ['2.3.0', '2.4.0']) test(`reviewed same-owner transfer remains reciprocal, exact and atomic on ${version}`, async t => {
  // Exercise both linked roots through one shared disposable ledger and race two approvals.
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'transfer-')));
  t.after(() => {
    // Remove only the fixture root allocated by this test.
    rmSync(dir, { recursive: true, force: true });
  });
  const a = join(dir, 'older'), b = join(dir, 'newer');
  const py = pythonExecutable();
  const worker = fileURLToPath(new URL(`../templates/workflows/autonomous-delivery/${version}/worker.py`, import.meta.url));
  const options = cwd => {
    // Bound each child and capture its output in the selected fixture checkout.
    return ({ cwd, encoding: 'utf8', windowsHide: true, timeout: 30000 });
  };
  const git = (cwd, ...args) => {
    // Keep the synthetic author identity local to this Git invocation.
    return execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=f@example.invalid', ...args], options(cwd)).trim();
  };
  const call = (cwd, args, error) => {
    // Exercise the real command and verify its exit before reading results.
    const r = spawnSync(py, ['-B', worker, ...args], options(cwd));
    assert.equal(r.status, error ? 2 : 0, r.stderr + r.stdout);
    if (error) return assert.match(r.stderr, error);
    return JSON.parse(r.stdout);
  };
  const act = (cwd, verb, id, ...args) => {
    // Run a normal owner action with a fixed fixture identity and reason.
    return call(cwd, [verb, id, '--by', 'author', '--note', 'fixture', ...args]);
  };
  const history = () => {
    // Read both complete histories through the public command.
    return [call(b, ['history', 'old']), call(b, ['history', 'new'])];
  };
  const commit = (cwd, names, body) => {
    // Write only the named fixture files and commit their shared contents.
    for (const name of names) writeFileSync(join(cwd, name), body);
    git(cwd, 'add', '.');
    git(cwd, 'commit', '-qm', body);
  };
  // Use a large retained scope and nonidentical tips to exercise a partial move.
  const kept = [];
  for (let i = 0; i < 153; i++) kept.push('keep' + String(i).padStart(3, '0'));
  mkdirSync(a);
  git(a, 'init', '-q', '--initial-branch=main');
  commit(a, [...kept, 'one', 'two', 'other', 'credited', 'used', 'paused'], 'original');
  act(a, 'open', 'old', '--kind', 'code', '--extra', 'legacy', '--paths', ...kept, 'one', 'two');
  commit(a, ['one', 'two', 'unrelated'], 'integration');
  git(a, 'worktree', 'add', '-qb', 'topic', b, 'HEAD');
  commit(b, ['one','two'], 'intervening');
  const sql = query => {
    // Inject otherwise unreachable conflicts and failures only in the disposable ledger.
    return execFileSync(py, ['-B', '-c', 'import sqlite3,sys; db=sqlite3.connect(sys.argv[1]); db.executescript(sys.argv[2])', join(a, '.git', 'worker-flow', 'work.sqlite'), query], options(a));
  };
  const args = ['transfer', 'old', '--fresh-only', '--initial', 'other', '--to', 'new', '--owner', 'author', '--by', 'lead', '--paths', 'one', 'two'];
  function substitute(from, to) {
    // Change one argument value to exercise a specific refusal.
    const changed = [...args];
    changed[changed.indexOf(from)] = to;
    return changed;
  }
  const dest = name => {
    // Select the test item and its matching single initial claim together.
    const changed = substitute('new', name);
    changed[args.indexOf('other')] = name;
    return changed;
  };
  const proof = join(dir, 'proof');
  writeFileSync(proof, 'Original syntax');
  act(b, 'open', 'credited', '--kind', 'code', '--extra', 'syntax', '--paths', 'credited');
  commit(b, ['credited'], 'frozen');
  act(b, 'freeze', 'credited');
  act(b, 'reopen', 'credited');
  act(b, 'freeze', 'credited');
  act(b, 'record', 'credited', '--gate', 'syntax', '--file', proof, '--exit', '0');
  const credited = call(b, ['history', 'credited']);
  call(b, dest('credited'), /working items/);
  act(b, 'open', 'used', '--kind', 'code', '--paths', 'used');
  commit(b, ['used'], 'reviewable');
  act(b, 'freeze', 'used');
  act(b, 'reopen', 'used');
  call(b, dest('used'), /fresh checkouts/);
  sql("UPDATE work SET body=json_set(body,'$.head',NULL) WHERE id='used'; UPDATE history SET body=(SELECT body FROM work WHERE id='used') WHERE id='used' AND action='reopen';");
  call(b, dest('used'), /untouched/);
  act(b, 'open', 'paused', '--kind', 'code', '--paths', 'paused');
  act(b, 'block', 'paused');
  act(b, 'resume', 'paused');
  call(b, dest('paused'), /untouched/);
  act(b, 'open', 'new', '--kind', 'shared', '--extra', 'extra,syntax,workflow', '--paths', 'other');
  call(b, args.toSpliced(args.indexOf('--fresh-only'), 1), /fresh-only/);
  call(b, substitute('other', 'one'), /separate/);
  call(b, substitute('lead', 'author'), /Independent/);
  call(b, substitute('author', 'other'), /same-owner/);
  call(b, substitute('two', '../two'), /exact/);
  call(b, substitute('two', 'other'), /separate/);
  const review = join(dir, 'review.json');
  const approve = (plan, reviewer = 'lead') => {
    // Bind the exact decision bytes to the plan and return the matching arguments.
    const data = JSON.stringify({ decision: 'ACCEPT', mode: 'fresh-only', reviewer, plan, intervening: 'reviewed', authority: 'confirmed', holds: 'clear' });
    writeFileSync(review, data);
    return [...args, '--apply', plan, '--review', review, '--review-sha256', createHash('sha256').update(data).digest('hex')];
  };
  act(b, 'carry', 'carried', '--owner', 'author', '--ref', 'HEAD');
  act(b, 'open', 'carried', '--kind', 'code', '--paths', 'carried');
  call(b, dest('carried'), /untouched/);
  const initial = history();
  function staleIndex(root, file) {
    // Leave the tracked bytes intact but make the cached modification time provably stale.
    const index = git(root, '--no-optional-locks', 'rev-parse', '--path-format=absolute', '--git-path', 'index');
    const cached = git(root, '--no-optional-locks', 'ls-files', '--debug', '--', file);
    const timestamp = 1000000000;
    assert.match(cached, /mtime: [0-9]+:/);
    assert.doesNotMatch(cached, /mtime: 1000000000:/);
    utimesSync(join(root, file), timestamp, timestamp);
    assert.equal(statSync(join(root, file)).mtimeMs, timestamp * 1000);
    return { index, bytes: readFileSync(index) };
  }
  const originalIndex = staleIndex(a, 'one');
  const receivingIndex = staleIndex(b, 'two');
  const preview = call(b, args);
  assert.deepEqual(readFileSync(originalIndex.index), originalIndex.bytes);
  assert.deepEqual(readFileSync(receivingIndex.index), receivingIndex.bytes);
  assert.equal(preview.applied, false);
  assert.equal(preview.plan.source.paths.length, 155);
  assert.equal(preview.plan.destination.required.length, 6);
  for (const name of ['one', 'two']) {
    const old = preview.plan.originalCheckout.files[name];
    const current = preview.plan.receivingCheckout.files[name];
    assert.notEqual(old.blob, current.blob);
    assert.notEqual(old.raw, current.raw);
    assert.equal(current.changes.length, 2);
  }
  assert.equal(preview.plan.originalCheckout.files.one.changes.length, 1);
  call(b, approve(preview.digest, 'author'), /independent review/);
  const badMode = approve(preview.digest);
  const modeData = JSON.stringify({ decision: 'ACCEPT', reviewer: 'lead', plan: preview.digest, intervening: 'reviewed', authority: 'confirmed', holds: 'clear' });
  writeFileSync(review, modeData);
  badMode[badMode.length - 1] = createHash('sha256').update(modeData).digest('hex');
  call(b, badMode, /independent review/);
  const stale = approve(preview.digest);
  git(b, 'branch', '-m', 'temporary');
  call(b, stale, /Stale plan/);
  git(b, 'branch', '-m', 'topic');
  git(b, 'commit', '--allow-empty', '-qm', 'drift');
  call(b, stale, /exact base/);
  git(b, 'reset', '--soft', 'HEAD~1');
  const moved = join(dir, 'moved');
  git(a, 'worktree', 'move', b, moved);
  call(moved, stale, /fresh checkouts/);
  git(a, 'worktree', 'move', moved, b);
  git(a, 'worktree', 'lock', b);
  call(b, stale, /held/);
  git(a, 'worktree', 'unlock', b);
  writeFileSync(review, '{}');
  call(b, stale, /digest mismatch/);
  approve(preview.digest);
  writeFileSync(join(b, 'unexpected'), 'dirty');
  call(b, stale, /Dirty checkout/);
  unlinkSync(join(b, 'unexpected'));
  linkSync(join(a, 'one'), join(dir, 'alias'));
  call(b, stale, /single ordinary/);
  unlinkSync(join(dir, 'alias'));
  commit(a, ['unrelated'], 'later');
  call(b, stale, /Stale plan/);
  assert.deepEqual(history(), initial);
  act(a, 'block', 'old');
  call(b, args, /working items/);
  act(a, 'resume', 'old');
  const before = history();

  sql("INSERT INTO work VALUES('conflict',json_set((SELECT body FROM work WHERE id='old'),'$.id','conflict'));");
  call(b, args, /Ownership conflict/);
  sql("UPDATE work SET body=json_set(body,'$.paths',json_array('one/')) WHERE id='conflict';");
  call(b, args, /Ownership conflict/);
  sql("DELETE FROM work WHERE id='conflict'; CREATE TRIGGER fail BEFORE INSERT ON history WHEN NEW.action='transfer-in' BEGIN SELECT RAISE(ABORT,'injected'); END;");
  const approved = approve(call(b, args).digest);
  call(b, approved, /injected/);
  assert.deepEqual(history(), before);
  assert.deepEqual(call(b, ['show', 'old']), before[0].at(-1).item);
  sql('DROP TRIGGER fail');
  const run = promisify(execFile);
  function attempt() {
    // Submit the same approved plan from two separate processes to contend for the writer lock.
    return run(py, ['-B', worker, ...approved], options(b));
  }
  const concurrent = await Promise.allSettled([attempt(), attempt()]);
  const winners = [], refusals = [];
  for (const outcome of concurrent) {
    if (outcome.status === 'fulfilled') winners.push(outcome);
    else refusals.push(outcome);
  }
  assert.equal(winners.length, 1, JSON.stringify(concurrent));
  const result = JSON.parse(winners[0].value.stdout);
  assert.match(refusals[0].reason.stderr, /Ownership conflict/);
  assert.deepEqual(result.source.paths, kept);
  assert.deepEqual(result.destination.paths, ['one', 'other', 'two']);
  assert.deepEqual(result.source.required, before[0].at(-1).item.required);
  assert.deepEqual(result.destination.required, ['compatibility', 'consumer', 'extra', 'focused', 'legacy', 'syntax', 'workflow']);
  assert.deepEqual(result.destination.proofs, {});
  const after = history();
  assert.deepEqual([after[0].at(-1).action, after[1].at(-1).action], ['transfer-out', 'transfer-in']);
  assert.deepEqual(after[0].at(-1).item.transfers, after[1].at(-1).item.transfers);
  call(b, approved, /Ownership conflict/);
  assert.deepEqual(history(), after);
  assert.deepEqual(call(b, ['history', 'credited']), credited);
  commit(b, ['one', 'two'], 'owned changes');
  act(b, 'freeze', 'new');
});
