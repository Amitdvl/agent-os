import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { assess, parseMac, parseWindows } from '../bootstrap/memory.mjs';

const MiB = 1024 ** 2;
const cli = fileURLToPath(new URL('../bootstrap/cli.mjs', import.meta.url));
const floors = { minAvailableMiB: 512, minCommitMiB: 1024 };

// Independent counter fixtures avoid generating host pressure or changing settings.
function windows(overrides = {}) {
  return parseWindows({ availableBytes: 2048 * MiB, commitLimitBytes: 8192 * MiB,
    committedBytes: 4096 * MiB, processes: [], ...overrides });
}

function mac({ pressure = '1\n', swapouts = 20, ...overrides } = {}) {
  return parseMac({ pressure, total: '17179869184\n',
    vm: `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                               40000.
Pages active:                            120000.
Pages inactive:                           50000.
Pages speculative:                         1000.
Pages wired down:                         60000.
Pages occupied by compressor:             20000.
Swapins:                                    100.
Swapouts:                                   ${swapouts}.
`,
    swap: 'total = 1024.00M  used = 256.00M  free = 768.00M  (encrypted)\n',
    ps: '  100 1 2048 /usr/bin/node\n', ...overrides });
}

test('Windows admission needs both independent counters and every sample', () => {
  assert.equal(windows().platform, 'win32');
  assert.equal(assess([windows()]).state, 'observe');
  assert.equal(assess([windows()], floors).state, 'within');
  const physicalLow = windows({ availableBytes: 512 * MiB - 1 });
  const commitLow = windows({ committedBytes: 7168 * MiB + 1 });
  for (const sample of [physicalLow, commitLow]) {
    assert.equal(assess([sample, windows()], floors).state, 'defer');
    assert.equal(assess([windows(), sample], floors).state, 'defer');
  }
  const boundary = windows({ availableBytes: 512 * MiB, committedBytes: 7168 * MiB });
  assert.equal(assess([boundary], floors).state, 'within');
});

test('Windows floors can be requested independently', () => {
  assert.equal(assess([windows({ availableBytes: 1 })], { minCommitMiB: 1024 }).state, 'within');
  assert.equal(assess([windows({ committedBytes: 8192 * MiB })], { minAvailableMiB: 512 }).state, 'within');
});

test('mandatory Windows counters reject nonfinite, negative and inconsistent values', () => {
  for (const field of ['availableBytes', 'commitLimitBytes', 'committedBytes']) {
    for (const value of [undefined, NaN, Infinity, -1, '4096']) {
      assert.throws(() => windows({ [field]: value }), `${field}: ${String(value)}`);
    }
  }
  assert.throws(() => windows({ committedBytes: 8192 * MiB + 1 }));
});

test('macOS normal is observation, never a Windows floor grant', () => {
  const snapshot = mac();
  assert.equal(snapshot.platform, 'darwin');
  assert.equal(assess([snapshot]).state, 'observe');
  for (const options of [floors, { minAvailableMiB: 1 }, { minCommitMiB: 1 }]) {
    assert.equal(assess([snapshot], options).state, 'unknown');
  }
});

test('macOS warning, critical and swapout growth defer across all samples', () => {
  for (const pressure of ['2\n', '4\n']) {
    assert.equal(assess([mac({ pressure }), mac()]).state, 'defer');
    assert.equal(assess([mac(), mac({ pressure })]).state, 'defer');
  }
  assert.equal(assess([mac({ swapouts: 20 }), mac({ swapouts: 21 })]).state, 'defer');
  assert.equal(assess([mac({ swapouts: 20 }), mac({ swapouts: 20 })]).state, 'observe');
});

test('counter resets and mixed platforms cannot qualify a sample window', () => {
  assert.equal(assess([mac({ swapouts: 20 }), mac({ swapouts: 19 })]).state, 'unknown');
  assert.equal(assess([mac(), windows()]).state, 'unknown');
  assert.equal(assess([windows(), mac()], floors).state, 'unknown');
});

test('macOS units retain compressed, swap and process memory as distinct byte counts', () => {
  const snapshot = mac();
  assert.equal(snapshot.compressedBytes, 20000 * 16384);
  assert.equal(snapshot.swapUsedBytes, 256 * MiB);
  assert.equal(snapshot.groups.find(group => group.image === 'node').bytes, 2048 * 1024);
});

test('unknown macOS pressure and missing mandatory counters cannot grant', () => {
  for (const pressure of ['0\n', '3\n', 'normal\n', '']) {
    let snapshot;
    try { snapshot = mac({ pressure }); } catch { continue; }
    assert.equal(assess([snapshot]).state, 'unknown');
  }
  for (const overrides of [{ vm: 'not vm_stat' }, { total: '' }, { total: '-1' },
    { swap: 'unavailable' }]) {
    assert.throws(() => mac(overrides));
  }
});

test('snapshots disclose executable basenames without paths or command arguments', () => {
  const marker = 'PRIVATE-OWNER-MARKER';
  const samples = [
    windows({ processes: [{ pid: 100, ppid: 1, name: `C:\\Users\\${marker}\\tool.exe`,
      bytes: 4 * MiB, commandLine: marker, username: marker }] }),
    mac({ ps: ` 100 1 4096 /Users/${marker}/Tool.app/Contents/MacOS/tool\n` }),
  ];
  for (const sample of samples) {
    const text = JSON.stringify(sample);
    assert.doesNotMatch(text, /PRIVATE-OWNER-MARKER|Users[\\/]|Contents[\\/]MacOS/);
    assert.match(text, /tool/i);
  }
});

test('empty samples and invalid assessment floors do not grant admission', () => {
  assert.equal(assess([]).state, 'unknown');
  for (const value of [-1, 0, NaN, Infinity, '512']) {
    for (const key of ['minAvailableMiB', 'minCommitMiB']) {
      let result;
      try { result = assess([windows()], { [key]: value }); } catch { continue; }
      assert.equal(result.state, 'unknown');
    }
  }
});

// Invoke only the public finite read command, with no shell or background work.
function invoke(args) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, [cli, 'memory', ...args], {
    encoding: 'utf8', env, timeout: 30000, maxBuffer: 256 * 1024,
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  return result;
}

test('public CLI rejects out-of-range, duplicate and unknown options', () => {
  for (const args of [['--samples', '0'], ['--samples', '11'], ['--samples', '1.5'],
    ['--interval-ms', '99'], ['--interval-ms', '2001'], ['--samples'],
    ['--samples', '1', '--samples', '1'], ['--min-commit-mib', '0'],
    ['--min-available-mib', '-1'], ['--PRIVATE-ARG-MARKER']]) {
    const result = invoke([...args, '--json']);
    assert.equal(result.status, 2, `Expected argument rejection: ${args.join(' ')}`);
    assert.doesNotMatch(result.stdout + result.stderr, /PRIVATE-ARG-MARKER/);
  }
});

test('public CLI safe native sample returns JSON with its actual state and matching exit', () => {
  const result = invoke(['--json', '--samples', '1', '--interval-ms', '100']);
  const report = JSON.parse(result.stdout);
  const exits = { observe: 0, within: 0, defer: 75, unknown: 2 };
  assert.ok(Object.hasOwn(exits, report.state));
  assert.equal(result.status, exits[report.state]);
  if (process.platform === 'win32' || process.platform === 'darwin') {
    assert.equal(report.platform, process.platform);
    assert.equal(report.samples.length, 1);
    assert.equal(report.samples[0].platform, process.platform);
  } else {
    assert.equal(result.status, 2);
    assert.equal(report.state, 'unknown');
  }
  assert.doesNotMatch(result.stdout, /(?:[A-Za-z]:\\Users\\|\/Users\/|CommandLine|commandLine|argv|username)/);
});

test('Mac helper grouping identifies direct Node children without grouping unrelated Node jobs', () => {
  const snapshot = mac({ ps: ' 100 1 4096 /usr/bin/XcodeBuildMCP\n 101 100 2048 node\n 102 1 4096 node\n' });
  assert.deepEqual(snapshot.groups.find(g => g.image === 'XcodeBuildMCP (Node)'),
    { image: 'XcodeBuildMCP (Node)', bytes: 2 * MiB, count: 1 });
  assert.equal(snapshot.groups.find(g => g.image === 'node').count, 1);
  assert.doesNotMatch(JSON.stringify(snapshot), /parent|pid|usr/);
});

test('Mac helper IDs classify matching Node and npm names only and remain private', () => {
  const snapshot = mac({ ps: ' 101 1 1024 node\n 102 101 2048 node\n 103 1 4096 npm\n 104 1 2048 git\n 105 1 2048 node\n',
    related: new Set(['101', '102', '103', '104', '106']) });
  assert.deepEqual(snapshot.groups.find(g => g.image === 'XcodeBuildMCP (Node)'),
    { image: 'XcodeBuildMCP (Node)', bytes: 7 * MiB, count: 3 });
  assert.equal(snapshot.groups.find(g => g.image === 'node').count, 1);
  assert.equal(snapshot.groups.find(g => g.image === 'git').count, 1);
  assert.doesNotMatch(JSON.stringify(snapshot), /parent|pid|related/);
});

test('Mac truncated Node titles never disclose suffixes, including for unmatched tasks', () => {
  const snapshot = mac({ ps: ' 201 1 1024 node PRIVATE1\n 202 201 2048 node /PRIVATE2\n 203 1 4096 npm exec PRIVATE3\n 204 1 2048 node PRIVATE4\n 205 1 2048 nodemon\n',
    related: new Set(['201', '202', '203', '205']) });
  assert.equal(snapshot.groups.find(g => g.image === 'XcodeBuildMCP (Node)').count, 3);
  assert.equal(snapshot.groups.find(g => g.image === 'node').count, 1);
  assert.equal(snapshot.groups.find(g => g.image === 'nodemon').count, 1);
  assert.doesNotMatch(JSON.stringify(snapshot), /PRIVATE|exec/);
});
