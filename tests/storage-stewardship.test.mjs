import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { pythonExecutable } from './portable-test-support.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const TOOL = join(ROOT, 'scripts/storage-stewardship.py');
const PYTHON = pythonExecutable();
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

async function newPrivateDirectory(path, extraSid = '') {
  // Set the initial descriptor atomically on this new synthetic object, never edit caller permissions.
  if (process.platform !== 'win32') return mkdir(path, { mode: 0o700 });
  const program = `import ctypes as c,importlib.util,sys\nfrom ctypes import wintypes as w\ns=importlib.util.spec_from_file_location('steward',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)\nk=c.WinDLL('kernel32',use_last_error=True);a=c.WinDLL('advapi32',use_last_error=True)\nclass SA(c.Structure):_fields_=[('length',w.DWORD),('descriptor',c.c_void_p),('inherit',w.BOOL)]\nsid=m.current_windows_sid();sddl='O:'+sid+'G:'+sid+'D:P(A;OICI;FA;;;'+sid+')(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)'\nif sys.argv[3]:sddl+='(A;OICI;FA;;;'+sys.argv[3]+')'\np=c.c_void_p();assert a.ConvertStringSecurityDescriptorToSecurityDescriptorW(w.LPCWSTR(sddl),1,c.byref(p),None)\ntry:\n sa=SA(c.sizeof(SA),p,False);assert k.CreateDirectoryW(w.LPCWSTR(sys.argv[2]),c.byref(sa)),c.get_last_error()\nfinally:k.LocalFree(p)`;
  const result = spawnSync(PYTHON, ['-I', '-B', '-c', program, TOOL, path, extraSid], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
}

async function namespaceState(root) {
  // Compare bytes plus stable metadata; access times are intentionally excluded because inspection reads them.
  const rows = [];
  async function visit(path, relative) {
    const info = await lstat(path, { bigint: true });
    rows.push({ path: relative, ino: String(info.ino), size: String(info.size), mode: String(info.mode),
      birth: String(info.birthtimeNs), mtime: String(info.mtimeNs), ctime: String(info.ctimeNs),
      bytes: info.isFile() ? sha(await readFile(path)) : null });
    if (info.isDirectory()) for (const name of (await readdir(path)).sort()) await visit(join(path, name), relative + '/' + name);
  }
  await visit(root, '.'); return rows;
}

async function fixture(t) {
  // Every destructive teardown is confined to this test's verified temporary root.
  const home = await realpath(await mkdtemp(join(tmpdir(), 'stewardship-fixture-')));
  const temp = await realpath(tmpdir());
  t.after(async () => {
    assert.equal(await realpath(home), home);
    assert.ok(home.startsWith(temp + sep));
    await rm(home, { recursive: true, force: true });
  });
  const repo = join(home, 'project'), evidence = join(home, 'private-evidence'), checkout = join(home, 'checkout');
  await mkdir(repo); await newPrivateDirectory(evidence);
  const env = { ...process.env, HOME: home, USERPROFILE: home, GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  function git(...args) {
    const result = spawnSync('git', ['-c', 'core.hooksPath=' + (process.platform === 'win32' ? 'NUL' : '/dev/null'), '-c', 'core.autocrlf=false', '-C', repo, ...args], { encoding: 'utf8', env });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  }
  git('init', '-b', 'main');
  await writeFile(join(repo, 'tracked.txt'), Buffer.from('original\r\nraw bytes\r\n'));
  await writeFile(join(repo, '.gitignore'), 'ignored/\n');
  git('add', '.');
  git('-c', 'user.name=Synthetic Fixture', '-c', 'user.email=fixture@invalid', 'commit', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  await writeFile(join(repo, 'later.txt'), 'later\n'); git('add', '.');
  git('-c', 'user.name=Synthetic Fixture', '-c', 'user.email=fixture@invalid', 'commit', '-m', 'later');
  const head = git('rev-parse', 'HEAD');
  function run(stage, args = [], options = {}) {
    const result = spawnSync(PYTHON, ['-I', '-B', TOOL, '--project', options.project ?? repo, '--evidence-dir', options.evidence ?? evidence, ...options.flags ?? [], stage, ...args], { encoding: 'utf8', env, timeout: 30000 });
    assert.equal(result.error, undefined, result.error?.message);
    const data = JSON.parse(result.stdout);
    return { result, data };
  }
  async function report(data) { return JSON.parse(await readFile(data.report, 'utf8')); }
  return { home, repo, evidence, checkout, env, git, base, head, run, report };
}

function noAuthority(data) {
  assert.equal(data.creationAuthorized, false);
  assert.equal(data.retirementAuthorized, false);
  assert.equal(data.automaticRetirement, false);
}

test('before reports exact capacity and reuse as advice, with complete private Git evidence', async t => {
  const f = await fixture(t);
  const unrelated = join(f.evidence, 'owner-file.txt'); await writeFile(unrelated, 'preserve caller-owned bytes');
  const good = f.run('before', [f.base, f.home, '1', '0']);
  assert.equal(good.result.status, 0, good.result.stderr); noAuthority(good.data);
  assert.equal(good.data.evidenceComplete, true);
  const full = await f.report(good.data);
  assert.equal(full.plannedBytes, 1); assert.equal(full.reserveBytes, 0); assert.equal(full.sameRevision.length, 0);
  assert.ok(full.manualChecks.some(value => value.includes('freezes')));
  assert.ok(full.manualChecks.some(value => value.includes('active readers')));
  assert.ok(full.manualChecks.some(value => value.includes('independent acceptance')));
  const reuse = f.run('before', [f.head, f.home, '1', '0']);
  assert.equal(reuse.result.status, 3); noAuthority(reuse.data);
  assert.match(reuse.data.reasons.join(' '), /reuse/);
  const capacity = f.run('before', [f.base, f.home, '9223372036854775807', '0']);
  assert.equal(capacity.result.status, 3); assert.match(capacity.data.reasons.join(' '), /capacity/);
  const zero = f.run('before', [f.base, f.home, '0', '0']);
  assert.equal(zero.result.status, 2); assert.equal(zero.data.evidenceComplete, true);
  assert.equal(await readFile(unrelated, 'utf8'), 'preserve caller-owned bytes');
  assert.notEqual(good.data.evidenceDirectory, reuse.data.evidenceDirectory);
});

test('handoff preserves raw source/index/state while holding dirty, ignored and hidden flags', async t => {
  const f = await fixture(t);
  f.git('worktree', 'add', '-b', 'candidate', f.checkout, f.head);
  const admin = join(f.repo, '.git', 'worktrees', 'checkout');
  const tracked = join(f.checkout, 'tracked.txt'), index = join(admin, 'index');
  const original = await readFile(tracked), originalIndex = await readFile(index);
  const clean = f.run('handoff', [f.head, f.checkout, f.head]);
  assert.equal(clean.result.status, 0, clean.result.stderr); noAuthority(clean.data);
  assert.deepEqual(await readFile(tracked), original); assert.deepEqual(await readFile(index), originalIndex);
  await writeFile(tracked, Buffer.from('changed\r\n'));
  await mkdir(join(f.checkout, 'ignored')); await writeFile(join(f.checkout, 'ignored', 'private.txt'), 'retained ignored bytes');
  await writeFile(join(f.checkout, 'untracked.txt'), 'retained untracked bytes');
  const before = [await readFile(tracked), await readFile(index), await readFile(join(f.checkout, 'ignored', 'private.txt')), await readFile(join(f.checkout, 'untracked.txt'))];
  const dirty = f.run('handoff', [f.head, f.checkout, f.head]);
  assert.equal(dirty.result.status, 3); assert.match(dirty.data.reasons.join(' '), /state requires review/);
  const after = [await readFile(tracked), await readFile(index), await readFile(join(f.checkout, 'ignored', 'private.txt')), await readFile(join(f.checkout, 'untracked.txt'))];
  assert.deepEqual(after, before);
  f.git('-C', f.checkout, 'update-index', '--assume-unchanged', '--', 'tracked.txt');
  const hiddenIndex = await readFile(index);
  const hidden = f.run('handoff', [f.head, f.checkout, f.head]);
  assert.equal(hidden.result.status, 3); assert.match(hidden.data.reasons.join(' '), /index flags/);
  assert.deepEqual(await readFile(index), hiddenIndex);
});

test('handoff refuses external filters and submodules without invoking them', async t => {
  const f = await fixture(t); f.git('worktree', 'add', '-b', 'candidate', f.checkout, f.head);
  await writeFile(join(f.checkout, '.gitattributes'), 'tracked.txt filter=untrusted\n');
  const filtered = f.run('handoff', [f.head, f.checkout, f.head]);
  assert.equal(filtered.result.status, 2); assert.match(filtered.data.error, /External filters/);
  await writeFile(join(f.checkout, '.gitattributes'), '');
  await writeFile(join(f.checkout, '.gitmodules'), '[submodule "adverse"]\n');
  const submodule = f.run('handoff', [f.head, f.checkout, f.head]);
  assert.equal(submodule.result.status, 2); assert.match(submodule.data.error, /Submodules/);
});

test('ignored-only and hidden-only handoffs independently hold while preserving their original state', async t => {
  const f = await fixture(t);
  f.git('worktree', 'add', '-b', 'ignored-candidate', f.checkout, f.head);
  await mkdir(join(f.checkout, 'ignored')); const retained = join(f.checkout, 'ignored', 'retained.txt');
  await writeFile(retained, 'unique ignored dependency witness');
  const ignored = f.run('handoff', [f.head, f.checkout, f.head]);
  assert.equal(ignored.result.status, 3); assert.equal((await f.report(ignored.data)).statusFields, 1);
  assert.equal(await readFile(retained, 'utf8'), 'unique ignored dependency witness');
  const hiddenRoot = join(f.home, 'hidden-checkout');
  f.git('worktree', 'add', '-b', 'hidden-candidate', hiddenRoot, f.head);
  f.git('-C', hiddenRoot, 'update-index', '--skip-worktree', '--', 'tracked.txt');
  const index = join(f.repo, '.git', 'worktrees', 'hidden-checkout', 'index'), bytes = await readFile(index);
  const hidden = f.run('handoff', [f.head, hiddenRoot, f.head]);
  assert.equal(hidden.result.status, 3);
  const full = await f.report(hidden.data); assert.equal(full.statusFields, 0); assert.equal(full.hiddenEntries, 1);
  assert.deepEqual(await readFile(index), bytes); noAuthority(hidden.data);
});

test('snapshot recognizes only bounded top-level receipt indexes and never creates a snapshot', async t => {
  const f = await fixture(t), receipts = join(f.home, 'receipts'), batch = join(receipts, 'batch-001');
  await mkdir(receipts); await mkdir(batch);
  const id = 'a'.repeat(64), receipt = join(batch, 'fixture-snapshot-receipt.json'), archive = join(batch, 'fixture-snapshots.tar');
  await writeFile(receipt, '{\n"schema":1,\n"sourceIndexSha256":"' + id + '",\n"pins":[' + ' '.repeat(5000));
  await writeFile(archive, 'synthetic independently retained tar bytes');
  const before = await readFile(archive);
  const matched = f.run('snapshot', [id, '--receipt-root', receipts]);
  assert.equal(matched.result.status, 3); noAuthority(matched.data);
  const full = await f.report(matched.data);
  assert.equal(full.reuseHintOnly, true); assert.equal(full.wholeInputGraphVerified, false); assert.equal(full.matchingHeaders.length, 1);
  assert.deepEqual(await readFile(archive), before);
  const prefix = '{"sourceIndexSha256":"' + id + '","note":"';
  await writeFile(receipt, Buffer.concat([Buffer.from(prefix), Buffer.alloc(4095 - Buffer.byteLength(prefix), 'x'), Buffer.from('\u20ac')]));
  assert.equal(f.run('snapshot', [id, '--receipt-root', receipts]).result.status, 3);
  const absent = f.run('snapshot', ['b'.repeat(64), '--receipt-root', receipts]);
  assert.equal(absent.result.status, 0); noAuthority(absent.data);
  await writeFile(receipt, JSON.stringify({ diagnostic: { sourceIndexSha256: id } }));
  const invalid = f.run('snapshot', [id, '--receipt-root', receipts]);
  assert.equal(invalid.result.status, 2); assert.match(invalid.data.error, /header/);
  assert.deepEqual(await readFile(archive), before);
});

test('snapshot evidence cannot overlap the receipt root or a child and leaves that namespace unchanged', async t => {
  const f = await fixture(t), receipts = join(f.home, 'receipts'), child = join(receipts, 'private-child');
  await newPrivateDirectory(receipts); await newPrivateDirectory(child);
  await mkdir(join(receipts, 'batch-001'));
  await writeFile(join(receipts, 'batch-001', 'fixture-snapshot-receipt.json'), JSON.stringify({ sourceIndexSha256: 'a'.repeat(64) }));
  await writeFile(join(receipts, 'batch-001', 'fixture-snapshots.tar'), 'original retained archive bytes');
  const before = await namespaceState(receipts);
  for (const evidence of [receipts, child]) {
    const run = f.run('snapshot', ['a'.repeat(64), '--receipt-root', receipts], { evidence });
    assert.equal(run.result.status, 2); noAuthority(run.data);
    assert.match(run.data.error, /overlaps the explicit snapshot receipt namespace/);
    assert.equal(run.data.evidenceComplete, false);
    assert.equal(run.data.evidenceDirectory, undefined);
    assert.deepEqual(await namespaceState(receipts), before);
  }
  const reversed = f.run('snapshot', ['a'.repeat(64), '--receipt-root', child], { evidence: receipts });
  assert.equal(reversed.result.status, 2); assert.equal(reversed.data.evidenceComplete, false);
  assert.deepEqual(await namespaceState(receipts), before);
});

test('untracked directory links are refused before status without traversing or changing the target', async t => {
  const f = await fixture(t); f.git('worktree', 'add', '-b', 'junction-candidate', f.checkout, f.head);
  const target = join(f.home, 'separate-retained-target'); await mkdir(target);
  await writeFile(join(target, 'private.txt'), 'separate target bytes');
  await symlink(target, join(f.checkout, 'untracked-link'), process.platform === 'win32' ? 'junction' : 'dir');
  const before = await namespaceState(target);
  const run = f.run('handoff', [f.head, f.checkout, f.head]);
  assert.equal(run.result.status, 2); assert.match(run.data.error, /status was not run/);
  assert.deepEqual(await namespaceState(target), before);
  const files = await readdir(run.data.evidenceDirectory);
  for (const file of files.filter(name => name.endsWith('-command.json'))) {
    const command = JSON.parse(await readFile(join(run.data.evidenceDirectory, file), 'utf8'));
    assert.ok(!command.command.includes('status'));
  }
});

test('evidence privacy rejects untrusted Windows principals or macOS extended ACLs without changing them', async t => {
  const f = await fixture(t), path = join(f.home, 'untrusted-evidence');
  if (process.platform === 'win32') {
    await newPrivateDirectory(path, 'S-1-5-21-111111111-222222222-333333333-4444');
  } else if (process.platform === 'darwin') {
    await newPrivateDirectory(path);
    const acl = spawnSync('/bin/chmod', ['+a', 'everyone allow read,search', path], { encoding: 'utf8' });
    assert.equal(acl.status, 0, acl.stderr);
  } else {
    // Native extended-ACL regression is specific to the supported Windows/macOS boundaries.
    await mkdir(path, { mode: 0o755 });
  }
  const before = await namespaceState(path);
  const descriptor = () => process.platform === 'win32'
    ? spawnSync('icacls', [path], { encoding: 'utf8' })
    : spawnSync('/bin/ls', [process.platform === 'darwin' ? '-lde' : '-ld', path], { encoding: 'utf8' });
  const original = descriptor(); assert.equal(original.status, 0, original.stderr);
  const run = f.run('before', [f.base, f.home, '1', '0'], { evidence: path });
  assert.equal(run.result.status, 2); assert.equal(run.data.evidenceComplete, false); noAuthority(run.data);
  if (process.platform === 'win32') assert.match(run.data.error, /allow principal/);
  if (process.platform === 'darwin') assert.match(run.data.error, /extended ACL/);
  assert.deepEqual(await namespaceState(path), before);
  assert.equal(descriptor().stdout, original.stdout);
});

test('evidence inside known/unrelated checkouts, aliases and traversal fail before persistence', async t => {
  const f = await fixture(t);
  const nested = join(f.repo, 'private-evidence'); await mkdir(nested, { mode: 0o700 });
  const inside = f.run('before', [f.base, f.home, '1', '0'], { evidence: nested });
  assert.equal(inside.result.status, 2); assert.equal(inside.data.evidenceComplete, false);
  assert.deepEqual(await readdir(nested), []);
  const other = join(f.home, 'unrelated'); await mkdir(other); f.git('init', other);
  const unrelated = join(other, 'evidence'); await mkdir(unrelated, { mode: 0o700 });
  const outsideFamily = f.run('before', [f.base, f.home, '1', '0'], { evidence: unrelated });
  assert.equal(outsideFamily.result.status, 2); assert.equal(outsideFamily.data.evidenceComplete, false);
  const alias = join(f.home, 'alias'); await symlink(f.evidence, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const linked = f.run('before', [f.base, f.home, '1', '0'], { evidence: alias });
  assert.equal(linked.result.status, 2); assert.equal(linked.data.evidenceComplete, false);
  const traversal = f.run('before', [f.base, f.home, '1', '0'], { project: f.repo + sep + '..' + sep + 'project' });
  assert.equal(traversal.result.status, 2); assert.equal(traversal.data.evidenceComplete, false);
  if (process.platform !== 'win32') {
    const publicDir = join(f.home, 'public'); await mkdir(publicDir, { mode: 0o755 });
    assert.equal(f.run('before', [f.base, f.home, '1', '0'], { evidence: publicDir }).result.status, 2);
  }
});

test('native Git failures retain exact exit, safe argv and captured stderr', async t => {
  const f = await fixture(t);
  const failed = f.run('before', ['not-a-real-revision', f.home, '1', '0']);
  assert.equal(failed.result.status, 2); assert.equal(failed.data.evidenceComplete, true); noAuthority(failed.data);
  const directory = dirname(failed.data.report), full = await f.report(failed.data);
  const command = JSON.parse(await readFile(join(directory, String(full.commandCount).padStart(4, '0') + '-command.json'), 'utf8'));
  assert.equal(command.nativeExit, 128);
  assert.ok(command.command.includes('--no-lazy-fetch')); assert.ok(command.command.includes('--no-replace-objects'));
  assert.ok(command.command.includes('--no-optional-locks'));
  assert.ok(command.command.some(value => value.toLowerCase() === 'core.hookspath=' + (process.platform === 'win32' ? 'nul' : '/dev/null')));
  const stderr = await readFile(command.stderr.path);
  assert.equal(sha(stderr), command.stderr.sha256); assert.ok(stderr.length > 0);
});

test('bootstrap and cloud placement failures never claim complete safe evidence', async t => {
  const f = await fixture(t), ordinary = join(f.home, 'not-a-project'); await mkdir(ordinary);
  const badProject = f.run('before', [f.base, f.home, '1', '0'], { project: ordinary });
  assert.equal(badProject.result.status, 2); assert.equal(badProject.data.evidenceComplete, false);
  assert.equal(badProject.data.bootstrapNativeStatuses[0].nativeExit, 128); noAuthority(badProject.data);
  const cloud = join(f.home, 'Library', 'CloudStorage', 'synthetic'); await mkdir(cloud, { recursive: true, mode: 0o700 });
  const cloudEvidence = f.run('before', [f.base, f.home, '1', '0'], { evidence: cloud });
  assert.equal(cloudEvidence.result.status, 2); assert.equal(cloudEvidence.data.evidenceComplete, false);
  assert.match(cloudEvidence.data.error, /Cloud-managed/);
});

test('concurrent capture preserves both streams and native failures, with explicit limit/timeout evidence', async t => {
  const f = await fixture(t);
  const program = `import importlib.util,json,sys\ns=importlib.util.spec_from_file_location('steward',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)\ne=m.Evidence(sys.argv[2]);results=[]\nfor code,timeout,limit in [("import sys;sys.stdout.buffer.write(b'o'*100000);sys.stderr.buffer.write(b'e'*100000);sys.exit(7)",5,200000),("import sys;sys.stdout.buffer.write(b'x'*200000)",5,4096),("import time;time.sleep(10)",0.05,4096)]:\n r=m.capture_process([sys.executable,'-c',code],timeout=timeout,limit=limit);e.command(r);results.append({k:r[k] for k in ['nativeExit','limitExceeded','timeout','drainIncomplete']})\ntry:m.Git().run(sys.argv[3],'worktree','remove','--','forbidden')\nexcept m.InspectionError:denied=True\nelse:denied=False\nprint(json.dumps({'root':str(e.root),'results':results,'mutationDenied':denied}))`;
  const r = spawnSync(PYTHON, ['-I', '-B', '-c', program, TOOL, f.evidence, f.repo], { encoding: 'utf8', timeout: 15000 });
  assert.equal(r.status, 0, r.stderr); const data = JSON.parse(r.stdout);
  assert.equal(data.results[0].nativeExit, 7); assert.equal(data.results[0].drainIncomplete, false);
  assert.deepEqual(await readFile(join(data.root, '0001-stdout.bin')), Buffer.alloc(100000, 'o'));
  assert.deepEqual(await readFile(join(data.root, '0001-stderr.bin')), Buffer.alloc(100000, 'e'));
  assert.equal(data.results[1].limitExceeded, true); assert.equal(data.results[2].timeout, true); assert.equal(data.mutationDenied, true);
});

test('capture deadline retires descendants holding inherited pipes after the native parent exits', async t => {
  const f = await fixture(t);
  const native = `import subprocess,sys\np=subprocess.Popen([sys.executable,'-c','import time;time.sleep(10)'],stdout=sys.stdout,stderr=sys.stderr)\nprint(p.pid,flush=True)\nsys.exit(0)`;
  const program = `import importlib.util,json,sys\ns=importlib.util.spec_from_file_location('steward',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)\ne=m.Evidence(sys.argv[2]);r=m.capture_process([sys.executable,'-c',sys.argv[3]],timeout=0.5,limit=4096);e.command(r)\nprint(json.dumps({'root':str(e.root),**{k:r[k] for k in ['nativeExit','timeout','drainIncomplete','wallSeconds','spawnError','containment']}}))`;
  const r = spawnSync(PYTHON, ['-I', '-B', '-c', program, TOOL, f.evidence, native], { encoding: 'utf8', timeout: 8000 });
  assert.equal(r.status, 0, r.stderr); const data = JSON.parse(r.stdout);
  assert.equal(data.nativeExit, 0); assert.equal(data.timeout, true); assert.equal(data.spawnError, null);
  assert.equal(data.drainIncomplete, false); assert.ok(data.wallSeconds < 2.5, JSON.stringify(data));
  assert.equal(data.containment.terminationRequested, true);
  assert.equal(data.containment.terminationNativeStatus, 0);
  assert.equal(data.containment.activeAtEnd, 0); assert.equal(data.containment.retirementVerified, true);
  const command = JSON.parse(await readFile(join(data.root, '0001-command.json'), 'utf8'));
  assert.equal(command.nativeExit, 0); assert.equal(command.timeout, true);
  assert.match(await readFile(command.stdout.path, 'utf8'), /^\d+\r?\n$/);
  assert.ok((await readFile(command.control.path, 'utf8')).includes('"nativeExit": 0'));
});

test('partial evidence persistence never becomes a complete-evidence claim', async t => {
  const f = await fixture(t);
  const program = `import importlib.util,sys\ns=importlib.util.spec_from_file_location('steward',sys.argv[1]);m=importlib.util.module_from_spec(s);s.loader.exec_module(m)\noriginal=m.os.open\nfailed=False\ndef adverse(path,*args,**kwargs):\n global failed\n if str(path).endswith('-stderr.bin') and not failed:\n  failed=True\n  raise OSError('synthetic evidence write refusal')\n return original(path,*args,**kwargs)\nm.os.open=adverse\nsys.exit(m.main(['--project',sys.argv[2],'--evidence-dir',sys.argv[3],'before',sys.argv[4],sys.argv[5],'1','0']))`;
  const result = spawnSync(PYTHON, ['-I', '-B', '-c', program, TOOL, f.repo, f.evidence, f.base, f.home], { encoding: 'utf8', env: f.env, timeout: 15000 });
  assert.equal(result.status, 2, result.stderr);
  const data = JSON.parse(result.stdout); noAuthority(data);
  assert.equal(data.evidenceComplete, false); assert.match(data.error, /synthetic evidence write refusal/);
  assert.equal((await f.report(data)).evidenceComplete, false);
});
