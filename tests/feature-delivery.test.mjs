import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = join(root, 'skills/feature-delivery/SKILL.md');

// Install into disposable homes to check delivery and discoverability through the real renderer.
for (const profile of ['strict-portable', 'guided-portable', 'windows-suite']) {
  test(`feature-delivery is available and mandatory after ${profile} setup`,
    { skip: profile === 'windows-suite' && process.platform !== 'win32' }, async context => {
    // Each profile gets an isolated home, so no owner instructions or skill links are touched.
    const home = await mkdtemp(join(tmpdir(), 'feature-delivery-'));
    context.after(() => rm(home, { recursive: true, force: true }));
    const args = ['bootstrap/cli.mjs', 'setup', '--home', home, '--hosts', 'codex', '--apply', '--json'];
    if (profile === 'windows-suite') args.push('--host-contract', 'manifest/host-contracts/windows-suite.json');
    else args.push('--profile', profile, '--safe');
    const run = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', timeout: 60_000,
      windowsHide: true, env: { ...process.env, HOME: home, USERPROFILE: home } });
    assert.ifError(run.error);
    assert.equal(run.status, 0, run.stderr || run.stdout);
    const result = JSON.parse(run.stdout);
    assert.equal(result.conflicts, 0);
    assert.equal(await readFile(join(home, '.codex/skills/feature-delivery/SKILL.md'), 'utf8'),
      await readFile(source, 'utf8'));
    // New mandatory policy stays in the opening brief until an explicit guide routing revision.
    assert.match(await readFile(join(home, '.codex/AGENTS.md'), 'utf8'), /feature-delivery/);
  });
}
