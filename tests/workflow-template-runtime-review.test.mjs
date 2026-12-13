import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtemp, cp, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

const root = fileURLToPath(new URL('../', import.meta.url));
const catalog = JSON.parse(await readFile(join(root, 'manifest/workflow-templates.json'), 'utf8'));
const template = catalog.templates.find(item => item.id === 'autonomous-delivery');
const definition = template.versions.find(item => item.version === template.latest);
const runtime = resolve(root, definition.root);
const python = process.platform === 'win32' ? 'python' : 'python3';
function harness(lines, args = []) {
  const r = spawnSync(python, ['-I', '-B', '-c', lines.join('\n'), runtime, ...args],
    { encoding: 'utf8', timeout: 20000 });
  assert.equal(r.error, undefined, r.error?.message);
  assert.equal(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}
const prelude = ['import json, sys', 'sys.path.insert(0, sys.argv[1])', 'import worker_slots'];

test('POSIX accounting excludes its own observation process', () => {
  const result = harness([...prelude,
    "worker_slots.os.name = 'posix'",
    'seen = {}',
    'def simulated_ps(argv, **kwargs):',
    '    seen.update(kwargs)',
    '    rows = "9876 S\\n"',
    "    if not kwargs.get('start_new_session'): rows += '9876 R\\n'",
    '    return rows',
    'worker_slots.subprocess.check_output = simulated_ps',
    "print(json.dumps({'active':worker_slots.active(9876),'isolated':seen.get('start_new_session',False)}))"]);
  assert.equal(result.active, 1, 'Accounting must exclude its own ps observer');
  assert.equal(result.isolated, true);
});

test('runtime profiles reject missing qualification and unsupported concurrency before launch', () => {
  const result = harness([...prelude,
    'out = []',
    'for value in [',
    "  {'enabled': False},",
    "  {'enabled':True,'physicalGiB':1,'commitGiB':1,'slots':1,'timeoutSeconds':10,'runtimeHash':'0'*64},",
    "  {'enabled':True,'physicalGiB':True,'commitGiB':1,'slots':1,'timeoutSeconds':10,'runtimeHash':'0'*64,'qualification':{'by':'peer','reference':'synthetic','scope':'bounded'}},",
    "  {'enabled':True,'physicalGiB':1,'commitGiB':1,'slots':2,'timeoutSeconds':10,'runtimeHash':'0'*64,'qualification':{'by':'peer','reference':'synthetic','scope':'bounded'}}]:",
    "    worker_slots.settings = lambda: {'schemaVersion':1,'profiles':{'guard':value}}",
    "    try: worker_slots.profile('guard'); out.append('admitted')",
    '    except ValueError as exc: out.append(str(exc))',
    'print(json.dumps(out))']);
  assert.equal(result.length, 4);
  assert.ok(result.every(text => text !== 'admitted'));
  assert.match(result[0], /qualify/);
  assert.match(result[1], /qualification/);
  assert.match(result[2], /bound/);
  assert.match(result[3], /exclusive/);
});

test('macOS admission uses a resource estimate and refuses unreadable swap accounting', () => {
  const result = harness([...prelude,
    "worker_slots.os.name = 'posix'",
    "worker_slots.sys.platform = 'darwin'",
    'vm = "Mach Virtual Memory Statistics: (page size of 16384 bytes)\\nPages free: 100.\\nPages inactive: 200.\\nPages speculative: 50.\\nPages active: 900.\\n"',
    'def read(argv, **kwargs):',
    "    return vm if argv[0]=='vm_stat' else 'total = 128.00M used = 32.00M free = 96.00M (encrypted)'",
    'worker_slots.subprocess.check_output = read',
    'physical, estimate = worker_slots.memory()',
    "def bad(argv, **kwargs): return vm if argv[0]=='vm_stat' else 'unavailable'",
    'worker_slots.subprocess.check_output = bad',
    'try: worker_slots.memory(); failure = None',
    'except ValueError as exc: failure = str(exc)',
    "print(json.dumps({'physical':physical,'estimate':estimate,'failure':failure}))"]);
  assert.equal(result.physical, 16384 * 350);
  assert.equal(result.estimate, result.physical + 96 * 1024 ** 2);
  assert.match(result.failure, /available swap/);
});

test('controller identity binds runtime configuration bytes as well as executable code', async t => {
  const sandbox = await realpath(await mkdtemp(join(tmpdir(), 'workflow-runtime-review-')));
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  await cp(runtime, sandbox, { recursive: true });
  const code = ['import json, sys', 'sys.path.insert(0, sys.argv[2])', 'import worker_slots',
    'print(json.dumps(worker_slots.controller_identity()))'];
  const before = harness(code, [sandbox]);
  const file = join(sandbox, 'runtime.json');
  const config = JSON.parse(await readFile(file, 'utf8'));
  config.profiles.syntax.physicalGiB += 1;
  await writeFile(file, JSON.stringify(config));
  const after = harness(code, [sandbox]);
  assert.notDeepEqual(before.files, after.files);
  assert.equal(Object.hasOwn(before.files, file), true);
  assert.equal(Object.hasOwn(after.files, file), true);
  assert.notEqual(before.files[file], after.files[file]);
  assert.equal(Object.keys(after.files).length, 4);
});

test('Windows short path accepts the fixed runtime while preserving the published regression',
  { skip: process.platform !== 'win32' ? 'Requires actual GetShortPathNameW' :
    template.latest === '1.0.0' ? 'Awaiting promoted fixed runtime version' : false }, async t => {
  const sandbox = await realpath(await mkdtemp(join(tmpdir(), 'workflow-short-path-regression-')));
  t.after(() => rm(sandbox, { recursive: true, force: true }));
  const alias = harness(['import ctypes as c,json,sys',
    'get_short = c.windll.kernel32.GetShortPathNameW',
    'get_short.argtypes = [c.c_wchar_p,c.c_wchar_p,c.c_uint]',
    'get_short.restype = c.c_uint',
    'buffer = c.create_unicode_buffer(32768)',
    'count = get_short(sys.argv[2],buffer,len(buffer))',
    "if not count or count >= len(buffer): raise c.WinError()",
    "print(json.dumps({'path':buffer.value}))"], [sandbox]).path;
  assert.notEqual(alias.toLowerCase(), sandbox.toLowerCase(),
    'This regression requires an actual distinct Windows short-path alias');
  assert.equal(await realpath(alias), sandbox);
  const old = join(sandbox, '.agents/published');
  const current = join(sandbox, '.agents/current');
  await cp(resolve(root, template.versions.find(item => item.version === '1.0.0').root), old, { recursive: true });
  await cp(runtime, current, { recursive: true });
  const baseline = {
    old: await readFile(join(old, 'runtime.json')),
    current: await readFile(join(current, 'runtime.json')),
  };
  const git = (...args) => execFileSync('git', args, { cwd: sandbox, encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  git('add', '.'); git('commit', '-qm', 'immutable and current runtime fixture');
  const cli = (directory, ...args) => {
    const child = spawnSync(python, ['-B', join(directory, 'worker.py'), ...args],
      { cwd: alias, encoding: 'utf8', timeout: 20000, windowsHide: true });
    assert.equal(child.error, undefined, child.error?.message);
    let data; try { data = JSON.parse(child.stdout); } catch { data = child.stderr; }
    return { code: child.status, data, stderr: child.stderr };
  };
  assert.equal(cli(old, 'rules').code, 0);
  const prior = cli(old, 'activate', '--by', 'lead', '--note', 'published regression');
  assert.equal(prior.code, 2, JSON.stringify(prior));
  assert.match(prior.stderr, /checkout root/);
  const activated = cli(current, 'activate', '--by', 'lead', '--note', 'current alias regression');
  assert.equal(activated.code, 0, JSON.stringify(activated));
  assert.equal(activated.data.enabled, true);
  assert.equal(cli(current, 'rules').code, 0);
  const listed = cli(current, 'list');
  assert.equal(listed.code, 0, JSON.stringify(listed));
  assert.deepEqual(listed.data, []);
  assert.equal(cli(current, 'pause', '--by', 'lead', '--note', 'fixture complete').code, 0);
  assert.deepEqual(await readFile(join(old, 'runtime.json')), baseline.old);
  assert.deepEqual(await readFile(join(current, 'runtime.json')), baseline.current);
  assert.equal(git('status', '--porcelain'), '');
});

test('POSIX guard timeout holds its reservation until the surviving child drains',
  { skip: process.platform === 'win32' ? 'Requires actual POSIX process groups' : false }, async t => {
  const sandbox = await mkdtemp(join(tmpdir(), 'workflow-posix-timeout-'));
  const files = join(sandbox, '.agents/workflows/autonomous-delivery');
  let result;
  const waitForDrain = async () => {
    if (!result?.data?.evidence) return;
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
      try {
        return JSON.parse(await readFile(join(result.data.evidence, 'drained.json'), 'utf8'));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }
    assert.fail('Known bounded fixture child did not drain');
  };
  t.after(async () => { await waitForDrain(); await rm(sandbox, { recursive: true, force: true }); });
  await cp(runtime, files, { recursive: true });
  const git = (...args) => execFileSync('git', args, { cwd: sandbox, encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  const hash = value => createHash('sha256').update(value).digest('hex');
  const config = JSON.parse(await readFile(join(files, 'runtime.json'), 'utf8'));
  config.profiles.guard = { enabled: true, runtimeHash: hash(await readFile('/bin/sh')),
    physicalGiB: 1, commitGiB: 1, slots: 1, timeoutSeconds: 1,
    qualification: { by: 'independent-fixture', reference: 'disposable test', scope: 'one bounded sleep' } };
  await writeFile(join(files, 'runtime.json'), JSON.stringify(config));
  const script = join(sandbox, 'timeout.sh');
  await writeFile(script, 'sleep 5 &\nwait\n');
  git('add', '.'); git('commit', '-qm', 'bounded timeout fixture');
  const head = git('rev-parse', 'HEAD');
  const cli = (...args) => {
    const child = spawnSync(python, ['-B', join(files, 'worker.py'), ...args],
      { cwd: sandbox, encoding: 'utf8', timeout: 20000, detached: true });
    assert.equal(child.error, undefined, child.error?.message);
    let data; try { data = JSON.parse(child.stdout); } catch { data = child.stderr; }
    return { code: child.status, data, stderr: child.stderr };
  };
  assert.equal(cli('activate', '--by', 'lead', '--note', 'disposable fixture').code, 0);
  result = cli('run', 'guard', 'timeout.sh', '--by', 'fixture', '--head', head,
    '--sha256', hash(await readFile(script)), '--shell', '/bin/sh');
  assert.equal(result.code, 2, JSON.stringify(result));
  assert.equal(result.data.state, 'inspect');
  assert.equal(result.data.childExit, null);
  const receipt = JSON.parse(await readFile(join(result.data.evidence, 'result.json'), 'utf8'));
  assert.equal(receipt.state, 'inspect');
  assert.match(receipt.error, /timed out/);
  const queue = cli('slots').data.queue;
  assert.equal(queue.length, 1);
  assert.equal(queue[0][4], 'inspect');
  const token = queue[0][0];
  const recovery = cli('recover', token, '--by', 'lead', '--note', 'must not release live child',
    '--evidence', 'timeout.sh');
  assert.equal(recovery.code, 2);
  assert.match(recovery.stderr, /Live wrapper or descendants/);
  const drained = await waitForDrain();
  assert.equal(drained.token, token);
  assert.equal(cli('slots').data.queue[0][4], 'inspect', 'Drain alone must not erase unqualified execution');
});
