import { spawn } from 'node:child_process';
import { mkdtemp, readdir } from 'node:fs/promises';
import { availableParallelism, constants, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Keep the ordinary entry point compact even when its caller has not read the
// routing guidance. Evidence capture owns raw logs, source identity and status.
const root = process.cwd();
const script = fileURLToPath(import.meta.url);
const args = process.argv.slice(2);
const full = args[0] === '--full';
if (full) args.shift();

async function execute(argv) {
  const child = spawn(process.execPath, argv, { cwd: root, stdio: 'inherit', windowsHide: true });
  const forwardInterrupt = () => child.kill('SIGINT');
  const forwardTerminate = () => child.kill('SIGTERM');
  process.on('SIGINT', forwardInterrupt);
  process.on('SIGTERM', forwardTerminate);
  try {
    return await new Promise(resolve => {
      child.once('error', error => { console.error(error); resolve(127); });
      child.once('close', (code, signal) => resolve(signal ? 128 + (constants.signals[signal] ?? 1) : code ?? 1));
    });
  } finally {
    process.removeListener('SIGINT', forwardInterrupt);
    process.removeListener('SIGTERM', forwardTerminate);
  }
}

if (full) {
  // Resolve the existing test glob without a shell on every supported host.
  const tests = (await readdir(join(root, 'tests'))).filter(name => name.endsWith('.test.mjs')).sort();
  // Node defaults to availableParallelism() - 1 test files. Limit wider hosts
  // to four workers; retain the lower native default on smaller hosts.
  const concurrency = availableParallelism() > 5 ? ['--test-concurrency=4'] : [];
  const status = await execute(['--experimental-strip-types', '--test',
    ...concurrency,
    'skills/skill-cleaner/scripts/skill-cleaner.test.ts', ...tests.map(name => `tests/${name}`)]);
  // Match the old && chain: Python runs only after successful Node tests, and
  // npm's trailing arguments remain arguments to the Python launcher script.
  process.exitCode = status || await execute(['scripts/run-python-tests.mjs', ...args]);
} else {
  // Unique, task-owned and outside the checkout; capture verifies Git/privacy
  // boundaries before execution and writes files with private creation modes.
  const store = await mkdtemp(join(tmpdir(), 'agent-os-tests-'));
  process.exitCode = await execute([
    fileURLToPath(new URL('../bootstrap/context/evidence/index.mjs', import.meta.url)),
    'capture', '--store', store, '--cwd', root, '--scope', 'agent-os-test-suite',
    ...['package.json', '.agent-context.json', '.github', 'bin', 'bootstrap', 'commands', 'docs',
      'manifest', 'policies', 'profiles', 'scripts', 'skills', 'templates', 'tests', 'README.md',
      '.gitattributes', '.gitignore'].flatMap(input => ['--input', input]),
    '--', process.execPath, script, '--full', ...args,
  ]);
}
