import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, cp, readFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

test('published workflow preserves independent handoffs and frozen claim release', async t => {
  const catalog = JSON.parse(await readFile(join(root, 'manifest/workflow-templates.json'), 'utf8'));
  const entry = catalog.templates.find(item => item.id === 'autonomous-delivery');
  const release = entry.versions.find(item => item.version === entry.latest);
  const area = await realpath(await mkdtemp(join(tmpdir(), 'workflow-handoff-contracts-')));
  t.after(() => rm(area, { recursive: true, force: true }));
  await cp(join(root, release.root), area, { recursive: true });
  const predecessor = entry.versions.find(item => item.version === '1.0.1');
  const legacy = join(area, 'legacy');
  await cp(join(root, predecessor.root), legacy, { recursive: true });
  const harness = join(area, 'independent-handoffs.py');
  await cp(join(root, 'tests/fixtures/workflow-handoffs-independent.py'), harness);
  const python = process.platform === 'win32' ? 'python' : 'python3';
  const result = spawnSync(python, ['-I', '-B', harness, '-v'], {
    cwd: area, encoding: 'utf8', timeout: 300000, windowsHide: true,
    env: { ...process.env, PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1',
      WORKER_HANDOFF_CLI: join(area, 'worker.py'),
      WORKER_HANDOFF_LEGACY_CLI: join(legacy, 'worker.py') },
  });
  assert.equal(result.error, undefined, result.error?.message);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stderr, /\bOK\b/);
});
