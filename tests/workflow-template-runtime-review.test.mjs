import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, cp, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const runtime = fileURLToPath(new URL('../templates/workflows/autonomous-delivery/1.0.0/', import.meta.url));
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
  const sandbox = await mkdtemp(join(tmpdir(), 'workflow-runtime-review-'));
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
  assert.equal(before.files[file] === after.files[file], false);
  assert.equal(Object.keys(after.files).length, 4);
});
