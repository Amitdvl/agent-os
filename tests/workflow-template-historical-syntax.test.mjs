import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync, realpathSync, linkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pythonExecutable } from './portable-test-support.mjs';

const hash = data => createHash('sha256').update(data).digest('hex');
const templates = fileURLToPath(new URL('../templates/workflows/autonomous-delivery/', import.meta.url));
const run = (cwd, program, args) => execFileSync(program, args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 30000 }).trim();

for (const scenario of ['retained', 'retired legacy', 'retired mismatched blob', 'exit', 'childExit', 'remainingChildren']) test('historical integration with ' + scenario + ' input', t => {
  const retired = scenario.startsWith('retired');
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'historical-syntax-')));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const author = join(dir, 'author'), target = join(dir, 'target'), old = join(dir, 'old'), current = join(dir, 'current');
  const git = (cwd, ...args) => run(cwd, 'git', ['-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid', ...args]);
  mkdirSync(target);
  git(target, 'init', '-q', '--initial-branch=main');
  git(target, 'config', 'core.autocrlf', 'true');
  git(target, 'commit', '--allow-empty', '-qm', 'base');
  git(target, 'worktree', 'add', '-qb', 'produce', author, 'HEAD');
  cpSync(join(templates, '2.1.0'), old, { recursive: true });
  cpSync(join(templates, '2.2.0'), current, { recursive: true });
  // Model the legacy three-file identity only inside the disposable original controller.
  const slots = join(old, 'worker_slots.py');
  if (retired) writeFileSync(slots, readFileSync(slots, 'utf8').replace(', SETTINGS, Path(sys.executable)', ', Path(sys.executable)'));
  const config = join(current, 'runtime.json');
  writeFileSync(config, JSON.stringify({ ...JSON.parse(readFileSync(config)), handoffPolicy: { designationActors: ['lead'], receivers: ['peer'] } }));
  const python = pythonExecutable();
  const ctl = (folder, cwd, verb, by, options, expected = 0) => {
    const args = ['-B', join(folder, 'worker.py'), verb, 'fixture', '--by', by, '--note', 'Reviewed fixture', ...options];
    const r = spawnSync(python, args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 30000 });
    assert.equal(r.status, expected, r.stderr + r.stdout);
    return r.stderr;
  };
  const source = join(author, 'code.js'), input = scenario === 'retired mismatched blob' ? 'void 0;\r\n' : 'void 0;\n';
  const proof = join(dir, 'proof'); writeFileSync(proof, 'Fixture evidence');
  ctl(old, author, 'open', 'lead', ['--kind', 'code', '--extra', 'syntax', '--paths', 'code.js']);
  writeFileSync(source, input);
  git(author, 'add', 'code.js'); git(author, 'commit', '-qm', 'source');
  const head = git(author, 'rev-parse', 'HEAD');
  ctl(old, author, 'freeze', 'lead', []);
  const identity = JSON.parse(run(old, python, ['-B', '-c', 'import worker_slots,json;print(json.dumps(worker_slots.controller_identity()))']));
  assert.equal(Object.keys(identity.files).length, retired ? 3 : 4);
  const pin = join(dir, 'identity.json'); writeFileSync(pin, JSON.stringify(identity));
  const token = 'a'.repeat(32), result = join(target, '.git', 'worker-flow', token);
  mkdirSync(result);
  const runtime = realpathSync.native(process.execPath);
  const command = [runtime, '--max-old-space-size=128', '--max-semi-space-size=4', '--check', source];
  const check = spawnSync(runtime, command.slice(1), { cwd: author, windowsHide: true, timeout: 30000 });
  assert.equal(check.status, 0);
  const streams = {};
  for (const key of ['stdout','stderr']) {
    writeFileSync(join(result, key + '.log'), check[key]);
    streams[key + '.log'] = hash(check[key]);
  }
  const data = { token, owner:'lead', root:author, mode:'syntax', head, file:source, sha256:hash(input), runtime,
    runtimeHash:hash(readFileSync(runtime)), command, controller:identity, streams, state:'finished', exit:0, childExit:0, remainingChildren:0 };
  const malformed = ['exit', 'childExit', 'remainingChildren'].includes(scenario);
  // Older recorders accepted JSON false as zero. Bind the actual malformed bytes.
  if (malformed) data[scenario] = false;
  writeFileSync(join(result, 'result.json'), JSON.stringify(data));
  writeFileSync(join(result, 'drained.json'), JSON.stringify({token, finished:1}));
  const flags = ['--historical-syntax-identity', pin, '--identity-sha256', hash(readFileSync(pin))];
  const syntax = ['--gate', 'syntax', '--run', token];
  assert.match(ctl(current, author, 'record', 'lead', syntax, 2), /Controller changed/);
  ctl(current, author, 'record', 'lead', [...syntax, ...flags], 2);
  ctl(old, author, 'record', 'lead', syntax);
  for (const gate of ['focused','consumer']) ctl(old, author, 'record', 'lead', ['--gate',gate,'--file',proof,'--exit','0']);
  ctl(old, author, 'request', 'lead', ['--peer','tester']);
  ctl(old, author, 'review', 'tester', ['pass','--file',proof]);
  ctl(old, author, 'submit', 'lead', []);
  git(target, 'merge', '--ff-only', head);
  const integrate = (extra = flags, expected = 2, cwd = target) => ctl(current, cwd, 'integrate', 'peer', ['--commit',head,...extra], expected);
  const history = () => JSON.parse(run(target, python, ['-B',join(current,'worker.py'),'history','fixture']));
  ctl(current, target, 'designate', 'lead', ['--target',target,'--file',proof,'--peer','peer','--actions','integrate,accept']);
  integrate();
  ctl(current, target, 'acknowledge', 'peer', ['--file',proof]);
  const before = history();
  ctl(current, target, 'integrate', 'lead', ['--commit', head, ...flags], 2);
  integrate(flags.slice(0, 2));
  const wrong = join(dir, 'unqualified.json');
  writeFileSync(wrong, JSON.stringify({ ...identity, files: {} }));
  integrate([flags[0], wrong, flags[2], hash(readFileSync(wrong))]);
  assert.match(integrate([]), /Controller changed/);
  integrate(flags, 2, author);
  integrate([...flags.slice(0,-1),'0'.repeat(64)]);
  if (malformed) {
    assert.match(integrate(), /integer zero/);
    assert.deepEqual(history(), before);
    return;
  }
  if (retired) {
    // Keep the common Git store and retire the original source path.
    renameSync(source, join(dir, 'retained-input'));
    linkSync(join(dir, 'retained-input'), source);
    integrate();
    rmSync(source);
    assert.match(integrate(), /Author checkout still exists/);
    renameSync(author, join(dir, 'retired'));
    if (scenario === 'retired mismatched blob') {
      assert.match(integrate(), /Historical Git bytes changed/);
      assert.deepEqual(history(), before);
      return;
    }
    assert.notEqual(hash(readFileSync(join(target, 'code.js'))), data.sha256);
  } else {
    writeFileSync(source, 'different'); assert.match(integrate(), /Original input changed/); writeFileSync(source, input);
  }
  for (const path of [slots, join(result,'stdout.log'), join(result,'drained.json'),join(result,'result.json'),join(target,'code.js'),proof]) {
    const bytes = readFileSync(path);
    writeFileSync(path, '{}'); integrate(); writeFileSync(path, bytes);
  }
  const drain = join(result, 'drained.json'), saved = readFileSync(drain);
  for (const value of ['true', 'false', '0', '-1', 'NaN', 'Infinity', '1e999', 'null', '"1"']) {
    writeFileSync(drain, '{"token":"' + token + '","finished":' + value + '}');
    assert.match(integrate(), /Invalid drain timestamp/);
  }
  writeFileSync(drain, saved);
  // Change only a private in-memory copy of the original proof.
  run(target, python, ['-B', '-c', [
    'import sys,json',
    'sys.path.insert(0,sys.argv[1])',
    'import worker',
    'row=json.loads(sys.argv[2])',
    'for value in (False, True, 0.0, 1, None, "0"):',
    ' row["proofs"]["syntax"]["exit"]=value',
    ' try: worker.frozen_evidence(row, (json.loads(sys.argv[3]),row["head"]))',
    ' except ValueError as e: assert "integer zero" in str(e), str(e)',
    ' else: raise AssertionError(value)',
  ].join('\n'), current, JSON.stringify(before.at(-1).item), JSON.stringify(identity)]);
  assert.deepEqual(history(), before);
  integrate(flags, 0);
  const landed = history().at(-1).item;
  assert.equal(landed.status, 'integrated');
  assert.equal(landed.historicalSyntax.token, token);
  assert.deepEqual(landed.proofs, before.at(-1).item.proofs);
  assert.match(ctl(current,target,'accept','peer',['--file',proof],2), /Controller changed/);
  ctl(current,target,'accept','peer',['--file',proof,...flags],2);
  assert.equal(history().at(-1).item.status, 'integrated');
});
