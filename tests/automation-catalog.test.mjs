import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { automationCatalog, parseAutomationDefinition } from '../bootstrap/automation-catalog.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SANDBOX = join(ROOT, '.sandbox', `automation-catalog-${process.pid}`);
test.after(() => rm(SANDBOX, { recursive: true, force: true }));

test('scheduler declarations report active and paused without claiming execution or effective assignment', () => {
  assert.deepEqual(parseAutomationDefinition('status = "ACTIVE"\nmodel = "gpt-6.2-sol"\nreasoning_effort = "high"\n'), {
    status: 'active', declaredModel: 'gpt-6.2-sol', declaredEffort: 'high',
  });
  assert.deepEqual(parseAutomationDefinition("status = 'PAUSED' # scheduler pause\nmodel = 'gpt-6.3-astra'\nreasoning_effort = 'low'\n"), {
    status: 'paused', declaredModel: 'gpt-6.3-astra', declaredEffort: 'low',
  });
  for (const text of ['', 'status = "RUNNING"', 'status = 1', 'status = "active"']) {
    assert.equal(parseAutomationDefinition(text).status, 'unknown');
  }
});

test('multiline prompts, comments and arrays cannot spoof top-level assignment or status', () => {
  const text = `version = 1
prompt = """Private prompt.
status = "ACTIVE"
model = "gpt-6.2-sol"
reasoning_effort = "high"
Escaped delimiter: \\\"""
"""
cwds = [
  "private directory", # private comment
  'another directory',
]
target = { kind = "thread", id = "private-id", status = "ACTIVE", nested = { enabled = true } }
# status = "ACTIVE"
status = 'PAUSED'
model = "gpt-6.3-astra"
reasoning_effort = "low"
`;
  assert.deepEqual(parseAutomationDefinition(text), { status: 'paused', declaredModel: 'gpt-6.3-astra', declaredEffort: 'low' });
  assert.equal(parseAutomationDefinition("prompt = '''\nstatus = \"ACTIVE\"\n'''\nstatus = 'PAUSED'\n").status, 'paused');
});

test('duplicate, malformed and unsupported definitions reject instead of choosing a favorable field', () => {
  for (const text of [
    'status = "ACTIVE"\nstatus = "PAUSED"',
    'status = "ACTIVE"\nmodel = "gpt-6.2-sol"\nmodel = "gpt-6.3-astra"',
    'status = "ACTIVE"\nprompt = "unterminated',
    'status = "ACTIVE"\n[table]\nstatus = "PAUSED"',
    'status = "ACTIVE"\n"status" = "PAUSED"',
    'status = "ACTIVE"\nreasoning_effort = "high" garbage',
    'status = "ACTIVE"\nprompt = "\\q"',
    'status = "ACTIVE"\ncwds = ["unfinished"',
    'status = "ACTIVE"\ntarget = { kind = "thread", kind = "other" }',
    'status = "ACTIVE"\ntarget = { kind = "thread", }',
    'status = "ACTIVE"\nversion = 1__2',
    'status = "ACTIVE"\nversion = 1_',
    'status = "ACTIVE"\nversion = 1__0',
    '\vstatus = "ACTIVE"',
    'status = "ACTIVE"\rversion = 1',
    'status = "ACTIVE"\n# comment with control \u0001',
    'status = "ACTIVE"\nprompt = "control \u007f"',
    '\u00a0status = "ACTIVE"',
    'status\u00a0= "ACTIVE"',
  ]) assert.throws(() => parseAutomationDefinition(text), /invalid-or-unsupported-definition/);
});

test('only safe model identifiers and enumerated effort can leave the reader', () => {
  for (const effort of ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']) {
    assert.equal(parseAutomationDefinition(`reasoning_effort = "${effort}"`).declaredEffort, effort);
  }
  for (const model of ['private@example.com', 'private directory', '{{model}}', 'private-secret-token']) {
    const parsed = parseAutomationDefinition(`status = "PAUSED"\nmodel = ${JSON.stringify(model)}\nreasoning_effort = "private-effort"`);
    assert.equal(parsed.declaredModel, null);
    assert.equal(parsed.declaredEffort, null);
  }
});

test('catalog preserves source identity, missing and invalid records while withholding private content', async () => {
  await mkdir(SANDBOX, { recursive: true });
  const root = await mkdtemp(join(SANDBOX, 'reader-'));
  const privateMarker = 'PRIVATE_CONTENT_MUST_NOT_ESCAPE';
  const roots = [{ source: 'state', path: join(root, 'state') }, { source: 'codex', path: join(root, 'codex') }, { source: 'claude-code', path: join(root, 'absent') }];
  const fixture = async (source, id, text) => {
    const dir = join(roots.find(item => item.source === source).path, id);
    await mkdir(dir, { recursive: true });
    if (text !== null) await writeFile(join(dir, 'automation.toml'), text);
  };
  await fixture('state', 'same-id', `status = "ACTIVE"\nmodel = "gpt-6.2-sol"\nreasoning_effort = "high"\nprompt = "${privateMarker}"`);
  await fixture('codex', 'same-id', 'status = "PAUSED"\nmodel = "gpt-6.3-astra"\nreasoning_effort = "low"');
  await fixture('codex', 'missing', null);
  await fixture('codex', 'duplicate', `status = "ACTIVE"\nstatus = "PAUSED"\nprompt = "${privateMarker}"`);
  await fixture('codex', 'oversized', `status = "ACTIVE"\nprompt = "${'x'.repeat(256 * 1024)}"`);
  await fixture('codex', 'invalid-utf8', Buffer.from([0xff]));
  await writeFile(join(roots[1].path, 'not-directory'), privateMarker);
  const rows = await automationCatalog(roots);
  assert.equal(rows.filter(row => row.id === 'same-id').length, 2);
  assert.equal(rows.find(row => row.id === 'same-id' && row.source === 'state').status, 'active');
  assert.equal(rows.find(row => row.id === 'same-id' && row.source === 'codex').status, 'paused');
  assert.equal(rows.find(row => row.id === 'missing').definition, 'missing');
  for (const id of ['duplicate', 'oversized', 'invalid-utf8', 'not-directory']) {
    const row = rows.find(row => row.id === id);
    assert.equal(row.status, 'unknown');
    assert.equal(row.declaredModel, null);
    assert.equal(row.definition, 'unreadable-or-unsupported');
  }
  assert.ok(rows.every(row => row.execution === 'unknown' && row.assignmentVerification === 'not-checked'));
  assert.ok(!JSON.stringify(rows).includes(privateMarker));
  assert.ok(!JSON.stringify(rows).includes(root));
});

test('status catalog preserves legacy identifiers and classifies only declared active jobs as active', async () => {
  await mkdir(SANDBOX, { recursive: true });
  const home = await mkdtemp(join(SANDBOX, 'home-'));
  const definitions = { active: 'ACTIVE', paused: 'PAUSED', unknown: 'unexpected' };
  for (const [id, status] of Object.entries(definitions)) {
    const dir = join(home, '.codex', 'automations', id);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'automation.toml'), `status = "${status}"\nmodel = "gpt-6.2-sol"\nreasoning_effort = "high"\nprompt = "DO_NOT_PRINT_PROMPT"`);
  }
  const before = await readFile(join(home, '.codex', 'automations', 'paused', 'automation.toml'), 'utf8');
  const result = spawnSync(process.execPath, [join(ROOT, 'bootstrap', 'cli.mjs'), 'status', '--home', home, '--catalog', '--json'], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, PATH: join(home, 'empty-bin') } });
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.reportSchema, 2);
  assert.deepEqual(report.automations, ['active', 'paused', 'unknown']);
  assert.equal(report.automationDefinitions.length, 3);
  for (const [id, group] of [['active', 'active-automations'], ['paused', 'paused-automations'], ['unknown', 'automation-definitions']]) {
    const row = report.classifiedCatalogue.find(item => item.id === id && item.source === 'codex');
    assert.equal(row.group, group);
    assert.equal(row.execution, 'unknown');
    assert.equal(row.declaredModel, 'gpt-6.2-sol');
    assert.equal(row.declaredEffort, 'high');
  }
  assert.ok(!result.stdout.includes('DO_NOT_PRINT_PROMPT'));
  assert.equal(await readFile(join(home, '.codex', 'automations', 'paused', 'automation.toml'), 'utf8'), before);
});
