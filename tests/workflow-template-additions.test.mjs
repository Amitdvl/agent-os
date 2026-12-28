import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pythonExecutable } from './portable-test-support.mjs';

test('fresh additions require exact composition and reciprocal lost-response readback', t => {
  // Confine Git, SQLite and all injected transaction failures to the new physical fixture directory.
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'additions-')));
  t.after(() => {
    // Remove only the directory created by this test.
    rmSync(root, {recursive:true, force:true});
  });
  const worker = fileURLToPath(new URL('../templates/workflows/autonomous-delivery/2.4.0/worker.py', import.meta.url));
  const fixture = fileURLToPath(new URL('./fixtures/transfer-additions.py', import.meta.url));
  const result = spawnSync(pythonExecutable(), ['-B', fixture, worker, root],
    {windowsHide:true,encoding:'utf8',timeout:240000});
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /ordinary freeze passed/);
});
