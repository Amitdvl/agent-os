import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
function cli(args) {
  const result = spawnSync(process.execPath, [join(root, 'bootstrap/cli.mjs'), ...args], {
    cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
  });
  assert.equal(result.status, 0, result.stderr || result.stdout);
  return JSON.parse(result.stdout);
}

test('setup packages routed coordination and status assets byte-for-byte and replays unchanged', async t => {
  const temporary = await mkdtemp(join(tmpdir(), 'agent-os-context-package-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const home = join(temporary, 'home');
  const manifest = JSON.parse(await readFile(join(root, 'manifest/skills.json'), 'utf8'));
  const entry = manifest.skills.find(skill => skill.id === 'orchestration');
  const args = ['setup', '--home', home, '--packs', 'core', '--hosts', 'codex,claude-code', '--json'];
  const preview = cli(args);
  for (const host of ['.codex', '.claude']) {
    for (const file of entry.requiredFiles) {
      // Public plans redact the selected home to ~ and use native separators.
      const expected = `~/${host}/skills/orchestration/${file}`;
      assert.ok(preview.operations.some(operation => operation.path.replaceAll('\\', '/') === expected), expected);
    }
  }
  cli([...args, '--apply']);
  for (const host of ['.codex', '.claude']) {
    for (const file of entry.requiredFiles) {
      assert.deepEqual(await readFile(join(home, host, 'skills/orchestration', file)),
        await readFile(join(root, 'skills/orchestration', file)), file);
    }
  }
  const replay = cli(args);
  assert.equal(replay.conflicts, 0);
  const owned = replay.operations.filter(operation => operation.path.replaceAll('\\', '/').includes('/skills/orchestration/'));
  assert.ok(owned.length >= entry.requiredFiles.length * 2);
  assert.ok(owned.every(operation => operation.status === 'unchanged'));
});

test('an independent Claude profile can inherit only the shared rule and preserve local edits', async t => {
  const home = await mkdtemp(join(tmpdir(), 'agent-os-independent-claude-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const profile = join(home, '.claude', 'CLAUDE.md');
  const rule = join(home, '.claude', 'rules', 'agent-os-context.md');
  await mkdir(dirname(profile));
  await writeFile(profile, 'Independent host choices\n');
  const args = ['setup', '--home', home, '--packs', 'core', '--hosts', 'codex', '--json'];
  assert.equal(cli(args).operations.some(o => o.id === 'claude-code:context-rule'), false);
  cli([...args, '--claude-context-rule', '--apply']);
  assert.equal(await readFile(profile, 'utf8'), 'Independent host choices\n');
  assert.equal(await readFile(rule, 'utf8'), await readFile(join(root, 'templates/instructions/context-route.md'), 'utf8'));
  const replay = cli([...args, '--claude-context-rule']);
  assert.equal(replay.conflicts, 0);
  await writeFile(rule, 'User edit\n');
  const drift = cli([...args, '--claude-context-rule']);
  assert.ok(drift.operations.some(o => o.path.endsWith('agent-os-context.md') && o.status === 'conflict'));
  assert.equal(await readFile(rule, 'utf8'), 'User edit\n');
});
