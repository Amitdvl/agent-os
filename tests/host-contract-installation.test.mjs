import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, symlink, writeFile, access } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SELECTOR = 'manifest/host-contracts/windows-suite.json';
const windows = { skip: process.platform !== 'win32' };
const exists = async path => access(path).then(() => true, () => false);

function run(repo, args, expected = 0) {
  const result = spawnSync(process.execPath, [join(repo, 'bootstrap/cli.mjs'), ...args], { cwd: repo, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  assert.equal(result.status, expected, result.stderr || result.stdout);
  return expected === 0 ? JSON.parse(result.stdout) : result;
}

async function fixture(t, clone = false) {
  const temporary = await mkdtemp(join(tmpdir(), 'agent-os-host-contract-'));
  t.after(() => rm(temporary, { recursive: true, force: true }));
  let repo = ROOT;
  if (clone) {
    repo = join(temporary, 'repo');
    await cp(ROOT, repo, { recursive: true, filter: source => !['.git', '.sandbox', 'node_modules', '.venv', 'work', 'outputs'].includes(relative(ROOT, source).split(sep)[0]) });
  }
  const home = join(temporary, 'home');
  const selection = JSON.parse(await readFile(join(repo, SELECTOR), 'utf8'));
  const args = ['--home', home, '--json'];
  return { repo, home, selection, args, setup: ['setup', ...args, '--hosts', 'codex', '--host-contract', SELECTOR], state: join(home, '.agent-os/state.json') };
}

function audit(f, expected = 0, { raw = false } = {}) {
  const skills = join(f.home, '.codex/skills');
  const result = spawnSync(process.execPath, [join(f.repo, 'scripts/twin-audit.mjs'), '--selection', join(f.repo, SELECTOR), '--live-registry', join(f.home, '.agent-os/local-tools/registry.json'), '--live-commands', skills, '--live-skill-root', skills, '--live-tool-root', join(f.home, '.agent-os/local-tools/tools'), '--live-goal-prompt', join(skills, 'goal-prompt/SKILL.md'), '--live-orchestration', join(skills, 'orchestration/SKILL.md'), '--live-instructions', join(f.home, '.codex/AGENTS.md')], { cwd: f.repo, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  assert.equal(result.status, expected, result.stderr || result.stdout);
  return raw ? result : JSON.parse(result.stdout);
}

test('selected command source symlink escapes reject first preview/apply and strict audit', windows, async t => {
  for (const id of ['ground', 'teach', 'add']) {
    await t.test(id, async t => {
      const f = await fixture(t, true);
      const command = JSON.parse(await readFile(join(f.repo, 'manifest/commands.json'), 'utf8')).commands.find(item => item.id === id);
      const source = join(f.repo, f.selection.variants.commands[id]?.path ?? command.path);
      const original = await readFile(source);
      const outside = join(dirname(f.repo), `${id}-outside.md`);
      await writeFile(outside, original);
      await rm(source);
      await symlink(outside, source);
      for (const args of [f.setup, [...f.setup, '--apply']]) {
        assert.match(run(f.repo, args, 1).stderr, /escapes the source checkout/);
        assert.equal(await exists(f.home), false, 'source rejection must precede all target writes');
      }
      // Establish an otherwise passing host, then make the same source escape.
      await rm(source);
      await writeFile(source, original);
      run(f.repo, [...f.setup, '--apply']);
      assert.equal(audit(f).ok, true);
      const state = await readFile(f.state);
      const installed = await readFile(join(f.home, '.codex/skills', id, 'SKILL.md'));
      await rm(source);
      await symlink(outside, source);
      const result = audit(f, 1, { raw: true });
      assert.match(result.stderr, /escapes the source checkout/);
      assert.equal(result.stdout, '', 'strict audit must not certify an escaped source');
      assert.deepEqual(await readFile(f.state), state);
      assert.deepEqual(await readFile(join(f.home, '.codex/skills', id, 'SKILL.md')), installed);
    });
  }
});

test('selected canonical tool routing and optional metadata reject source symlink escapes before writes', windows, async t => {
  for (const asset of ['routing', 'metadata']) {
    await t.test(asset, async t => {
      const f = await fixture(t, true);
      // Exercise canonical routing rather than the already-checked variant path.
      delete f.selection.variants.tools.rea;
      await writeFile(join(f.repo, SELECTOR), JSON.stringify(f.selection));
      const source = join(f.repo, 'templates/local-tools/rea', asset === 'routing' ? 'routing.md' : 'agents/openai.yaml');
      const original = await readFile(source);
      const outside = join(dirname(f.repo), `${asset}-outside.md`);
      await writeFile(outside, original);
      await rm(source);
      await symlink(outside, source);
      for (const args of [f.setup, [...f.setup, '--apply']]) {
        assert.match(run(f.repo, args, 1).stderr, /escapes the source checkout/);
        assert.equal(await exists(f.home), false, 'source rejection must precede all target writes');
      }
      await rm(source);
      await writeFile(source, original);
      run(f.repo, [...f.setup, '--apply']);
      assert.equal(audit(f).ok, true);
      await rm(source);
      if (asset === 'routing') {
        await symlink(outside, source);
        const result = audit(f, 1, { raw: true });
        assert.match(result.stderr, /escapes the source checkout/);
        assert.equal(result.stdout, '');
      } else {
        // Agent metadata remains optional; an absent file is not an escape.
        assert.equal(run(f.repo, f.setup).conflicts, 0);
      }
    });
  }
});

test('host contract installs exact selected sources, retains private files, and survives default lifecycle commands', windows, async t => {
  const f = await fixture(t);
  const preview = run(f.repo, f.setup);
  assert.equal(await exists(f.home), false);
  assert.equal(preview.hostContract.path, SELECTOR);
  assert.deepEqual(preview.packs, []);
  assert.deepEqual(preview.externalTools.map(item => item.id).sort(), [...f.selection.tools].sort());
  assert.equal(preview.operations.some(item => item.id.includes('cover-project')), false);
  const rendered = spawnSync(process.execPath, [join(f.repo, 'bootstrap/cli.mjs'), 'render-tool', 'rea', '--host-contract', SELECTOR], { cwd: f.repo, encoding: 'utf8' });
  assert.equal(rendered.status, 0, rendered.stderr);
  assert.equal(rendered.stdout, await readFile(join(f.repo, f.selection.variants.tools.rea.skillPath), 'utf8'));
  const privateSkill = join(f.home, '.codex/skills/agentcap/SKILL.md');
  const config = join(f.home, '.agent-os/config.json');
  await mkdir(dirname(privateSkill), { recursive: true });
  await mkdir(dirname(config), { recursive: true });
  await writeFile(privateSkill, '---\nname: agentcap\ndescription: private fixture\n---\n');
  const privateConfig = '{ "paths": { "fixture": "private-local-value" }, "custom": true }\n';
  await writeFile(config, privateConfig);
  run(f.repo, [...f.setup, '--apply']);
  const state = JSON.parse(await readFile(f.state, 'utf8'));
  const registry = JSON.parse(await readFile(join(f.home, '.agent-os/local-tools/registry.json'), 'utf8'));
  assert.equal(registry.tools.find(tool => tool.id === 'xurl').source, 'xurl-npm');
  assert.equal(state.hostContract.path, SELECTOR);
  assert.deepEqual(state.hostContract.hosts, ['codex']);
  assert.match(state.hostContract.digest, /^[a-f0-9]{64}$/);
  assert.equal(state.managed.find(item => item.id === 'codex:instructions').kind, 'file');
  assert.equal(await readFile(config, 'utf8'), privateConfig);
  assert.equal(await readFile(privateSkill, 'utf8'), '---\nname: agentcap\ndescription: private fixture\n---\n');
  for (const [id, variant] of Object.entries(f.selection.variants.tools)) {
    assert.deepEqual(await readFile(join(f.home, '.agent-os/local-tools/tools', id, 'SKILL.md')), await readFile(join(f.repo, variant.skillPath)));
    assert.deepEqual(await readFile(join(f.home, '.agent-os/local-tools/tools', id, 'routing.md')), await readFile(join(f.repo, variant.routingPath)));
  }
  assert.equal(audit(f).ok, true);
  const defaultLayoutAudit = spawnSync(process.execPath, [join(f.repo, 'scripts/twin-audit.mjs'), '--selection', SELECTOR, '--windows-owner', '--live-home', f.home], { cwd: f.repo, encoding: 'utf8' });
  assert.equal(defaultLayoutAudit.status, 0, defaultLayoutAudit.stderr || defaultLayoutAudit.stdout);
  assert.deepEqual(JSON.parse(defaultLayoutAudit.stdout), audit(f));
  const retained = join(f.home, '.agent-os/retained-owned.txt');
  await writeFile(retained, 'Preserve previously owned data.');
  state.managed.push({ id: 'fixture:retained', kind: 'file', path: retained, hash: createHash('sha256').update('Preserve previously owned data.').digest('hex') });
  await writeFile(f.state, JSON.stringify(state));
  const replay = run(f.repo, ['update', ...f.args]);
  assert.equal(replay.hostContract.path, SELECTOR);
  assert.ok(replay.operations.every(item => item.status === 'unchanged'));
  run(f.repo, ['update', ...f.args, '--apply']);
  assert.ok(JSON.parse(await readFile(f.state, 'utf8')).managed.some(item => item.id === 'fixture:retained'));
  assert.equal(await readFile(retained, 'utf8'), 'Preserve previously owned data.');
  assert.equal(run(f.repo, ['status', ...f.args]).hostContract.path, SELECTOR);
  const catalogue = run(f.repo, ['status', ...f.args, '--catalog']);
  const rea = catalogue.classifiedCatalogue.find(item => item.group === 'personal-slash-commands' && item.id === 'rea');
  assert.equal(rea.declaredSourcePin, '6.7.0');
  assert.match(rea.description, /Declared contract pin 6\.7\.0/);
  assert.doesNotMatch(rea.description, /6\.8\.0/);
  assert.equal(rea.contractSource, f.selection.variants.tools.rea.skillPath);
  assert.equal(rea.installedBinaryVersion, 'not-probed');
  assert.equal(run(f.repo, ['doctor', ...f.args]).ok, true);
  assert.deepEqual(run(f.repo, ['reconcile-ownership', ...f.args]).conflicts, []);
  assert.equal(await readFile(config, 'utf8'), privateConfig);
});

test('reviewed legacy reconciliation saves the selected hosts without adopting retained Claude drift', windows, async t => {
  const f = await fixture(t);
  run(f.repo, [...f.setup, '--apply']);
  const state = JSON.parse(await readFile(f.state, 'utf8'));
  const claude = join(f.home, '.claude/CLAUDE.md');
  const claudeRecord = { id: 'claude-code:instructions', kind: 'file', path: claude, hash: createHash('sha256').update('Original Claude guidance.').digest('hex') };
  const currentClaude = 'Edited Claude guidance.';
  await mkdir(dirname(claude), { recursive: true });
  await writeFile(claude, currentClaude);
  state.hosts.push('claude-code');
  state.managed.push(claudeRecord);
  delete state.hostContract.hosts;
  await writeFile(f.state, JSON.stringify(state));

  const originalState = await readFile(f.state);
  const args = ['reconcile-ownership', ...f.args, '--host-contract', SELECTOR];
  assert.match(run(f.repo, ['update', ...f.args], 1).stderr, /source or selection drifted/);
  assert.match(run(f.repo, [...args, '--apply'], 1).stderr, /supply --hosts/);
  assert.deepEqual(await readFile(f.state), originalState);

  const reviewed = [...args, '--hosts', 'codex'];
  assert.deepEqual(run(f.repo, reviewed).conflicts, []);
  run(f.repo, [...reviewed, '--apply']);
  const reconciled = JSON.parse(await readFile(f.state, 'utf8'));
  assert.deepEqual(reconciled.hosts, ['codex', 'claude-code']);
  assert.deepEqual(reconciled.hostContract.hosts, ['codex']);
  assert.equal(reconciled.hostContract.digest, state.hostContract.digest);
  assert.deepEqual(run(f.repo, ['status', ...f.args]).hosts, ['codex']);
  const preview = run(f.repo, ['update', ...f.args]);
  assert.deepEqual(preview.hosts, ['codex']);
  assert.equal(preview.conflicts, 0);
  assert.deepEqual(preview.retainedDrift.map(item => item.id), [claudeRecord.id]);
  assert.match(run(f.repo, ['update', ...f.args, '--hosts', 'codex,claude-code', '--apply'], 1).stderr, /source or selection drifted/);
  run(f.repo, ['update', ...f.args, '--apply']);
  const updated = JSON.parse(await readFile(f.state, 'utf8'));
  assert.deepEqual(updated.hostContract.hosts, ['codex']);
  assert.deepEqual(updated.managed.find(item => item.id === claudeRecord.id), claudeRecord);
  assert.equal(await readFile(claude, 'utf8'), currentClaude);

  updated.hostContract.hosts = ['codex', 'codex'];
  await writeFile(f.state, JSON.stringify(updated));
  assert.match(run(f.repo, ['update', ...f.args, '--apply'], 1).stderr, /invalid persisted host contract hosts/);
  assert.equal(await readFile(claude, 'utf8'), currentClaude);
});

test('unknown variant registry provenance refuses before any target writes', windows, async t => {
  const f = await fixture(t, true);
  f.selection.variants.tools.xurl.registrySource = 'undeclared-source';
  await writeFile(join(f.repo, SELECTOR), JSON.stringify(f.selection));
  assert.match(run(f.repo, [...f.setup, '--apply'], 1).stderr, /registrySource must name a declared source/);
  assert.equal(await exists(f.home), false);
});

test('host-contract source and selector drift refuse default update before any partial deployment', windows, async t => {
  const f = await fixture(t, true);
  run(f.repo, [...f.setup, '--apply']);
  const before = await readFile(f.state);
  const target = join(f.home, '.codex/skills/goal-prompt/SKILL.md');
  const unchanged = await readFile(target);
  const source = join(f.repo, f.selection.variants.skills['goal-prompt'].path);
  const originalSource = await readFile(source);
  await writeFile(source, `${originalSource}\nUnreviewed source drift.\n`);
  const explicit = [...f.args, '--host-contract', SELECTOR];
  const status = run(f.repo, ['status', ...explicit]);
  assert.ok(status.drift.some(item => item.scope === 'host-contract' && item.status === 'drift'));
  const doctor = JSON.parse(run(f.repo, ['doctor', ...explicit], 1).stdout);
  assert.equal(doctor.coreChecks.find(item => item.id === 'managed-state').ok, false);
  assert.match(run(f.repo, ['update', ...f.args, '--apply'], 1).stderr, /host contract source or selection drifted/);
  assert.deepEqual(await readFile(f.state), before);
  assert.deepEqual(await readFile(target), unchanged);
  await writeFile(source, originalSource);
  f.selection.id = 'unreviewed-selector-change';
  await writeFile(join(f.repo, SELECTOR), JSON.stringify(f.selection));
  assert.match(run(f.repo, ['update', ...f.args, '--apply'], 1).stderr, /source or selection drifted/);
  assert.deepEqual(await readFile(f.state), before);
  assert.match(run(f.repo, ['update', ...f.args, '--host-contract', ''], 1).stderr, /nonempty/);
});

test('selected binary and auth metadata changes require review even with unchanged contract variants', windows, async t => {
  const f = await fixture(t, true);
  run(f.repo, [...f.setup, '--apply']);
  const state = await readFile(f.state);
  const registryPath = join(f.home, '.agent-os/local-tools/registry.json');
  const registry = await readFile(registryPath);
  const toolsPath = join(f.repo, 'manifest/tools.json');
  const original = await readFile(toolsPath);
  for (const mutate of [tool => { tool.binary = 'rea-unreviewed'; }, tool => { tool.auth = ['human-login']; }]) {
    const manifest = JSON.parse(original.toString('utf8'));
    mutate(manifest.tools.find(tool => tool.id === 'rea'));
    await writeFile(toolsPath, JSON.stringify(manifest));
    const result = run(f.repo, ['update', ...f.args, '--apply'], 1);
    assert.match(result.stderr, /host contract source or selection drifted/);
    assert.deepEqual(await readFile(f.state), state);
    assert.deepEqual(await readFile(registryPath), registry);
  }
});

test('unknown global preambles and appendices conflict before setup/adoption can write other targets', windows, async t => {
  const f = await fixture(t);
  const global = join(f.home, '.codex/AGENTS.md');
  await mkdir(dirname(global), { recursive: true });
  await writeFile(global, 'Unknown private preamble and appendix.\n');
  const before = await readFile(global);
  assert.equal(run(f.repo, f.setup).conflicts, 1);
  assert.match(run(f.repo, [...f.setup, '--adopt-existing', '--apply'], 1).stderr, /conflict/);
  assert.deepEqual(await readFile(global), before);
  assert.equal(await exists(join(f.home, '.agent-os/local-tools/registry.json')), false);
  assert.equal(await exists(f.state), false);
});

test('strict audit rejects undeclared prefix/suffix and a missing selected Studio package helper', windows, async t => {
  const f = await fixture(t, true);
  run(f.repo, [...f.setup, '--apply']);
  const global = join(f.home, '.codex/AGENTS.md');
  const original = await readFile(global, 'utf8');
  await writeFile(global, `Unapproved preamble.\n${original}`);
  assert.equal(audit(f, 1).instructionBlock.status, 'preamble-mismatch');
  await writeFile(global, original);
  delete f.selection.instructions.suffixPath;
  await writeFile(join(f.repo, SELECTOR), JSON.stringify(f.selection));
  assert.equal(audit(f, 1).instructionBlock.status, 'suffix-mismatch');
  const helper = join(f.home, '.codex/skills/launch-video-studio/scripts/resolve-studio.mjs');
  assert.equal(await exists(helper), true);
  await rm(helper);
  assert.match(audit(f, 1).failures.join('\n'), /portable skill missing: launch-video-studio/);
  const outside = join(dirname(f.home), 'outside-helper.mjs');
  await writeFile(outside, await readFile(join(f.repo, 'skills/launch-video-studio/scripts/resolve-studio.mjs')));
  await symlink(outside, helper);
  assert.match(audit(f, 1).failures.join('\n'), /portable skill root-mismatch: launch-video-studio/);
});

test('host-owned rules and drifted unselected ownership stay untouched while selected work updates', windows, async t => {
  const f = await fixture(t, true);
  delete f.selection.rules;
  await writeFile(join(f.repo, SELECTOR), JSON.stringify(f.selection));
  run(f.repo, [...f.setup, '--apply']);
  const state = JSON.parse(await readFile(f.state, 'utf8'));
  const rules = join(f.home, '.codex/rules/agent-os.rules');
  const oldRules = structuredClone(state.managed.find(item => item.id === 'codex:allow-rules'));
  assert.ok(oldRules);
  const claude = join(f.home, '.claude/CLAUDE.md');
  await mkdir(dirname(claude), { recursive: true });
  await writeFile(claude, 'Original unrelated Claude guidance.');
  const oldClaude = { id: 'claude-code:instructions', kind: 'file', path: claude, hash: createHash('sha256').update('Original unrelated Claude guidance.').digest('hex') };
  state.managed.push(oldClaude);
  await writeFile(f.state, JSON.stringify(state));
  const privateRules = 'Private deliberate execution rules.\n';
  const privateClaude = 'Private updated Claude guidance.\n';
  await writeFile(rules, privateRules);
  await writeFile(claude, privateClaude);
  f.selection.rules = { mode: 'host-owned', reason: 'Private execution authorization remains machine-owned; selected contracts grant no permissions.' };
  await writeFile(join(f.repo, SELECTOR), JSON.stringify(f.selection));
  const source = join(f.repo, f.selection.variants.skills['goal-prompt'].path);
  await writeFile(source, `${await readFile(source, 'utf8')}\nReviewed fixture source update.\n`);
  const args = ['update', ...f.args, '--host-contract', SELECTOR];
  const preview = run(f.repo, args);
  assert.equal(preview.conflicts, 0);
  assert.deepEqual(preview.retainedDrift.map(item => item.id).sort(), ['claude-code:instructions', 'codex:allow-rules']);
  assert.ok(preview.operations.filter(item => ['claude-code:instructions', 'codex:allow-rules'].includes(item.id)).every(item => item.status === 'retained-drift'));
  assert.ok(preview.operations.some(item => item.id.includes('goal-prompt') && item.status === 'update'));
  run(f.repo, [...args, '--apply']);
  assert.equal(await readFile(rules, 'utf8'), privateRules);
  assert.equal(await readFile(claude, 'utf8'), privateClaude);
  const after = JSON.parse(await readFile(f.state, 'utf8'));
  assert.deepEqual(after.managed.find(item => item.id === oldRules.id), oldRules);
  assert.deepEqual(after.managed.find(item => item.id === oldClaude.id), oldClaude);
  const projectedAudit = audit(f);
  assert.equal(projectedAudit.rules.status, 'host-owned');
  assert.equal(projectedAudit.rules.reason, f.selection.rules.reason);
  assert.deepEqual(run(f.repo, ['reconcile-ownership', ...f.args]).conflicts, []);
  const beforeReconcile = await readFile(f.state);
  run(f.repo, ['reconcile-ownership', ...f.args, '--apply']);
  assert.deepEqual(await readFile(f.state), beforeReconcile);
  const selected = join(f.home, '.codex/skills/goal-prompt/SKILL.md');
  await writeFile(selected, 'Unapproved selected drift.');
  assert.match(run(f.repo, ['update', ...f.args, '--apply'], 1).stderr, /conflict/);
  assert.deepEqual(await readFile(f.state), beforeReconcile);
  assert.equal(await readFile(selected, 'utf8'), 'Unapproved selected drift.');
  assert.equal(await readFile(rules, 'utf8'), privateRules);
  assert.equal(await readFile(claude, 'utf8'), privateClaude);
});

test('safe-uninstall retains host-owned rule bytes and old ownership for both matching and drifted files', windows, async t => {
  for (const drifted of [false, true]) {
    await t.test(drifted ? 'drifted private rules' : 'rules matching old hash', async t => {
      const f = await fixture(t, true);
      f.selection.rules = { mode: 'host-owned', reason: 'Private execution authorization remains machine-owned.' };
      await writeFile(join(f.repo, SELECTOR), JSON.stringify(f.selection));
      run(f.repo, [...f.setup, '--apply']);
      const rules = join(f.home, '.codex/rules/agent-os.rules');
      await mkdir(dirname(rules), { recursive: true });
      const original = 'Historical private rule bytes.\n';
      const current = drifted ? 'Updated deliberate private rules.\n' : original;
      await writeFile(rules, current);
      const record = { id: 'codex:allow-rules', kind: 'file', path: rules, hash: createHash('sha256').update(original).digest('hex') };
      const state = JSON.parse(await readFile(f.state, 'utf8'));
      state.managed.push(record);
      await writeFile(f.state, JSON.stringify(state));
      const preview = run(f.repo, ['safe-uninstall', ...f.args]);
      const rule = preview.operations.find(item => item.path.replaceAll('\\', '/').endsWith('/rules/agent-os.rules'));
      assert.equal(rule.status, 'preserved-host-owned');
      assert.equal(rule.reason, f.selection.rules.reason);
      assert.equal(preview.operations.some(item => item.status === 'conflict'), false);
      run(f.repo, ['safe-uninstall', ...f.args, '--apply']);
      assert.equal(await readFile(rules, 'utf8'), current);
      assert.deepEqual(JSON.parse(await readFile(f.state, 'utf8')).managed, [record]);
    });
  }
});
